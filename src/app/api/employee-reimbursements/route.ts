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
  recalculateIouFinancesTx,
  resolveEmployeeCode,
  serializeIouSettlement,
} from "@/lib/iou-helpers";
import { computeSettlementReimbursementSummary } from "@/lib/iou-calculations";
import {
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
} from "@/lib/db-schema-compat";

// GET /api/employee-reimbursements
// Lists IOU Settlements with employee personal contribution & reimbursement tracking,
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
      { success: false, error: "Forbidden: You do not have permission to view Employee Reimbursements." },
      { status: 403 }
    );
  }

  try {
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);
    if (!caps.hasSettlementExt || !caps.hasEmployeeReimbursementPayments) {
      return NextResponse.json({
        success: true,
        data: [],
        schemaPendingMigration: true,
        pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 1 },
        summary: {
          totalRecords: 0,
          totalPersonalContribution: 0,
          totalAlreadyPaid: 0,
          totalOutstandingPayable: 0,
          pendingCount: 0,
          partiallyPaidCount: 0,
          paidCount: 0,
        },
      });
    }

    const { searchParams } = new URL(req.url);
    const search = searchParams.get("search")?.trim() || "";
    const jobId = searchParams.get("jobId")?.trim() || "";
    const statusFilter = searchParams.get("reimbursementStatus")?.trim().toUpperCase() || "ALL";
    const dateFrom = searchParams.get("dateFrom")?.trim() || "";
    const dateTo = searchParams.get("dateTo")?.trim() || "";
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get("limit") || "20", 10)));
    const skip = (page - 1) * limit;

    const { where: visWhere } = await buildSettlementVisibilityWhere(session);

    const where: any = {
      deletedAt: null,
      status: { not: "CANCELLED" },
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
    if (dateFrom || dateTo) {
      where.settlementDate = {};
      if (dateFrom) {
        const d = parseDateKeyToUtcMidnight(dateFrom);
        if (d) where.settlementDate.gte = d;
      }
      if (dateTo) {
        const d = parseDateKeyToUtcMidnight(dateTo);
        if (d) {
          d.setUTCHours(23, 59, 59, 999);
          where.settlementDate.lte = d;
        }
      }
    }

    if (search) {
      const searchConds = [
        { settlementNumber: { contains: search, mode: "insensitive" } },
        { iou: { iouNumber: { contains: search, mode: "insensitive" } } },
        { job: { jobCode: { contains: search, mode: "insensitive" } } },
        { job: { name: { contains: search, mode: "insensitive" } } },
        { employee: { name: { contains: search, mode: "insensitive" } } },
        { employee: { email: { contains: search, mode: "insensitive" } } },
        { employeeId: { contains: search, mode: "insensitive" } },
      ];
      if (where.OR) {
        where.AND = [{ OR: where.OR }, { OR: searchConds }];
        delete where.OR;
      } else {
        where.OR = searchConds;
      }
    }

    const baseVisibleWhere: any = {
      deletedAt: null,
      status: { not: "CANCELLED" },
      employeePersonalContribution: { gt: 0 },
      ...(visWhere.OR ? { OR: visWhere.OR } : {}),
    };

    const [rows, totalItems, allVisible] = await Promise.all([
      (db.iouSettlement as any).findMany({
        where,
        orderBy: [{ settlementDate: "desc" }, { createdAt: "desc" }],
        skip,
        take: limit,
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
              status: true,
            },
          },
          job: {
            select: { id: true, jobCode: true, name: true, clientName: true, status: true },
          },
          employee: { select: { id: true, name: true, email: true } },
          items: {
            where: { status: "ACTIVE" },
            select: buildIouSettlementItemSelect(caps),
          },
          employeeReimbursementPayments: {
            orderBy: { paymentDate: "desc" },
            include: {
              employee: { select: { id: true, name: true, email: true } },
              createdBy: { select: { id: true, name: true } },
              reversedBy: { select: { id: true, name: true } },
            },
          },
        },
      }),
      (db.iouSettlement as any).count({ where }),
      (db.iouSettlement as any).findMany({
        where: baseVisibleWhere,
        select: {
          status: true,
          employeePersonalContribution: true,
          reimbursementPaidAmount: true,
          employeeReimbursementPayable: true,
          reimbursementStatus: true,
        },
      }),
    ]);

    let totalPersonalContribution = new Decimal(0);
    let totalAlreadyPaid = new Decimal(0);
    let totalOutstandingReimbursements = new Decimal(0);
    let pendingCount = 0;
    let partiallyPaidCount = 0;
    let paidCount = 0;

    for (const row of allVisible) {
      totalPersonalContribution = totalPersonalContribution.plus(
        roundFinancial(row.employeePersonalContribution || 0, 2)
      );
      totalAlreadyPaid = totalAlreadyPaid.plus(
        roundFinancial(row.reimbursementPaidAmount || 0, 2)
      );
      if (String(row.status).toUpperCase() === "APPROVED") {
        totalOutstandingReimbursements = totalOutstandingReimbursements.plus(
          roundFinancial(row.employeeReimbursementPayable || 0, 2)
        );
      }
      const rSt = String(row.reimbursementStatus || "NONE").toUpperCase();
      if (rSt === "PENDING") pendingCount++;
      else if (rSt === "PARTIALLY_PAID") partiallyPaidCount++;
      else if (rSt === "PAID") paidCount++;
    }

    return NextResponse.json({
      success: true,
      data: rows.map(serializeIouSettlement),
      pagination: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
      summary: {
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
  } catch (err: any) {
    console.error("GET /api/employee-reimbursements error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to load employee reimbursements." },
      { status: 500 }
    );
  }
}

