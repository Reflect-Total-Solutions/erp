import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { Decimal, roundFinancial } from "@/lib/financial";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import { validateAttachmentBuffer } from "@/lib/file-validation";
import {
  IOU_SETTLEMENTS_BUCKET,
  cleanupOrphanedStorageFiles,
  uploadIouReimbursementReceipt,
} from "@/lib/supabase";
import { employeeReimbursementPaymentCreateSchema } from "@/lib/validations/iou";
import {
  buildSettlementVisibilityWhere,
  dispatchEmployeeReimbursementNotificationsTx,
  generateNextEmployeeReimbursementPaymentNumberTx,
  getFinanceReimbursementUserIdsTx,
  hydrateUserEmployeeCodes,
  recalculateIouFinancesTx,
  resolveEmployeeCode,
  serializeEmployeeReimbursement,
  serializeIouSettlement,
} from "@/lib/iou-helpers";
import { computeSettlementReimbursementSummary } from "@/lib/iou-calculations";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
} from "@/lib/db-schema-compat";

// GET /api/employee-reimbursements
// Lists automatically generated EmployeeReimbursement records (and legacy fallback if un-migrated),
// scoped by viewOwn / viewTeam / viewAll RBAC permissions.
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canView =
    (await checkSessionPermission(session, "iouSettlements", "viewReimbursements")) ||
    (await checkSessionPermission(session, "iouSettlements", "view")) ||
    (await checkSessionPermission(session, "iouSettlements", "recordReimbursement"));
  if (!canView) {
    return NextResponse.json(
      {
        success: false,
        error: "Forbidden: You do not have permission to view employee reimbursements.",
      },
      { status: 403 }
    );
  }

  try {
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);
    if (!caps.hasSettlementExt || !caps.hasEmployeeReimbursementPayments) {
      return NextResponse.json({
        success: true,
        mode: "records",
        data: [],
        employees: [],
        schemaPendingMigration: true,
        pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 1 },
        summary: {
          totalRecords: 0,
          totalPersonalContribution: 0,
          totalAlreadyPaid: 0,
          totalOutstandingReimbursements: 0,
          pendingCount: 0,
          partiallyPaidCount: 0,
          paidCount: 0,
        },
      });
    }

    const { searchParams } = new URL(req.url);
    const search = searchParams.get("search")?.trim() || "";
    const jobId = searchParams.get("jobId")?.trim() || "";
    const employeeIdParam = searchParams.get("employeeId")?.trim() || "";
    const statusFilter =
      (searchParams.get("paymentStatus") || searchParams.get("reimbursementStatus") || "ALL")
        .trim()
        .toUpperCase();
    const dateFrom = searchParams.get("dateFrom")?.trim() || "";
    const dateTo = searchParams.get("dateTo")?.trim() || "";
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get("limit") || "20", 10)));
    const skip = (page - 1) * limit;

    const { where: visWhere } = await buildSettlementVisibilityWhere(session);

    if (caps.hasEmployeeReimbursements) {
      const settlementStatusFilter = caps.hasItemLevelApprovals
        ? { in: ["APPROVED", "PARTIALLY_APPROVED"] }
        : "APPROVED";
      const where: any = {
        reimbursementAmount: { gt: 0 },
        settlement: { deletedAt: null, status: settlementStatusFilter },
      };

      if (visWhere.OR) {
        // Translate settlement visibility clauses (`employeeId` / `createdById`) safely to EmployeeReimbursement
        const empIds = visWhere.OR.map((c: any) => c.employeeId || c.createdById).filter(Boolean);
        if (empIds.length > 0) {
          where.employeeId = { in: empIds };
        }
      } else if (visWhere.id) {
        where.id = visWhere.id;
      }

      if (jobId && jobId !== "all") {
        where.jobId = jobId;
      }
      if (employeeIdParam && employeeIdParam !== "all") {
        if (where.employeeId && typeof where.employeeId === "object" && where.employeeId.in) {
          if (!where.employeeId.in.includes(employeeIdParam)) {
            where.id = "__NONE__";
          } else {
            where.employeeId = employeeIdParam;
          }
        } else {
          where.employeeId = employeeIdParam;
        }
      }
      if (["PENDING", "PARTIALLY_PAID", "PAID"].includes(statusFilter)) {
        where.paymentStatus = statusFilter;
      }
      if (dateFrom || dateTo) {
        where.settlementApprovalDate = {};
        if (dateFrom) {
          const d = parseDateKeyToUtcMidnight(dateFrom);
          if (d) where.settlementApprovalDate.gte = d;
        }
        if (dateTo) {
          const d = parseDateKeyToUtcMidnight(dateTo);
          if (d) {
            d.setUTCHours(23, 59, 59, 999);
            where.settlementApprovalDate.lte = d;
          }
        }
      }

      if (search) {
        where.OR = [
          { reimbursementNumber: { contains: search, mode: "insensitive" } },
          { componentName: { contains: search, mode: "insensitive" } },
          { settlement: { settlementNumber: { contains: search, mode: "insensitive" } } },
          { iou: { iouNumber: { contains: search, mode: "insensitive" } } },
          { job: { jobCode: { contains: search, mode: "insensitive" } } },
          { job: { name: { contains: search, mode: "insensitive" } } },
          { employee: { name: { contains: search, mode: "insensitive" } } },
          { employee: { email: { contains: search, mode: "insensitive" } } },
          { employeeId: { contains: search, mode: "insensitive" } },
        ];
      }

      const baseVisibleWhere: any = {
        reimbursementAmount: { gt: 0 },
        settlement: { deletedAt: null, status: settlementStatusFilter },
      };
      if (visWhere.OR) {
        const empIds = visWhere.OR.map((c: any) => c.employeeId || c.createdById).filter(Boolean);
        if (empIds.length > 0) baseVisibleWhere.employeeId = { in: empIds };
      } else if (visWhere.id) {
        baseVisibleWhere.id = visWhere.id;
      }

      const [rows, totalItems, allVisible] = await Promise.all([
        (db.employeeReimbursement as any).findMany({
          where,
          orderBy: [{ settlementApprovalDate: "desc" }, { createdAt: "desc" }],
          skip,
          take: limit,
          include: {
            settlement: {
              select: {
                id: true,
                settlementNumber: true,
                settlementDate: true,
                status: true,
                approvedAt: true,
              },
            },
            iou: {
              select: {
                id: true,
                iouNumber: true,
                amountRequested: true,
                amountApproved: true,
                amountIssued: true,
                status: true,
              },
            },
            job: {
              select: { id: true, jobCode: true, name: true, clientName: true, status: true },
            },
            jobCostCategory: { select: { id: true, name: true } },
            employee: { select: { id: true, name: true, email: true } },
            payments: {
              orderBy: { paymentDate: "desc" },
              include: {
                employee: { select: { id: true, name: true, email: true } },
                createdBy: { select: { id: true, name: true } },
                reversedBy: { select: { id: true, name: true } },
              },
            },
          },
        }),
        (db.employeeReimbursement as any).count({ where }),
        (db.employeeReimbursement as any).findMany({
          where: baseVisibleWhere,
          select: {
            employeeId: true,
            employee: { select: { id: true, name: true } },
            reimbursementAmount: true,
            paidAmount: true,
            outstandingBalance: true,
            paymentStatus: true,
          },
        }),
      ]);

      await hydrateUserEmployeeCodes(db, caps, rows, allVisible);

      let totalPersonalContribution = new Decimal(0);
      let totalAlreadyPaid = new Decimal(0);
      let totalOutstandingReimbursements = new Decimal(0);
      let pendingCount = 0;
      let partiallyPaidCount = 0;
      let paidCount = 0;

      const empSummaryMap = new Map<
        string,
        {
          id: string;
          name: string;
          employeeCode: string;
          totalAmount: Decimal;
          outstandingAmount: Decimal;
          count: number;
        }
      >();

      for (const row of allVisible) {
        const amt = roundFinancial(row.reimbursementAmount || 0, 2);
        const paid = roundFinancial(row.paidAmount || 0, 2);
        const out = roundFinancial(row.outstandingBalance || 0, 2);
        totalPersonalContribution = totalPersonalContribution.plus(amt);
        totalAlreadyPaid = totalAlreadyPaid.plus(paid);
        totalOutstandingReimbursements = totalOutstandingReimbursements.plus(out);

        const st = String(row.paymentStatus || "PENDING").toUpperCase();
        if (st === "PENDING") pendingCount++;
        else if (st === "PARTIALLY_PAID") partiallyPaidCount++;
        else if (st === "PAID") paidCount++;

        const existingEmp = empSummaryMap.get(row.employeeId) || {
          id: row.employeeId,
          name: row.employee?.name || "Employee",
          employeeCode: resolveEmployeeCode(row.employee),
          totalAmount: new Decimal(0),
          outstandingAmount: new Decimal(0),
          count: 0,
        };
        existingEmp.totalAmount = existingEmp.totalAmount.plus(amt);
        existingEmp.outstandingAmount = existingEmp.outstandingAmount.plus(out);
        existingEmp.count += 1;
        empSummaryMap.set(row.employeeId, existingEmp);
      }

      const employees = Array.from(empSummaryMap.values())
        .map((e) => ({
          id: e.id,
          name: e.name,
          employeeCode: e.employeeCode,
          totalAmount: roundFinancial(e.totalAmount, 2).toNumber(),
          outstandingAmount: roundFinancial(e.outstandingAmount, 2).toNumber(),
          count: e.count,
        }))
        .sort((a, b) => b.outstandingAmount - a.outstandingAmount || a.name.localeCompare(b.name));

      return NextResponse.json({
        success: true,
        mode: "records",
        data: rows.map(serializeEmployeeReimbursement),
        employees,
        pagination: {
          page,
          limit,
          totalItems,
          totalPages: Math.max(1, Math.ceil(totalItems / limit)),
        },
        summary: {
          totalRecords: allVisible.length,
          totalPersonalContribution: roundFinancial(totalPersonalContribution, 2).toNumber(),
          totalAlreadyPaid: roundFinancial(totalAlreadyPaid, 2).toNumber(),
          totalOutstandingReimbursements: roundFinancial(
            totalOutstandingReimbursements,
            2
          ).toNumber(),
          pendingCount,
          partiallyPaidCount,
          paidCount,
        },
      });
    }

    // Legacy fallback if employee_reimbursements table has not been migrated on environment
    const where: any = {
      deletedAt: null,
      status: caps.hasItemLevelApprovals
        ? { in: ["APPROVED", "PARTIALLY_APPROVED"] }
        : "APPROVED",
      employeePersonalContribution: { gt: 0 },
    };

    if (visWhere.OR) {
      where.OR = visWhere.OR;
    } else if (visWhere.id) {
      where.id = visWhere.id;
    }

    if (jobId && jobId !== "all") {
      where.jobId = jobId;
    }
    if (["PENDING", "PARTIALLY_PAID", "PAID"].includes(statusFilter)) {
      where.reimbursementStatus = statusFilter;
    }

    const [rows, totalItems] = await Promise.all([
      (db.iouSettlement as any).findMany({
        where,
        orderBy: [{ settlementDate: "desc" }, { createdAt: "desc" }],
        skip,
        take: limit,
        include: {
          iou: { select: { id: true, iouNumber: true, amountRequested: true, amountApproved: true, amountIssued: true } },
          job: { select: { id: true, jobCode: true, name: true, clientName: true, status: true } },
          employee: { select: { id: true, name: true, email: true } },
          items: { where: { status: "ACTIVE" }, select: buildIouSettlementItemSelect(caps) },
          employeeReimbursementPayments: { orderBy: { paymentDate: "desc" } },
        },
      }),
      (db.iouSettlement as any).count({ where }),
    ]);

    await hydrateUserEmployeeCodes(db, caps, rows);

    return NextResponse.json({
      success: true,
      mode: "legacy_settlements",
      data: rows.map(serializeIouSettlement),
      employees: [],
      pagination: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
      summary: {
        totalRecords: totalItems,
        totalPersonalContribution: 0,
        totalAlreadyPaid: 0,
        totalOutstandingReimbursements: 0,
        pendingCount: 0,
        partiallyPaidCount: 0,
        paidCount: 0,
      },
    });
  } catch (err: any) {
    console.error("GET /api/employee-reimbursements error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to load employee reimbursements." },
      { status: 500 }
    );
  }
}

