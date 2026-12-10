import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { Decimal, roundFinancial } from "@/lib/financial";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import { validateAttachmentBuffer } from "@/lib/file-validation";
import { COMPANY_NAME_UPPER, COMPANY_ADDRESS } from "@/lib/company-info";
import {
  IOU_SETTLEMENTS_BUCKET,
  cleanupOrphanedStorageFiles,
  uploadIouSettlementAttachment,
} from "@/lib/supabase";
import { iouSettlementCreateSchema } from "@/lib/validations/iou";
import {
  computeSettlementLineAmount,
  computeSettlementReimbursementSummary,
  isIouEligibleForSettlement,
  normalizeExpensePaymentSourceAllocation,
} from "@/lib/iou-calculations";
import {
  buildSettlementVisibilityWhere,
  canUserAccessIouRecord,
  checkIouExpenseDuplicateRisks,
  dispatchEmployeeReimbursementNotificationsTx,
  generateNextSettlementNumberTx,
  getFinanceReimbursementUserIdsTx,
  recalculateIouFinancesTx,
  serializeIouSettlement,
} from "@/lib/iou-helpers";
import { syncSettlementAdditionalApprovalsTx } from "@/lib/additional-approval-helpers";
import { startApprovalWorkflowTx } from "@/lib/approval-engine";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
  sanitizeIouItemWriteData,
  sanitizeSettlementWriteData,
} from "@/lib/db-schema-compat";

