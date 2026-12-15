import { NextRequest, NextResponse } from "next/server";
import { getPrisma, supportsIouRequestedComponents } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { Decimal, roundFinancial } from "@/lib/financial";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import { iouCreateSchema } from "@/lib/validations/iou";
import { isJobEligibleForIou, validateSelectedJobComponentIds } from "@/lib/iou-calculations";
import { COMPANY_NAME_UPPER, COMPANY_ADDRESS } from "@/lib/company-info";
import {
  buildIouEmployeeReimbursementPaymentsRelation,
  buildIouVisibilityWhere,
  generateNextIouNumberTx,
  hydrateIouRequestedComponentsFallback,
  serializeIou,
  syncIouRequestedComponentsTx,
} from "@/lib/iou-helpers";
import { startApprovalWorkflowTx } from "@/lib/approval-engine";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
  sanitizeIouWriteData,
} from "@/lib/db-schema-compat";

function csvCell(val: unknown): string {
  const s = String(val ?? "").replace(/"/g, '""');
  return `"${s}"`;
}

// GET /api/ious
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canView = await checkSessionPermission(session, "ious", "view");
  if (!canView) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to view IOUs." },
      { status: 403 }
    );
  }

  try {
    const db = getPrisma();
    const { searchParams } = new URL(req.url);
    const search = searchParams.get("search")?.trim() || "";
    const jobId = searchParams.get("jobId")?.trim();
    const requestedById = searchParams.get("requestedById")?.trim();
    const status = searchParams.get("status")?.trim();
    const iouNumber = searchParams.get("iouNumber")?.trim();
    const dateFrom = searchParams.get("dateFrom")?.trim();
    const dateTo = searchParams.get("dateTo")?.trim();
    const exportType = searchParams.get("export")?.trim();
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get("limit") || "15", 10)));
    const skip = (page - 1) * limit;

    if (exportType === "csv") {
      const canExport = await checkSessionPermission(session, "ious", "export");
      if (!canExport) {
        return NextResponse.json(
          { success: false, error: "Forbidden: You do not have permission to export IOUs." },
          { status: 403 }
        );
      }
    }

    const { where: visWhere, scope, authorizedIds } = await buildIouVisibilityWhere(session);

    const where: any = {
      deletedAt: null,
    };

    if (visWhere.OR) {
      where.OR = visWhere.OR;
    } else if (visWhere.id) {
      where.id = visWhere.id;
    }

    if (jobId && jobId !== "all") {
      where.jobId = jobId;
    }

    if (requestedById && requestedById !== "all") {
      if (!authorizedIds || authorizedIds.includes(requestedById)) {
        where.requestedById = requestedById;
      } else {
        where.requestedById = "__FORBIDDEN_SCOPE__";
      }
    }

    if (status && status !== "all") {
      where.status = status.toUpperCase();
    }

    if (iouNumber) {
      where.iouNumber = { contains: iouNumber, mode: "insensitive" };
    }

    if (dateFrom || dateTo) {
      where.iouDate = {};
      if (dateFrom) {
        const dFrom = parseDateKeyToUtcMidnight(dateFrom);
        if (dFrom) where.iouDate.gte = dFrom;
      }
      if (dateTo) {
        const dTo = parseDateKeyToUtcMidnight(dateTo);
        if (dTo) {
          dTo.setUTCHours(23, 59, 59, 999);
          where.iouDate.lte = dTo;
        }
      }
    }

    if (search) {
      const searchConds = [
        { iouNumber: { contains: search, mode: "insensitive" } },
        { purpose: { contains: search, mode: "insensitive" } },
        { job: { jobCode: { contains: search, mode: "insensitive" } } },
        { job: { name: { contains: search, mode: "insensitive" } } },
        { requestedBy: { name: { contains: search, mode: "insensitive" } } },
        { requestedBy: { email: { contains: search, mode: "insensitive" } } },
      ];
      if (where.OR) {
        where.AND = [{ OR: where.OR }, { OR: searchConds }];
        delete where.OR;
      } else {
        where.OR = searchConds;
      }
    }

    const supportsReqComponents = supportsIouRequestedComponents(db);
    const caps = await getDbSchemaCapabilities(db);

    const [ious, totalItems, allVisibleIous] = await Promise.all([
      (db.iou as any).findMany({
        where,
        orderBy: [{ iouDate: "desc" }, { createdAt: "desc" }],
        ...(exportType === "csv" ? {} : { skip, take: limit }),
        select: buildIouSelect(caps, {
          job: {
            select: { id: true, jobCode: true, name: true, clientName: true, status: true },
          },
          requestedBy: { select: { id: true, name: true, email: true } },
          createdBy: { select: { id: true, name: true, email: true } },
          approvedBy: { select: { id: true, name: true, email: true } },
          issuedBy: { select: { id: true, name: true, email: true } },
          ...(supportsReqComponents
            ? {
                requestedComponents: {
                  orderBy: [{ itemNumber: "asc" }, { createdAt: "asc" }],
                  include: {
                    jobCostCategory: { select: { id: true, name: true } },
                    jobCostItem: {
                      select: {
                        id: true,
                        itemNumber: true,
                        description: true,
                        rcNrc: true,
                        quantity: true,
                        rate: true,
                        totalCost: true,
                      },
                    },
                  },
                },
              }
            : {}),
          settlements: {
            where: { deletedAt: null },
            select: buildIouSettlementSelect(caps, {
              items: {
                where: { status: "ACTIVE" },
                select: buildIouSettlementItemSelect(caps),
              },
            }),
          },
          returns: { where: { status: "RECORDED" }, select: { id: true, status: true, amount: true } },
          reimbursements: {
            where: { status: "PAID" },
            orderBy: { createdAt: "asc" },
            select: { id: true, settlementId: true, status: true, amount: true },
          },
          ...buildIouEmployeeReimbursementPaymentsRelation(caps),
          _count: { select: { settlements: true } },
        }),
      }),
      (db.iou as any).count({ where }),
      (db.iou as any).findMany({
        where: {
          deletedAt: null,
          ...(visWhere.OR ? { OR: visWhere.OR } : {}),
        },
        select: {
          status: true,
          amountRequested: true,
          amountIssued: true,
          totalSettledAmount: true,
          totalReturnedAmount: true,
          remainingBalance: true,
          reimbursementDue: true,
        },
      }),
    ]);

    const hydratedIous = supportsReqComponents
      ? ious
      : await hydrateIouRequestedComponentsFallback(db, ious);

    const serialized = hydratedIous.map(serializeIou);

    if (exportType === "csv") {
      const headers = [
        "IOU Number",
        "Job Code",
        "Job Name",
        "Requested By",
        "Issued By",
        "IOU Date",
        "Purpose",
        "Amount Requested",
        "Amount Approved",
        "Amount Issued",
        "Total Settled",
        "Amount Returned",
        "Remaining Balance",
        "Reimbursement Due",
        "Status",
      ];
      const lines = [
        [COMPANY_NAME_UPPER].map(csvCell).join(","),
        [COMPANY_ADDRESS].map(csvCell).join(","),
        ["IOU MANAGEMENT REGISTER"].map(csvCell).join(","),
        "",
        headers.map(csvCell).join(","),
        ...serialized.map((r: any) =>
          [
            r.iouNumber,
            r.jobCode,
            r.jobName,
            r.requestedByName,
            r.issuedByName || "—",
            r.iouDate,
            r.purpose,
            r.amountRequested.toFixed(2),
            r.amountApproved.toFixed(2),
            r.amountIssued.toFixed(2),
            r.totalSettledAmount.toFixed(2),
            r.totalReturnedAmount.toFixed(2),
            r.remainingBalance.toFixed(2),
            r.reimbursementDue.toFixed(2),
            r.status,
          ]
            .map(csvCell)
            .join(",")
        ),
      ];
      return new NextResponse(lines.join("\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="IOU_Register_${new Date().toISOString().split("T")[0]}.csv"`,
        },
      });
    }

    // Aggregate KPI stats across visible IOUs (never treating unissued requests as issued advances)
    let totalIssued = new Decimal(0);
    let totalSettled = new Decimal(0);
    let totalReturned = new Decimal(0);
    let totalRemaining = new Decimal(0);
    let totalReimbursementDue = new Decimal(0);
    let pendingApprovalCount = 0;
    let awaitingIssueCount = 0;

    for (const row of allVisibleIous) {
      const st = String(row.status || "").toUpperCase();
      if (st === "SUBMITTED") pendingApprovalCount++;
      if (st === "APPROVED") awaitingIssueCount++;
      if (["ISSUED", "PARTIALLY_SETTLED", "AWAITING_REIMBURSEMENT", "SETTLED"].includes(st)) {
        totalIssued = totalIssued.plus(row.amountIssued || 0);
        totalSettled = totalSettled.plus(row.totalSettledAmount || 0);
        totalReturned = totalReturned.plus(row.totalReturnedAmount || 0);
        totalRemaining = totalRemaining.plus(row.remainingBalance || 0);
        totalReimbursementDue = totalReimbursementDue.plus(row.reimbursementDue || 0);
      }
    }

    return NextResponse.json({
      success: true,
      data: serialized,
      pagination: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
      summary: {
        totalCount: allVisibleIous.length,
        pendingApprovalCount,
        awaitingIssueCount,
        totalIssued: roundFinancial(totalIssued, 2).toNumber(),
        totalSettled: roundFinancial(totalSettled, 2).toNumber(),
        totalReturned: roundFinancial(totalReturned, 2).toNumber(),
        totalRemaining: roundFinancial(totalRemaining, 2).toNumber(),
        totalReimbursementDue: roundFinancial(totalReimbursementDue, 2).toNumber(),
      },
      meta: { scope },
    });
  } catch (err: any) {
    console.error("GET /api/ious error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to fetch IOUs." },
      { status: 500 }
    );
  }
}