// POST /api/employee-reimbursements
// Records a partial or full reimbursement payment against an EmployeeReimbursement record
// or an APPROVED IouSettlement.
export async function POST(req: NextRequest) {
  let uploadedStoragePath: string | null = null;

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canPay =
    (await checkSessionPermission(session, "iouSettlements", "recordReimbursement")) ||
    (await checkSessionPermission(session, "ious", "recordReimbursement"));
  if (!canPay) {
    return NextResponse.json(
      {
        success: false,
        error: "Forbidden: You do not have permission to record employee reimbursement payments.",
      },
      { status: 403 }
    );
  }

  try {
    let rawPayload: Record<string, any> = {};
    let proofFile: File | null = null;

    const contentType = req.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      rawPayload = {
        employeeReimbursementId:
          String(formData.get("employeeReimbursementId") || "").trim() || null,
        settlementId: String(formData.get("settlementId") || "").trim() || null,
        paymentDate: String(formData.get("paymentDate") || "").trim(),
        amount: formData.get("amount"),
        paymentMethod: String(formData.get("paymentMethod") || "").trim(),
        referenceNumber: String(formData.get("referenceNumber") || "").trim() || null,
        notes: String(formData.get("notes") || "").trim() || null,
      };
      const maybeFile = formData.get("receipt") || formData.get("attachment");
      if (maybeFile && maybeFile instanceof File && maybeFile.size > 0) {
        proofFile = maybeFile;
      }
    } else {
      rawPayload = await req.json();
    }

    const parsed = employeeReimbursementPaymentCreateSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || "Validation failed.",
          issues: parsed.error.flatten().fieldErrors,
        },
        { status: 422 }
      );
    }

    const {
      employeeReimbursementId,
      settlementId: rawSettlementId,
      paymentDate,
      amount,
      paymentMethod,
      referenceNumber,
      notes,
    } = parsed.data;

    const payDateKey = toDateKey(paymentDate);
    const payDateObj = parseDateKeyToUtcMidnight(payDateKey);
    if (!payDateObj) {
      return NextResponse.json(
        { success: false, error: "Valid Payment Date (YYYY-MM-DD) is required." },
        { status: 422 }
      );
    }

    const payAmountDec = roundFinancial(amount, 2);
    if (payAmountDec.lte(0)) {
      return NextResponse.json(
        { success: false, error: "Payment amount must be greater than 0.00." },
        { status: 422 }
      );
    }

    const db = getPrisma();
    const capsPre = await getDbSchemaCapabilities(db);
    if (!capsPre.hasSettlementExt || !capsPre.hasEmployeeReimbursementPayments) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Employee reimbursement payments require the latest database migration on this environment.",
        },
        { status: 503 }
      );
    }

    let resolvedSettlementId = rawSettlementId || null;
    let resolvedReimbRecordId = employeeReimbursementId || null;

    if (resolvedReimbRecordId && capsPre.hasEmployeeReimbursements) {
      const erPre = await (db.employeeReimbursement as any).findUnique({
        where: { id: resolvedReimbRecordId },
        select: { id: true, settlementId: true },
      });
      if (!erPre) {
        return NextResponse.json(
          { success: false, error: "Employee reimbursement record not found." },
          { status: 404 }
        );
      }
      resolvedSettlementId = erPre.settlementId;
    }

    if (!resolvedSettlementId) {
      return NextResponse.json(
        { success: false, error: "Settlement ID or Employee Reimbursement ID is required." },
        { status: 422 }
      );
    }

    const settlementPre = await (db.iouSettlement as any).findFirst({
      where: { id: resolvedSettlementId, deletedAt: null },
      select: buildIouSettlementSelect(capsPre, {
        iou: { select: { id: true, iouNumber: true } },
        job: { select: { id: true, jobCode: true } },
      }),
    });
    if (!settlementPre) {
      return NextResponse.json(
        { success: false, error: "IOU Settlement not found." },
        { status: 404 }
      );
    }

    let attachmentMeta: Record<string, string | null> = {};
    if (proofFile) {
      const buf = Buffer.from(await proofFile.arrayBuffer());
      const val = validateAttachmentBuffer(buf, proofFile.name);
      if (!val.isValid) {
        return NextResponse.json(
          { success: false, error: val.error || "Invalid payment receipt file." },
          { status: 422 }
        );
      }

      const up = await uploadIouReimbursementReceipt({
        buffer: buf,
        originalName: val.sanitizedName,
        jobCode: settlementPre.job?.jobCode || settlementPre.jobId,
        iouNumber: settlementPre.iou?.iouNumber || settlementPre.settlementNumber,
        reimbursementNumber: `ERMB-${Date.now()}`,
        contentType: val.mimeType,
      });

      if (!up.success) {
        return NextResponse.json(
          { success: false, error: up.error || "Failed to upload payment receipt." },
          { status: 500 }
        );
      }
      uploadedStoragePath = up.storagePath;
      attachmentMeta = {
        attachmentName: up.fileName,
        attachmentOriginalName: up.originalFileName,
        attachmentBucket: up.bucketName,
        attachmentStoragePath: up.storagePath,
        attachmentSize: up.fileSize,
        attachmentMimeType: up.mimeType,
      };
    }

    const txResult = await db.$transaction(async (tx) => {
      const caps = await getDbSchemaCapabilities(tx);
      if (!caps.hasSettlementExt || !caps.hasEmployeeReimbursementPayments) {
        throw Object.assign(
          new Error(
            "Employee reimbursement payments require the latest database migration on this environment."
          ),
          { status: 503 }
        );
      }

      // Consistent lock order: IOU (via recalculateIouFinancesTx) -> settlement -> employee_reimbursement
      const { summary: preIouSummary } = await recalculateIouFinancesTx(settlementPre.iouId, tx);
      await tx.$queryRaw`SELECT id FROM "iou_settlements" WHERE id = ${resolvedSettlementId} FOR UPDATE`;
      if (resolvedReimbRecordId && caps.hasEmployeeReimbursements) {
        await tx.$queryRaw`SELECT id FROM "employee_reimbursements" WHERE id = ${resolvedReimbRecordId} FOR UPDATE`;
      }

      const settlement = await (tx.iouSettlement as any).findUnique({
        where: { id: resolvedSettlementId },
        select: buildIouSettlementSelect(caps, {
          iou: {
            select: buildIouSelect(caps, {
              reimbursements: {
                where: { status: "PAID" },
                orderBy: { createdAt: "asc" },
                select: { id: true, settlementId: true, status: true, amount: true },
              },
            }),
          },
          job: { select: { id: true, jobCode: true, name: true } },
          employee: { select: { id: true, name: true, email: true } },
          items: { where: { status: "ACTIVE" }, select: buildIouSettlementItemSelect(caps) },
          employeeReimbursementPayments: true,
          ...(caps.hasEmployeeReimbursements
            ? {
                employeeReimbursements: {
                  orderBy: { createdAt: "asc" },
                },
              }
            : {}),
          additionalApprovals: { select: { id: true, status: true } },
        }),
      });

      if (!settlement || settlement.deletedAt) {
        throw Object.assign(new Error("IOU Settlement not found."), { status: 404 });
      }
      const settlementSt = String(settlement.status).toUpperCase();
      if (settlementSt !== "APPROVED" && settlementSt !== "PARTIALLY_APPROVED") {
        throw Object.assign(
          new Error(
            `Reimbursement payments can only be recorded for APPROVED or PARTIALLY_APPROVED settlements (current: ${settlement.status}).`
          ),
          { status: 422 }
        );
      }

      const pendingAddl = (settlement.additionalApprovals || []).filter(
        (a: any) => String(a.status).toUpperCase() === "PENDING"
      );
      if (pendingAddl.length > 0) {
        throw Object.assign(
          new Error(
            `Cannot record reimbursement payment while ${pendingAddl.length} Additional Cost Approval request(s) remain PENDING.`
          ),
          { status: 422 }
        );
      }

      let targetEr: any = null;
      if (caps.hasEmployeeReimbursements) {
        const erList = settlement.employeeReimbursements || [];
        if (resolvedReimbRecordId) {
          targetEr = erList.find((e: any) => e.id === resolvedReimbRecordId) || null;
          if (!targetEr) {
            throw Object.assign(
              new Error("Employee reimbursement record not found on this settlement."),
              { status: 404 }
            );
          }
        } else {
          const unpaidErs = erList.filter(
            (e: any) => Number(e.outstandingBalance || 0) > 0
          );
          if (unpaidErs.length === 1) {
            targetEr = unpaidErs[0];
            resolvedReimbRecordId = targetEr.id;
          }
        }
      }

      const preSummary = computeSettlementReimbursementSummary({
        iouAmountIssued: settlement.iou?.amountIssued ?? 0,
        settlementStatus: settlement.status,
        items: settlement.items || [],
        employeeReimbursementPayments: settlement.employeeReimbursementPayments || [],
      });

      const iouDueDec = roundFinancial(preIouSummary.reimbursementDue, 2);
      const baseOutstandingDec = targetEr
        ? roundFinancial(targetEr.outstandingBalance || 0, 2)
        : roundFinancial(
            settlement.employeeReimbursementPayable ?? preSummary.employeeReimbursementPayable,
            2
          );
      const outstandingDec = Decimal.max(0, Decimal.min(baseOutstandingDec, iouDueDec));

      if (outstandingDec.lte(0)) {
        throw Object.assign(
          new Error(
            "This employee reimbursement has already been paid in full. Duplicate payment is not allowed."
          ),
          { status: 422 }
        );
      }
      if (payAmountDec.gt(outstandingDec)) {
        throw Object.assign(
          new Error(
            `Payment amount (LKR ${payAmountDec.toFixed(
              2
            )}) exceeds outstanding reimbursement payable (LKR ${outstandingDec.toFixed(2)}).`
          ),
          { status: 422 }
        );
      }

      const paymentNumber = await generateNextEmployeeReimbursementPaymentNumberTx(tx);
      const createdPayment = await (tx.employeeReimbursementPayment as any).create({
        data: {
          paymentNumber,
          ...(caps.hasEmployeeReimbursements && resolvedReimbRecordId
            ? { employeeReimbursementId: resolvedReimbRecordId }
            : {}),
          settlementId: settlement.id,
          iouId: settlement.iouId,
          jobId: settlement.jobId,
          employeeId: settlement.employeeId,
          paymentDate: payDateObj,
          amount: payAmountDec.toFixed(2),
          paymentMethod: paymentMethod.trim(),
          referenceNumber: referenceNumber?.trim() || null,
          notes: notes?.trim() || null,
          status: "ACTIVE",
          createdById: session.userId,
          ...attachmentMeta,
        },
      });

      await recalculateIouFinancesTx(settlement.iouId, tx);

      const postSettlement = await (tx.iouSettlement as any).findUnique({
        where: { id: settlement.id },
        include: {
          iou: {
            select: {
              id: true,
              iouNumber: true,
              amountRequested: true,
              amountApproved: true,
              amountIssued: true,
              totalReturnedAmount: true,
              remainingBalance: true,
              reimbursementDue: true,
              reimbursements: {
                where: { status: "PAID" },
                orderBy: { createdAt: "asc" },
                select: { id: true, settlementId: true, status: true, amount: true },
              },
            },
          },
          job: { select: { id: true, jobCode: true, name: true, clientName: true } },
          employee: { select: { id: true, name: true, email: true } },
          items: { orderBy: { rowNumber: "asc" }, select: buildIouSettlementItemSelect(caps) },
          employeeReimbursementPayments: {
            orderBy: { paymentDate: "desc" },
            include: {
              employee: { select: { id: true, name: true, email: true } },
              createdBy: { select: { id: true, name: true } },
              reversedBy: { select: { id: true, name: true } },
            },
          },
          ...(caps.hasEmployeeReimbursements
            ? {
                employeeReimbursements: {
                  orderBy: { createdAt: "asc" },
                  include: {
                    settlement: { select: { id: true, settlementNumber: true } },
                    iou: { select: { id: true, iouNumber: true } },
                    job: { select: { id: true, jobCode: true, name: true, clientName: true } },
                    jobCostCategory: { select: { id: true, name: true } },
                    employee: { select: { id: true, name: true, email: true } },
                    payments: {
                      orderBy: { paymentDate: "desc" },
                      include: {
                        employee: { select: { id: true, name: true, email: true } },
                        createdBy: { select: { id: true, name: true } },
                        reversedBy: { select: { id: true, name: true } },
                      },
                    },
                  },
                },
              }
            : {}),
          additionalApprovals: { orderBy: { createdAt: "asc" } },
        },
      });

      const updatedEr =
        caps.hasEmployeeReimbursements && resolvedReimbRecordId
          ? (postSettlement?.employeeReimbursements || []).find(
              (e: any) => e.id === resolvedReimbRecordId
            ) || null
          : null;

      const postRemaining = updatedEr
        ? Number(updatedEr.outstandingBalance || 0)
        : Number(postSettlement?.employeeReimbursementPayable || 0);
      const isFullyPaid = postRemaining <= 0;

      await (tx.iouSettlementAuditLog as any).create({
        data: {
          settlementId: settlement.id,
          iouId: settlement.iouId,
          userId: session.userId,
          action: "EMPLOYEE_REIMBURSEMENT_PAID",
          previousData: {
            reimbursementNumber: targetEr?.reimbursementNumber || null,
            outstandingPayable: outstandingDec.toNumber(),
            reimbursementStatus: targetEr?.paymentStatus || preSummary.reimbursementStatus,
          },
          newData: {
            paymentNumber,
            reimbursementNumber: updatedEr?.reimbursementNumber || null,
            paymentDate: payDateKey,
            amount: payAmountDec.toNumber(),
            paymentMethod: paymentMethod.trim(),
            referenceNumber: referenceNumber?.trim() || null,
            remainingPayable: postRemaining,
            reimbursementStatus: updatedEr?.paymentStatus || postSettlement?.reimbursementStatus,
          },
        },
      });

      const financeUserIds = await getFinanceReimbursementUserIdsTx(tx);
      const notifyRecipients = Array.from(
        new Set([...financeUserIds, settlement.employeeId].filter(Boolean))
      );

      await dispatchEmployeeReimbursementNotificationsTx(tx, {
        userIds: notifyRecipients,
        type: isFullyPaid
          ? "EMPLOYEE_REIMBURSEMENT_FULL_PAYMENT"
          : "EMPLOYEE_REIMBURSEMENT_PARTIAL_PAYMENT",
        title: isFullyPaid
          ? `Reimbursement Fully Paid — ${updatedEr?.reimbursementNumber || settlement.settlementNumber}`
          : `Partial Reimbursement Paid — ${updatedEr?.reimbursementNumber || settlement.settlementNumber}`,
        message: isFullyPaid
          ? `Payment ${paymentNumber} of LKR ${payAmountDec.toFixed(
              2
            )} settled the full reimbursement due to ${
              settlement.employee?.name || "Employee"
            } (${resolveEmployeeCode(settlement.employee)}).`
          : `Partial payment ${paymentNumber} of LKR ${payAmountDec.toFixed(
              2
            )} recorded. Remaining payable: LKR ${postRemaining.toFixed(2)}.`,
        linkUrl: `/admin/employee-reimbursements`,
        dedupKeyPrefix: `ermb:${isFullyPaid ? "full" : "partial"}:${createdPayment.id}`,
        metadata: {
          paymentId: createdPayment.id,
          paymentNumber,
          employeeReimbursementId: resolvedReimbRecordId,
          settlementId: settlement.id,
          amount: payAmountDec.toNumber(),
          remainingPayable: postRemaining,
        },
      });

      await hydrateUserEmployeeCodes(tx, caps, postSettlement);

      return { createdPayment, postSettlement, updatedEr };
    });

    await logAuditEvent({
      userId: session.userId,
      action: "RECORD_EMPLOYEE_REIMBURSEMENT_PAYMENT",
      resource: "iouSettlements",
      resourceId: resolvedSettlementId,
      details: {
        paymentNumber: txResult.createdPayment.paymentNumber,
        employeeReimbursementId: resolvedReimbRecordId,
        amount: payAmountDec.toNumber(),
        paymentMethod,
        remainingPayable: txResult.updatedEr
          ? Number(txResult.updatedEr.outstandingBalance || 0)
          : Number(txResult.postSettlement?.employeeReimbursementPayable || 0),
        reimbursementStatus:
          txResult.updatedEr?.paymentStatus || txResult.postSettlement?.reimbursementStatus,
      },
      req,
    });

    return NextResponse.json(
      {
        success: true,
        message: `Reimbursement payment ${txResult.createdPayment.paymentNumber} (LKR ${payAmountDec.toFixed(
          2
        )}) recorded.`,
        data: serializeIouSettlement(txResult.postSettlement),
        reimbursementRecord: txResult.updatedEr
          ? serializeEmployeeReimbursement(txResult.updatedEr)
          : null,
      },
      { status: 201 }
    );
  } catch (err: any) {
    if (uploadedStoragePath) {
      await cleanupOrphanedStorageFiles([uploadedStoragePath], IOU_SETTLEMENTS_BUCKET);
    }
    const statusCode = err?.status || 500;
    if (statusCode >= 500) {
      console.error("POST /api/employee-reimbursements error:", err);
    }
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to record employee reimbursement payment." },
      { status: statusCode }
    );
  }
}