function csvCell(val: unknown): string {
  const s = String(val ?? "").replace(/"/g, '""');
  return `"${s}"`;
}

// GET /api/iou-settlements
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canView = await checkSessionPermission(session, "iouSettlements", "view");
  if (!canView) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to view IOU settlements." },
      { status: 403 }
    );
  }

  try {
    const db = getPrisma();
    const { searchParams } = new URL(req.url);
    const search = searchParams.get("search")?.trim() || "";
    const iouId = searchParams.get("iouId")?.trim();
    const jobId = searchParams.get("jobId")?.trim();
    const employeeId = searchParams.get("employeeId")?.trim();
    const status = searchParams.get("status")?.trim();
    const dateFrom = searchParams.get("dateFrom")?.trim();
    const dateTo = searchParams.get("dateTo")?.trim();
    const exportType = searchParams.get("export")?.trim();
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get("limit") || "15", 10)));
    const skip = (page - 1) * limit;

    if (exportType === "csv") {
      const canExport = await checkSessionPermission(session, "iouSettlements", "export");
      if (!canExport) {
        return NextResponse.json(
          { success: false, error: "Forbidden: You do not have permission to export IOU settlements." },
          { status: 403 }
        );
      }
    }

    const { where: visWhere, authorizedIds } = await buildSettlementVisibilityWhere(session);
    const where: any = { deletedAt: null };

    if (visWhere.OR) {
      where.OR = visWhere.OR;
    } else if (visWhere.id) {
      where.id = visWhere.id;
    }

    if (iouId && iouId !== "all") {
      where.iouId = iouId;
    }
    if (jobId && jobId !== "all") {
      where.jobId = jobId;
    }
    if (employeeId && employeeId !== "all") {
      if (!authorizedIds || authorizedIds.includes(employeeId)) {
        where.employeeId = employeeId;
      } else {
        where.employeeId = "__FORBIDDEN_SCOPE__";
      }
    }
    if (status && status !== "all") {
      where.status = status.toUpperCase();
    }

    if (dateFrom || dateTo) {
      where.settlementDate = {};
      if (dateFrom) {
        const dFrom = parseDateKeyToUtcMidnight(dateFrom);
        if (dFrom) where.settlementDate.gte = dFrom;
      }
      if (dateTo) {
        const dTo = parseDateKeyToUtcMidnight(dateTo);
        if (dTo) {
          dTo.setUTCHours(23, 59, 59, 999);
          where.settlementDate.lte = dTo;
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
      ];
      if (where.OR) {
        where.AND = [{ OR: where.OR }, { OR: searchConds }];
        delete where.OR;
      } else {
        where.OR = searchConds;
      }
    }

    const caps = await getDbSchemaCapabilities(db);

    const [rows, totalItems, allVisible] = await Promise.all([
      (db.iouSettlement as any).findMany({
        where,
        orderBy: [{ settlementDate: "desc" }, { createdAt: "desc" }],
        ...(exportType === "csv" ? {} : { skip, take: limit }),
        select: buildIouSettlementSelect(caps, {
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
          createdBy: { select: { id: true, name: true } },
          submittedBy: { select: { id: true, name: true } },
          approvedBy: { select: { id: true, name: true } },
          items: {
            where: { status: "ACTIVE" },
            select: buildIouSettlementItemSelect(caps),
          },
          ...(caps.hasEmployeeReimbursementPayments
            ? {
                employeeReimbursementPayments: {
                  orderBy: { paymentDate: "desc" },
                  include: {
                    employee: { select: { id: true, name: true, email: true } },
                    createdBy: { select: { id: true, name: true } },
                    reversedBy: { select: { id: true, name: true } },
                  },
                },
              }
            : {}),
          attachments: {
            where: { deletedAt: null },
            select: { id: true, fileName: true, scope: true },
          },
        }),
      }),
      (db.iouSettlement as any).count({ where }),
      (db.iouSettlement as any).findMany({
        where: { deletedAt: null, ...(visWhere.OR ? { OR: visWhere.OR } : {}) },
        select: { status: true, totalExpenseAmount: true },
      }),
    ]);

    const serialized = rows.map((r: any) => serializeIouSettlement(r));

    if (exportType === "csv") {
      const headers = [
        "Settlement Number",
        "IOU Number",
        "Job Code",
        "Job Name",
        "Employee",
        "Settlement Date",
        "Status",
        "Total Actual Expense (LKR)",
        "IOU Returned Cash (LKR)",
        "Reimbursement Due (LKR)",
        "Line Count",
        "Approved By",
      ];
      const csvRows = serialized.map((s: any) => [
        csvCell(s.settlementNumber),
        csvCell(s.iouNumber),
        csvCell(s.jobCode),
        csvCell(s.jobName),
        csvCell(s.employeeName),
        csvCell(s.settlementDate),
        csvCell(s.status),
        csvCell(Number(s.totalExpenseAmount || 0).toFixed(2)),
        csvCell(Number(s.amountReturnedOnIou || 0).toFixed(2)),
        csvCell(Number(s.reimbursementDueOnIou || 0).toFixed(2)),
        csvCell(s.itemCount ?? 0),
        csvCell(s.approvedByName || ""),
      ]);

      const csvContent =
        "\uFEFF" +
        [
          [COMPANY_NAME_UPPER].map(csvCell).join(","),
          [COMPANY_ADDRESS].map(csvCell).join(","),
          ["IOU SETTLEMENT REGISTER"].map(csvCell).join(","),
          "",
          headers.map(csvCell).join(","),
          ...csvRows.map((r: string[]) => r.join(",")),
        ].join("\r\n");

      return new NextResponse(csvContent, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="IOU-Settlements-${new Date()
            .toISOString()
            .split("T")[0]}.csv"`,
        },
      });
    }

    let draftCount = 0;
    let submittedCount = 0;
    let approvedCount = 0;
    let approvedExpenseDec = new Decimal(0);
    let submittedExpenseDec = new Decimal(0);

    for (const s of allVisible) {
      const st = String(s.status || "").toUpperCase();
      if (st === "DRAFT") draftCount++;
      if (st === "SUBMITTED") {
        submittedCount++;
        submittedExpenseDec = submittedExpenseDec.plus(roundFinancial(s.totalExpenseAmount, 2));
      }
      if (st === "APPROVED") {
        approvedCount++;
        approvedExpenseDec = approvedExpenseDec.plus(roundFinancial(s.totalExpenseAmount, 2));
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
        totalCount: allVisible.length,
        draftCount,
        submittedCount,
        approvedCount,
        approvedExpenseTotal: roundFinancial(approvedExpenseDec, 2).toNumber(),
        submittedExpenseTotal: roundFinancial(submittedExpenseDec, 2).toNumber(),
      },
    });
  } catch (err: any) {
    console.error("GET /api/iou-settlements error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to fetch IOU settlements." },
      { status: 500 }
    );
  }
}