// POST /api/employee-reimbursements
// Records a partial or full reimbursement payment against an APPROVED IouSettlement.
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
        settlementId: String(formData.get("settlementId") || "").trim(),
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

    const { settlementId, paymentDate, amount, paymentMethod, referenceNumber, notes } =
      parsed.data;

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
        { success: false, error: "Employee reimbursement payments require the latest database migration on this environment." },
        { status: 503 }
      );
    }
    const settlementPre = await (db.iouSettlement as any).findFirst({
      where: { id: settlementId, deletedAt: null },
      select: buildIouSettlementSelect(capsPre, {
        iou: { select: { id: true, iouNumber: true } },
        job: { select: { id: true, jobCode: true } },
      }),
    });
    if (!settlementPre) {
      return NextResponse.json({ success: false, error: "IOU Settlement not found." }, { status: 404 });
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
          new Error("Employee reimbursement payments require the latest database migration on this environment."),
          { status: 503 }
        );
      }

      await tx.$queryRaw`SELECT id FROM "iou_settlements" WHERE id = ${settlementId} FOR UPDATE`;

      const settlement = await (tx.iouSettlement as any).findUnique({
        where: { id: settlementId },
        select: buildIouSettlementSelect(caps, {
          iou: true,
          job: { select: { id: true, jobCode: true, name: true } },
          employee: { select: { id: true, name: true, email: true } },
          items: { where: { status: "ACTIVE" }, select: buildIouSettlementItemSelect(caps) },
          employeeReimbursementPayments: true,
          additionalApprovals: { select: { id: true, status: true } },
        }),
      });

      if (!settlement || settlement.deletedAt) {
        throw Object.assign(new Error("IOU Settlement not found."), { status: 404 });
      }
      if (String(settlement.status).toUpperCase() !== "APPROVED") {
        throw Object.assign(
          new Error(
            `Reimbursement payments can only be recorded for APPROVED settlements (current: ${settlement.status}).`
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

      const preSummary = computeSettlementReimbursementSummary({
        iouAmountIssued: settlement.iou?.amountIssued ?? 0,
        items: settlement.items || [],
        employeeReimbursementPayments: settlement.employeeReimbursementPayments || [],
      });

      const outstandingDec = roundFinancial(preSummary.employeeReimbursementPayable, 2);
      if (outstandingDec.lte(0)) {
        throw Object.assign(
          new Error("No outstanding employee reimbursement payable remains on this settlement."),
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
          additionalApprovals: { orderBy: { createdAt: "asc" } },
        },
      });

      const postRemaining = Number(postSettlement?.employeeReimbursementPayable || 0);
      const isFullyPaid = postRemaining <= 0;

      await (tx.iouSettlementAuditLog as any).create({
        data: {
          settlementId: settlement.id,
          iouId: settlement.iouId,
          userId: session.userId,
          action: "EMPLOYEE_REIMBURSEMENT_PAID",
          previousData: {
            outstandingPayable: preSummary.employeeReimbursementPayable,
            reimbursementStatus: preSummary.reimbursementStatus,
          },
          newData: {
            paymentNumber,
            paymentDate: payDateKey,
            amount: payAmountDec.toNumber(),
            paymentMethod: paymentMethod.trim(),
            referenceNumber: referenceNumber?.trim() || null,
            remainingPayable: postRemaining,
            reimbursementStatus: postSettlement?.reimbursementStatus,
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
          ? `Reimbursement Fully Paid — ${settlement.settlementNumber}`
          : `Partial Reimbursement Paid — ${settlement.settlementNumber}`,
        message: isFullyPaid
          ? `Payment ${paymentNumber} of LKR ${payAmountDec.toFixed(
              2
            )} settled the full reimbursement due to ${settlement.employee?.name || "Employee"} (${resolveEmployeeCode(
              settlement.employee
            )}).`
          : `Partial payment ${paymentNumber} of LKR ${payAmountDec.toFixed(
              2
            )} recorded. Remaining payable: LKR ${postRemaining.toFixed(2)}.`,
        linkUrl: `/admin/iou-settlements/${settlement.id}`,
        dedupKeyPrefix: `ermb:${isFullyPaid ? "full" : "partial"}:${createdPayment.id}`,
        metadata: {
          paymentId: createdPayment.id,
          paymentNumber,
          settlementId: settlement.id,
          amount: payAmountDec.toNumber(),
          remainingPayable: postRemaining,
        },
      });

      return { createdPayment, postSettlement };
    });

    await logAuditEvent({
      userId: session.userId,
      action: "RECORD_EMPLOYEE_REIMBURSEMENT_PAYMENT",
      resource: "iouSettlements",
      resourceId: settlementId,
      details: {
        paymentNumber: txResult.createdPayment.paymentNumber,
        amount: payAmountDec.toNumber(),
        paymentMethod,
        remainingPayable: Number(txResult.postSettlement?.employeeReimbursementPayable || 0),
        reimbursementStatus: txResult.postSettlement?.reimbursementStatus,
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