// POST /api/ious
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canCreate = await checkSessionPermission(session, "ious", "create");
  if (!canCreate) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to create IOUs." },
      { status: 403 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = iouCreateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: "Validation failed.",
        issues: parsed.error.flatten().fieldErrors,
      },
      { status: 422 }
    );
  }

  const {
    jobId,
    requestedById,
    iouDate,
    amountRequested,
    purpose,
    notes,
    submitImmediately,
    selectedCostItemIds,
    componentAllocations,
  } = parsed.data;

  if (submitImmediately) {
    const canSubmit = await checkSessionPermission(session, "ious", "submit");
    if (!canSubmit) {
      return NextResponse.json(
        { success: false, error: "Forbidden: You do not have permission to submit IOUs." },
        { status: 403 }
      );
    }
  }

  const parsedDateKey = toDateKey(iouDate);
  const iouDateObj = parseDateKeyToUtcMidnight(parsedDateKey);
  if (!iouDateObj) {
    return NextResponse.json(
      { success: false, error: "Valid IOU Date (YYYY-MM-DD) is required." },
      { status: 422 }
    );
  }

  try {
    const db = getPrisma();

    const [job, requestedUser] = await Promise.all([
      db.job.findUnique({
        where: { id: jobId },
        select: {
          id: true,
          jobCode: true,
          name: true,
          status: true,
          deletedAt: true,
          costItems: {
            orderBy: { sortOrder: "asc" },
            include: {
              category: { select: { id: true, name: true } },
            },
          },
        },
      }),
      db.user.findUnique({
        where: { id: requestedById },
        select: { id: true, name: true, email: true, isActive: true, deletedAt: true },
      }),
    ]);

    if (!job || job.deletedAt) {
      return NextResponse.json({ success: false, error: "Selected Job not found." }, { status: 404 });
    }
    if (!isJobEligibleForIou(job.status, job.deletedAt)) {
      return NextResponse.json(
        {
          success: false,
          error: `IOUs can only be created for Approved / Active Jobs (current status: ${job.status}).`,
        },
        { status: 422 }
      );
    }
    if (!requestedUser || requestedUser.deletedAt || !requestedUser.isActive) {
      return NextResponse.json(
        { success: false, error: "Selected employee account is invalid or inactive." },
        { status: 422 }
      );
    }

    const effectiveSelectedIds =
      componentAllocations && componentAllocations.length > 0
        ? Array.from(new Set(componentAllocations.map((a) => a.jobCostItemId)))
        : selectedCostItemIds;

    const componentValidation = validateSelectedJobComponentIds({
      selectedCostItemIds: effectiveSelectedIds,
      jobCostItems: job.costItems || [],
    });
    if (!componentValidation.valid) {
      return NextResponse.json(
        { success: false, error: componentValidation.error },
        { status: 422 }
      );
    }
    const selectedComponents = componentValidation.items;

    const isAdmin = session.roles?.some((r) => r.toLowerCase() === "admin");
    const canAdjustRequested =
      Boolean(isAdmin) || (await checkSessionPermission(session, "ious", "overrideAdvanceAmount"));

    const origByCostItem = new Map<string, number>();
    for (const c of selectedComponents) {
      origByCostItem.set(c.id, roundFinancial(c.totalCost || 0, 2).toNumber());
    }

    const requestedAllocMap = new Map<string, number>();
    let allocationSumDec = new Decimal(0);
    if (componentAllocations && componentAllocations.length > 0) {
      for (const alloc of componentAllocations) {
        const amtDec = roundFinancial(alloc.requestedAmount || 0, 2);
        if (amtDec.lte(0)) {
          return NextResponse.json(
            {
              success: false,
              error: "Each selected component must have a requested IOU amount greater than 0.00.",
            },
            { status: 422 }
          );
        }
        const expectedOrig = origByCostItem.get(alloc.jobCostItemId) ?? 0;
        if (Math.abs(amtDec.toNumber() - expectedOrig) > 0.01 && !canAdjustRequested) {
          return NextResponse.json(
            {
              success: false,
              error: `Requested amount for component must match Job Cost Component original amount (LKR ${expectedOrig.toFixed(
                2
              )}) unless authorized for advance adjustment.`,
            },
            { status: 403 }
          );
        }
        requestedAllocMap.set(alloc.jobCostItemId, amtDec.toNumber());
        allocationSumDec = allocationSumDec.plus(amtDec);
      }
    } else if (selectedComponents.length > 0) {
      // Retrieve full original component amount automatically from JobCostItem
      for (const comp of selectedComponents) {
        const compOrig = origByCostItem.get(comp.id) ?? 0;
        if (compOrig > 0) {
          requestedAllocMap.set(comp.id, compOrig);
          allocationSumDec = allocationSumDec.plus(roundFinancial(compOrig, 2));
        }
      }
    }

    const reqAmtDec =
      requestedAllocMap.size > 0 && allocationSumDec.gt(0)
        ? roundFinancial(allocationSumDec, 2)
        : roundFinancial(amountRequested, 2);
    const initialStatus = submitImmediately ? "SUBMITTED" : "DRAFT";
    const now = new Date();
    const supportsReqComponents = supportsIouRequestedComponents(db);
    const caps = await getDbSchemaCapabilities(db);

    const created = await db.$transaction(async (tx) => {
      const iouNumber = await generateNextIouNumberTx(tx);

      const iou = await (tx.iou as any).create({
        data: sanitizeIouWriteData(
          {
            iouNumber,
            jobId: job.id,
            requestedById: requestedUser.id,
            iouDate: iouDateObj,
            purpose,
            notes: notes || null,
            currency: "LKR",
            amountRequested: reqAmtDec.toFixed(2),
            amountApproved: "0.00",
            amountIssued: "0.00",
            totalSettledAmount: "0.00",
            totalReturnedAmount: "0.00",
            totalReimbursedAmount: "0.00",
            remainingBalance: "0.00",
            reimbursementDue: "0.00",
            status: initialStatus,
            submittedById: submitImmediately ? session.userId : null,
            submittedAt: submitImmediately ? now : null,
            createdById: session.userId,
            updatedById: session.userId,
          },
          caps
        ),
        select: buildIouSelect(caps, {
          job: { select: { id: true, jobCode: true, name: true, clientName: true, status: true } },
          requestedBy: { select: { id: true, name: true, email: true } },
          createdBy: { select: { id: true, name: true, email: true } },
        }),
      });

      await syncIouRequestedComponentsTx(tx, {
        iouId: iou.id,
        jobId: job.id,
        components: selectedComponents,
        requestedAmountsByItemId: requestedAllocMap.size > 0 ? requestedAllocMap : undefined,
        replaceExisting: false,
        useOrm: supportsReqComponents,
      });

      await (tx.iouApprovalHistory as any).create({
        data: {
          iouId: iou.id,
          userId: session.userId,
          action: submitImmediately ? "SUBMIT" : "CREATE",
          previousStatus: "NONE",
          newStatus: initialStatus,
          notes: submitImmediately ? "Created and submitted for approval" : "Created as Draft",
        },
      });

      await (tx.iouAuditLog as any).create({
        data: {
          iouId: iou.id,
          userId: session.userId,
          action: submitImmediately ? "CREATE_AND_SUBMIT" : "CREATE",
          previousData: null,
          newData: {
            iouNumber,
            jobId: job.id,
            jobCode: job.jobCode,
            requestedById: requestedUser.id,
            requestedByName: requestedUser.name,
            iouDate: parsedDateKey,
            amountRequested: reqAmtDec.toNumber(),
            purpose,
            status: initialStatus,
            selectedCostItemIds: selectedComponents.map((c) => c.id),
            selectedComponentsCount: selectedComponents.length,
          },
        },
      });

      if (submitImmediately) {
        await startApprovalWorkflowTx(tx, {
          moduleKey: "ious",
          operationKey: "IOU_APPROVAL",
          recordId: iou.id,
          recordReference: iou.iouNumber,
          recordTitle: purpose || job.name || iou.iouNumber,
          jobId: job.id,
          submittedById: session.userId,
        });
      }

      return iou;
    });

    const [hydratedCreated] = await hydrateIouRequestedComponentsFallback(db, [created]);

    await logAuditEvent({
      userId: session.userId,
      action: submitImmediately ? "CREATE_AND_SUBMIT_IOU" : "CREATE_IOU",
      resource: "ious",
      resourceId: created.id,
      details: {
        iouNumber: created.iouNumber,
        jobCode: job.jobCode,
        requestedByName: requestedUser.name,
        amountRequested: reqAmtDec.toNumber(),
        selectedComponentsCount: selectedComponents.length,
        status: initialStatus,
      },
      req,
    });

    return NextResponse.json(
      {
        success: true,
        message: submitImmediately
          ? `IOU ${created.iouNumber} created and submitted for approval.`
          : `IOU ${created.iouNumber} saved as Draft.`,
        data: serializeIou(hydratedCreated),
      },
      { status: 201 }
    );
  } catch (err: any) {
    console.error("POST /api/ious error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to create IOU." },
      { status: 500 }
    );
  }
}