// POST /api/iou-settlements
// Supports application/json or multipart/form-data (`payload`, `settlementFiles`, `lineFile_<clientLineKey>`)
export async function POST(req: NextRequest) {
  const uploadedPaths: string[] = [];

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canCreate = await checkSessionPermission(session, "iouSettlements", "create");
  if (!canCreate) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to create IOU settlements." },
      { status: 403 }
    );
  }

  try {
    const contentType = req.headers.get("content-type") || "";
    let rawPayload: any = null;
    const settlementFiles: File[] = [];
    const lineFilesByKey = new Map<string, File[]>();

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const payloadStr = String(formData.get("payload") || "").trim();
      if (!payloadStr) {
        return NextResponse.json(
          { success: false, error: "Missing settlement payload in multipart request." },
          { status: 422 }
        );
      }
      try {
        rawPayload = JSON.parse(payloadStr);
      } catch {
        return NextResponse.json(
          { success: false, error: "Invalid JSON payload." },
          { status: 400 }
        );
      }

      for (const [key, val] of formData.entries()) {
        if (!(val instanceof File) || val.size <= 0) continue;
        if (key === "settlementFiles") {
          settlementFiles.push(val);
        } else if (key.startsWith("lineFile_")) {
          const lineKey = key.slice("lineFile_".length);
          const list = lineFilesByKey.get(lineKey) || [];
          list.push(val);
          lineFilesByKey.set(lineKey, list);
        }
      }
    } else {
      rawPayload = await req.json();
    }

    const parsed = iouSettlementCreateSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || "Validation failed.",
          issues: parsed.error.issues,
        },
        { status: 422 }
      );
    }

    const { iouId, settlementDate, notes, submitImmediately, confirmNotDuplicate, items } =
      parsed.data;

    if (submitImmediately) {
      const canSubmit = await checkSessionPermission(session, "iouSettlements", "submit");
      if (!canSubmit) {
        return NextResponse.json(
          {
            success: false,
            error: "Forbidden: You do not have permission to submit settlements for approval.",
          },
          { status: 403 }
        );
      }
    }

    const hasAttachments = settlementFiles.length > 0 || lineFilesByKey.size > 0;
    if (hasAttachments) {
      const canUpload = await checkSessionPermission(
        session,
        "iouSettlements",
        "uploadAttachment"
      );
      if (!canUpload) {
        return NextResponse.json(
          {
            success: false,
            error: "Forbidden: You do not have permission to upload bill/receipt attachments.",
          },
          { status: 403 }
        );
      }
    }

    const settleDateKey = toDateKey(settlementDate);
    const settleDateObj = parseDateKeyToUtcMidnight(settleDateKey);
    if (!settleDateObj) {
      return NextResponse.json(
        { success: false, error: "Valid Settlement Date is required." },
        { status: 422 }
      );
    }

    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);
    const iou = await (db.iou as any).findFirst({
      where: { id: iouId, deletedAt: null },
      select: buildIouSelect(caps, {
        job: {
          include: {
            costItems: {
              include: { category: { select: { id: true, name: true } } },
            },
          },
        },
        requestedBy: { select: { id: true, name: true, email: true } },
      }),
    });

    if (!iou || !iou.job || iou.job.deletedAt) {
      return NextResponse.json(
        { success: false, error: "Selected IOU or its linked Job was not found." },
        { status: 404 }
      );
    }

    const iouAccess = await canUserAccessIouRecord(session, iou, "view");
    if (!iouAccess.allowed) {
      return NextResponse.json(
        { success: false, error: iouAccess.reason || "Forbidden: Cannot settle this IOU." },
        { status: 403 }
      );
    }

    if (!isIouEligibleForSettlement(iou.status, iou.amountIssued, iou.deletedAt)) {
      return NextResponse.json(
        {
          success: false,
          error: `IOU ${iou.iouNumber} has status "${iou.status}" and is not eligible for settlement.`,
        },
        { status: 422 }
      );
    }

    const jobCostItemMap = new Map<string, any>();
    for (const ci of iou.job.costItems || []) {
      jobCostItemMap.set(ci.id, ci);
    }

    let totalExpenseDec = new Decimal(0);
    const normalizedItems: any[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const rawItem = items[idx];
      const rowNumber = idx + 1;
      const expDateKey = toDateKey(rawItem.expenseDate);
      const expDateObj = parseDateKeyToUtcMidnight(expDateKey);
      if (!expDateObj) {
        return NextResponse.json(
          { success: false, error: `Line #${rowNumber}: Valid expense date is required.` },
          { status: 422 }
        );
      }

      const amtDec = computeSettlementLineAmount({
        quantity: rawItem.quantity,
        unitPrice: rawItem.unitPrice,
        amount: rawItem.amount,
      });
      if (amtDec.lte(0)) {
        return NextResponse.json(
          { success: false, error: `Line #${rowNumber}: Amount must be greater than 0.00.` },
          { status: 422 }
        );
      }

      const alloc = normalizeExpensePaymentSourceAllocation({
        amount: amtDec.toNumber(),
        paymentSource: rawItem.paymentSource,
        companyAdvanceAmount: rawItem.companyAdvanceAmount,
        personalMoneyAmount: rawItem.personalMoneyAmount,
      });
      if (!alloc.valid) {
        return NextResponse.json(
          { success: false, error: `Line #${rowNumber}: ${alloc.error}` },
          { status: 422 }
        );
      }
      if (alloc.personalMoneyAmount.gt(0)) {
        const canRecordPersonal = await checkSessionPermission(
          session,
          "iouSettlements",
          "recordPersonalContribution"
        );
        if (!canRecordPersonal) {
          return NextResponse.json(
            {
              success: false,
              error: `Forbidden: You do not have permission to record Employee Personal Contributions.`,
            },
            { status: 403 }
          );
        }
      }

      let resolvedCategoryId = rawItem.jobCostCategoryId || null;
      let resolvedCategoryName = rawItem.jobCostCategoryName || null;
      let resolvedCostItemId = rawItem.jobCostItemId || null;
      let resolvedComponentName = rawItem.componentName.trim();

      if (!rawItem.isUnbudgeted) {
        if (!resolvedCostItemId || !jobCostItemMap.has(resolvedCostItemId)) {
          return NextResponse.json(
            {
              success: false,
              error: `Line #${rowNumber}: Selected Job cost component does not belong to Job ${iou.job.jobCode}.`,
            },
            { status: 422 }
          );
        }
        const matched = jobCostItemMap.get(resolvedCostItemId);
        resolvedCategoryId = matched.categoryId || resolvedCategoryId;
        resolvedCategoryName = matched.category?.name || resolvedCategoryName;
        resolvedComponentName = matched.description || resolvedComponentName;
      } else {
        resolvedCostItemId = null;
        resolvedCategoryId = null;
      }

      totalExpenseDec = totalExpenseDec.plus(amtDec);
      normalizedItems.push({
        rowNumber,
        clientLineKey: rawItem.clientLineKey || null,
        expenseDateObj: expDateObj,
        expenseDateKey: expDateKey!,
        isUnbudgeted: Boolean(rawItem.isUnbudgeted),
        jobCostCategoryId: resolvedCategoryId,
        jobCostCategoryName: resolvedCategoryName,
        jobCostItemId: resolvedCostItemId,
        componentName: resolvedComponentName,
        expenseClassification: rawItem.expenseClassification || null,
        description: rawItem.description.trim(),
        vendorName: rawItem.vendorName?.trim() || null,
        receiptNumber: rawItem.receiptNumber?.trim() || null,
        quantity:
          rawItem.quantity !== null && rawItem.quantity !== undefined
            ? roundFinancial(rawItem.quantity, 4).toFixed(4)
            : null,
        unit: rawItem.unit?.trim() || null,
        unitPrice:
          rawItem.unitPrice !== null && rawItem.unitPrice !== undefined
            ? roundFinancial(rawItem.unitPrice, 2).toFixed(2)
            : null,
        amountNum: amtDec.toNumber(),
        amountStr: amtDec.toFixed(2),
        paymentSource: alloc.paymentSource,
        companyAdvanceAmountStr: alloc.companyAdvanceAmount.toFixed(2),
        personalMoneyAmountStr: alloc.personalMoneyAmount.toFixed(2),
        notes: rawItem.notes?.trim() || null,
      });
    }

    const dupResult = await checkIouExpenseDuplicateRisks({
      jobId: iou.jobId,
      items: normalizedItems.map((it) => ({
        rowNumber: it.rowNumber,
        receiptNumber: it.receiptNumber,
        vendorName: it.vendorName,
        description: it.description,
        expenseDate: it.expenseDateKey,
        amount: it.amountNum,
      })),
      confirmNotDuplicate,
    });

    if (dupResult.blockedError) {
      return NextResponse.json(
        { success: false, doubleCountBlocked: true, error: dupResult.blockedError },
        { status: 409 }
      );
    }

    if (dupResult.requiresConfirmation) {
      return NextResponse.json(
        {
          success: false,
          requiresConfirmation: true,
          error: dupResult.warningMessage,
        },
        { status: 409 }
      );
    }

    // Validate all attached files via binary magic bytes before uploading
    const validatedSettlementFiles: Array<{
      buffer: Buffer;
      sanitizedName: string;
      mimeType: string;
      fileHash: string;
    }> = [];
    for (const sf of settlementFiles) {
      const buf = Buffer.from(await sf.arrayBuffer());
      const check = validateAttachmentBuffer(buf, sf.name);
      if (!check.isValid) {
        return NextResponse.json(
          { success: false, error: check.error || `Invalid file "${sf.name}".` },
          { status: 422 }
        );
      }
      validatedSettlementFiles.push({
        buffer: buf,
        sanitizedName: check.sanitizedName,
        mimeType: check.mimeType,
        fileHash: crypto.createHash("sha256").update(buf).digest("hex"),
      });
    }

    const validatedLineFiles = new Map<
      number,
      Array<{
        buffer: Buffer;
        sanitizedName: string;
        mimeType: string;
        fileHash: string;
      }>
    >();
    for (const ni of normalizedItems) {
      if (!ni.clientLineKey) continue;
      const filesForLine = lineFilesByKey.get(ni.clientLineKey) || [];
      if (filesForLine.length === 0) continue;
      const list: any[] = [];
      for (const lf of filesForLine) {
        const buf = Buffer.from(await lf.arrayBuffer());
        const check = validateAttachmentBuffer(buf, lf.name);
        if (!check.isValid) {
          return NextResponse.json(
            {
              success: false,
              error: `Line #${ni.rowNumber}: ${check.error || `Invalid file "${lf.name}".`}`,
            },
            { status: 422 }
          );
        }
        list.push({
          buffer: buf,
          sanitizedName: check.sanitizedName,
          mimeType: check.mimeType,
          fileHash: crypto.createHash("sha256").update(buf).digest("hex"),
        });
      }
      validatedLineFiles.set(ni.rowNumber, list);
    }

    const targetStatus = submitImmediately ? "SUBMITTED" : "DRAFT";
    const totalExpenseFixed = roundFinancial(totalExpenseDec, 2).toFixed(2);
    const now = new Date();
    const initialReimbSummary = computeSettlementReimbursementSummary({
      iouAmountIssued: iou.amountIssued,
      items: normalizedItems.map((ni) => ({
        status: "ACTIVE",
        amount: ni.amountNum,
        paymentSource: ni.paymentSource,
        companyAdvanceAmount: ni.companyAdvanceAmountStr,
        personalMoneyAmount: ni.personalMoneyAmountStr,
      })),
    });

    const createdSettlementId = await db.$transaction(async (tx) => {
      const settlementNumber = await generateNextSettlementNumberTx(tx);

      const created = await (tx.iouSettlement as any).create({
        data: sanitizeSettlementWriteData(
          {
            settlementNumber,
            iouId: iou.id,
            jobId: iou.jobId,
            employeeId: iou.requestedById,
            settlementDate: settleDateObj,
            status: targetStatus,
            totalExpenseAmount: totalExpenseFixed,
            companyAdvanceUtilized: initialReimbSummary.companyAdvanceUtilized.toFixed(2),
            employeePersonalContribution: initialReimbSummary.employeePersonalContribution.toFixed(2),
            unusedCompanyAdvance: initialReimbSummary.unusedCompanyAdvance.toFixed(2),
            reimbursementPaidAmount: "0.00",
            employeeReimbursementPayable: initialReimbSummary.employeePersonalContribution.toFixed(2),
            reimbursementStatus: initialReimbSummary.reimbursementStatus,
            notes: notes?.trim() || null,
            submittedById: submitImmediately ? session.userId : null,
            submittedAt: submitImmediately ? now : null,
            createdById: session.userId,
            updatedById: session.userId,
          },
          caps
        ),
        select: { id: true },
      });

      const lineIdByRow = new Map<number, string>();
      for (const ni of normalizedItems) {
        const createdLine = await (tx.iouSettlementExpenseItem as any).create({
          data: sanitizeIouItemWriteData(
            {
              settlementId: created.id,
              jobId: iou.jobId,
              rowNumber: ni.rowNumber,
              expenseDate: ni.expenseDateObj,
              isUnbudgeted: ni.isUnbudgeted,
              jobCostCategoryId: ni.jobCostCategoryId,
              jobCostCategoryName: ni.jobCostCategoryName,
              jobCostItemId: ni.jobCostItemId,
              componentName: ni.componentName,
              expenseClassification: ni.expenseClassification,
              description: ni.description,
              vendorName: ni.vendorName,
              receiptNumber: ni.receiptNumber,
              quantity: ni.quantity,
              unit: ni.unit,
              unitPrice: ni.unitPrice,
              amount: ni.amountStr,
              paymentSource: ni.paymentSource,
              companyAdvanceAmount: ni.companyAdvanceAmountStr,
              personalMoneyAmount: ni.personalMoneyAmountStr,
              notes: ni.notes,
              status: "ACTIVE",
            },
            caps
          ),
          select: { id: true },
        });
        lineIdByRow.set(ni.rowNumber, createdLine.id);
      }

      for (const vsf of validatedSettlementFiles) {
        const up = await uploadIouSettlementAttachment({
          buffer: vsf.buffer,
          originalName: vsf.sanitizedName,
          jobCode: iou.job.jobCode,
          iouNumber: iou.iouNumber,
          settlementNumber,
          segment: "settlement",
          contentType: vsf.mimeType,
        });
        if (!up.success) {
          throw new Error(up.error || `Upload failed for "${vsf.sanitizedName}".`);
        }
        uploadedPaths.push(up.storagePath);
        const rec = await (tx.iouSettlementAttachment as any).create({
          data: {
            settlementId: created.id,
            expenseItemId: null,
            iouId: iou.id,
            jobId: iou.jobId,
            scope: "SETTLEMENT_DOCUMENT",
            fileName: up.fileName,
            originalFileName: up.originalFileName,
            storedFileName: up.storedFileName,
            bucketName: up.bucketName,
            storagePath: up.storagePath,
            fileSize: up.fileSize,
            fileType: up.mimeType,
            mimeType: up.mimeType,
            fileUrl: "",
            fileHash: vsf.fileHash,
            uploadedById: session.userId,
          },
        });
        await (tx.iouSettlementAttachment as any).update({
          where: { id: rec.id },
          data: { fileUrl: `/api/iou-settlements/attachments/${rec.id}` },
        });
      }

      for (const [rowNum, fileMetas] of validatedLineFiles.entries()) {
        const expenseItemId = lineIdByRow.get(rowNum);
        if (!expenseItemId) continue;
        for (const vlf of fileMetas) {
          const up = await uploadIouSettlementAttachment({
            buffer: vlf.buffer,
            originalName: vlf.sanitizedName,
            jobCode: iou.job.jobCode,
            iouNumber: iou.iouNumber,
            settlementNumber,
            segment: `line-${rowNum}`,
            contentType: vlf.mimeType,
          });
          if (!up.success) {
            throw new Error(up.error || `Upload failed for "${vlf.sanitizedName}".`);
          }
          uploadedPaths.push(up.storagePath);
          const rec = await (tx.iouSettlementAttachment as any).create({
            data: {
              settlementId: created.id,
              expenseItemId,
              iouId: iou.id,
              jobId: iou.jobId,
              scope: "LINE_RECEIPT",
              fileName: up.fileName,
              originalFileName: up.originalFileName,
              storedFileName: up.storedFileName,
              bucketName: up.bucketName,
              storagePath: up.storagePath,
              fileSize: up.fileSize,
              fileType: up.mimeType,
              mimeType: up.mimeType,
              fileUrl: "",
              fileHash: vlf.fileHash,
              uploadedById: session.userId,
            },
          });
          await (tx.iouSettlementAttachment as any).update({
            where: { id: rec.id },
            data: { fileUrl: `/api/iou-settlements/attachments/${rec.id}` },
          });
        }
      }

      await (tx.iouSettlementAuditLog as any).create({
        data: {
          settlementId: created.id,
          iouId: iou.id,
          userId: session.userId,
          action: submitImmediately ? "CREATE_AND_SUBMIT" : "CREATE",
          newData: {
            settlementNumber,
            status: targetStatus,
            totalExpenseAmount: totalExpenseFixed,
            lineCount: normalizedItems.length,
            attachmentsCount: uploadedPaths.length,
          },
        },
      });

      await recalculateIouFinancesTx(iou.id, tx);

      if (submitImmediately) {
        await syncSettlementAdditionalApprovalsTx(tx, {
          settlementId: created.id,
          actorUserId: session.userId,
        });
        await startApprovalWorkflowTx(tx, {
          moduleKey: "iouSettlements",
          operationKey: "IOU_SETTLEMENT_APPROVAL",
          recordId: created.id,
          recordReference: settlementNumber,
          recordTitle: `${iou.iouNumber} Settlement`,
          jobId: iou.jobId,
          submittedById: session.userId,
        });

        if (initialReimbSummary.employeePersonalContribution > 0) {
          const financeUserIds = await getFinanceReimbursementUserIdsTx(tx);
          await dispatchEmployeeReimbursementNotificationsTx(tx, {
            userIds: financeUserIds,
            type: "EMPLOYEE_REIMBURSEMENT_CREATED",
            title: `Employee Reimbursement Payable — ${settlementNumber}`,
            message: `${iou.requestedBy?.name || "Employee"} spent LKR ${initialReimbSummary.employeePersonalContribution.toFixed(
              2
            )} of personal funds on ${settlementNumber} (${iou.job.jobCode}).`,
            linkUrl: `/admin/iou-settlements/${created.id}`,
            dedupKeyPrefix: `ermb:created:${created.id}`,
            metadata: {
              settlementId: created.id,
              settlementNumber,
              iouId: iou.id,
              jobId: iou.jobId,
              employeeId: iou.requestedById,
              amountPayable: initialReimbSummary.employeePersonalContribution,
            },
          });
        }
      }

      return created.id;
    });

    const fullCreated = await (db.iouSettlement as any).findUnique({
      where: { id: createdSettlementId },
      select: buildIouSettlementSelect(caps, {
        iou: {
          select: {
            id: true,
            iouNumber: true,
            amountRequested: true,
            amountApproved: true,
            amountIssued: true,
            remainingBalance: true,
          },
        },
        job: { select: { id: true, jobCode: true, name: true, clientName: true } },
        employee: { select: { id: true, name: true, email: true } },
        items: {
          orderBy: { rowNumber: "asc" },
          select: buildIouSettlementItemSelect(caps, {
            attachments: { where: { deletedAt: null } },
          }),
        },
        attachments: { where: { deletedAt: null } },
        ...(caps.hasEmployeeReimbursementPayments
          ? {
              employeeReimbursementPayments: {
                orderBy: { paymentDate: "desc" },
                include: {
                  employee: { select: { id: true, name: true, email: true } },
                  createdBy: { select: { id: true, name: true } },
                  reversedBy: { select: { id: true, name: true } },
                },
              },
            }
          : {}),
      }),
    });

    await logAuditEvent({
      userId: session.userId,
      action: submitImmediately ? "SUBMIT_IOU_SETTLEMENT" : "CREATE_IOU_SETTLEMENT",
      resource: "iouSettlements",
      resourceId: createdSettlementId,
      details: {
        settlementNumber: fullCreated?.settlementNumber,
        iouNumber: iou.iouNumber,
        jobCode: iou.job.jobCode,
        totalExpenseAmount: totalExpenseFixed,
        status: targetStatus,
      },
      req,
    });

    return NextResponse.json(
      {
        success: true,
        message: submitImmediately
          ? `Settlement ${fullCreated?.settlementNumber} submitted for approval.`
          : `Settlement ${fullCreated?.settlementNumber} saved as draft.`,
        data: serializeIouSettlement(fullCreated),
      },
      { status: 201 }
    );
  } catch (err: any) {
    if (uploadedPaths.length > 0) {
      await cleanupOrphanedStorageFiles(uploadedPaths, IOU_SETTLEMENTS_BUCKET);
    }
    console.error("POST /api/iou-settlements error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to create IOU settlement." },
      { status: 500 }
    );
  }
}
