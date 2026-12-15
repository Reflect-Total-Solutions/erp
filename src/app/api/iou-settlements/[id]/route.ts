import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { Decimal, roundFinancial } from "@/lib/financial";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import {
  IOU_SETTLEMENTS_BUCKET,
  cleanupOrphanedStorageFiles,
} from "@/lib/supabase";
import { iouSettlementUpdateSchema } from "@/lib/validations/iou";
import {
  computeSettlementLineAmount,
  normalizeExpensePaymentSourceAllocation,
} from "@/lib/iou-calculations";
import {
  canUserAccessSettlementRecord,
  checkIouExpenseDuplicateRisks,
  getJobCostItemsWithSettlementStatus,
  recalculateIouFinancesTx,
  resolveSettlementLineApprovedBaselinesTx,
  serializeIouSettlement,
} from "@/lib/iou-helpers";
import { syncSettlementAdditionalApprovalsTx } from "@/lib/additional-approval-helpers";
import { WORKFLOW_DETAIL_INCLUDE, serializeApprovalWorkflow, startApprovalWorkflowTx } from "@/lib/approval-engine";
import {
  buildFullIouSettlementDetailSelect,
  resetSettlementItemsApprovalForCycleTx,
} from "@/lib/iou-settlement-item-approvals";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
  sanitizeIouItemWriteData,
  sanitizeSettlementWriteData,
} from "@/lib/db-schema-compat";

// GET /api/iou-settlements/[id]
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const { id } = await params;

  try {
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);
    const settlement = await (db.iouSettlement as any).findFirst({
      where: { id, deletedAt: null },
      select: buildFullIouSettlementDetailSelect(caps),
    });

    if (!settlement) {
      return NextResponse.json({ success: false, error: "Settlement not found." }, { status: 404 });
    }

    const accessCheck = await canUserAccessSettlementRecord(session, settlement, "view");
    if (!accessCheck.allowed) {
      return NextResponse.json(
        { success: false, error: accessCheck.reason || "Forbidden." },
        { status: 403 }
      );
    }

    const jobComponents = await getJobCostItemsWithSettlementStatus(
      settlement.jobId,
      settlement.id,
      db
    );

    const dynWf = await db.approvalWorkflow.findFirst({
      where: {
        moduleKey: "iouSettlements",
        operationKey: "IOU_SETTLEMENT_APPROVAL",
        recordId: settlement.id,
      },
      orderBy: { cycleNumber: "desc" },
      include: WORKFLOW_DETAIL_INCLUDE,
    });

    return NextResponse.json({
      success: true,
      data: {
        ...serializeIouSettlement(settlement),
        dynamicApprovalWorkflow: dynWf ? serializeApprovalWorkflow(dynWf) : null,
      },
      jobComponents: jobComponents
        ? { job: jobComponents.job, categories: jobComponents.categories }
        : null,
    });
  } catch (err: any) {
    console.error(`GET /api/iou-settlements/${id} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to fetch settlement." },
      { status: 500 }
    );
  }
}

// PATCH /api/iou-settlements/[id]
// Edits DRAFT/REJECTED settlements directly, OR edits an APPROVED settlement with mandatory
// `reapprovalReason`, moving it back to SUBMITTED and recalculating Job P&L & IOU balances.
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = iouSettlementUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Validation failed.", issues: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }

  const { settlementDate, notes, reapprovalReason, confirmNotDuplicate, submitImmediately, items } =
    parsed.data;

  const dk = toDateKey(settlementDate);
  const settlementDateObj = parseDateKeyToUtcMidnight(dk);
  if (!settlementDateObj) {
    return NextResponse.json(
      { success: false, error: "Valid settlement date (YYYY-MM-DD) is required." },
      { status: 422 }
    );
  }

  try {
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);
    const existing = await (db.iouSettlement as any).findFirst({
      where: { id, deletedAt: null },
      select: buildIouSettlementSelect(caps, {
        iou: { select: { id: true, iouNumber: true, requestedById: true } },
        job: {
          select: {
            id: true,
            jobCode: true,
            costItems: {
              select: { id: true, categoryId: true, description: true, category: { select: { name: true } } },
            },
          },
        },
        items: {
          orderBy: { rowNumber: "asc" },
          select: buildIouSettlementItemSelect(caps),
        },
      }),
    });

    if (!existing) {
      return NextResponse.json({ success: false, error: "Settlement not found." }, { status: 404 });
    }

    const accessCheck = await canUserAccessSettlementRecord(session, existing, "edit");
    if (!accessCheck.allowed) {
      return NextResponse.json(
        { success: false, error: accessCheck.reason || "Forbidden." },
        { status: 403 }
      );
    }

    const prevStatus = String(existing.status).toUpperCase();
    if (prevStatus === "CANCELLED") {
      return NextResponse.json(
        { success: false, error: "Cancelled settlements cannot be edited." },
        { status: 422 }
      );
    }

    const wasApproved = prevStatus === "APPROVED" || prevStatus === "PARTIALLY_APPROVED";
    const trimmedReapprovalReason = (reapprovalReason || "").trim();
    if (wasApproved && trimmedReapprovalReason.length < 3) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Editing an Approved or Partially Approved settlement requires a mandatory reason (min 3 characters) and triggers re-approval.",
        },
        { status: 422 }
      );
    }

    const jobCostItemMap = new Map<string, any>();
    for (const ci of existing.job?.costItems || []) {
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
              error: `Line #${rowNumber}: Selected Job cost component does not belong to Job ${existing.job?.jobCode}.`,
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
        id: rawItem.id,
        rowNumber,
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
        amountDec: amtDec,
        paymentSource: alloc.paymentSource,
        companyAdvanceAmountStr: alloc.companyAdvanceAmount.toFixed(2),
        personalMoneyAmountStr: alloc.personalMoneyAmount.toFixed(2),
        notes: rawItem.notes?.trim() || null,
      });
    }

    totalExpenseDec = roundFinancial(totalExpenseDec, 2);

    const resolvedBaselines = await resolveSettlementLineApprovedBaselinesTx(db, {
      iouId: existing.iouId,
      excludeSettlementId: id,
      items: normalizedItems.map((ni) => ({
        jobCostItemId: ni.jobCostItemId,
        isUnbudgeted: ni.isUnbudgeted,
        amount: ni.amountDec.toNumber(),
        paymentSource: ni.paymentSource,
        companyAdvanceAmount: Number(ni.companyAdvanceAmountStr),
        personalMoneyAmount: Number(ni.personalMoneyAmountStr),
      })),
    });
    for (let idx = 0; idx < normalizedItems.length; idx++) {
      const b = resolvedBaselines.lines[idx];
      if (!b) continue;
      normalizedItems[idx].paymentSource = b.paymentSource;
      normalizedItems[idx].companyAdvanceAmountStr = roundFinancial(b.companyAdvanceAmount, 2).toFixed(2);
      normalizedItems[idx].personalMoneyAmountStr = roundFinancial(b.personalMoneyAmount, 2).toFixed(2);
      if (b.personalMoneyAmount > 0) {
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
    }

    const dupCheck = await checkIouExpenseDuplicateRisks({
      jobId: existing.jobId,
      items: normalizedItems.map((ni) => ({
        rowNumber: ni.rowNumber,
        receiptNumber: ni.receiptNumber,
        vendorName: ni.vendorName,
        description: ni.description,
        expenseDate: ni.expenseDateKey,
        amount: ni.amountDec.toNumber(),
      })),
      excludeSettlementId: id,
      confirmNotDuplicate,
      client: db,
    });

    if (dupCheck.blockedError) {
      return NextResponse.json(
        { success: false, doubleCountBlocked: true, error: dupCheck.blockedError },
        { status: 409 }
      );
    }
    if (dupCheck.requiresConfirmation) {
      return NextResponse.json(
        { success: false, requiresConfirmation: true, error: dupCheck.warningMessage },
        { status: 409 }
      );
    }

    const nextStatus = wasApproved
      ? "SUBMITTED"
      : submitImmediately
      ? "SUBMITTED"
      : prevStatus === "REJECTED"
      ? "DRAFT"
      : prevStatus;

    if (nextStatus === "SUBMITTED" && !wasApproved) {
      const canSubmit = await checkSessionPermission(session, "iouSettlements", "submit");
      if (!canSubmit) {
        return NextResponse.json(
          { success: false, error: "Forbidden: You do not have permission to submit settlements." },
          { status: 403 }
        );
      }
    }

    const prevSnapshot = {
      status: existing.status,
      settlementDate: toDateKey(existing.settlementDate),
      totalExpenseAmount: Number(existing.totalExpenseAmount),
      notes: existing.notes,
      items: (existing.items || []).map((i: any) => ({
        id: i.id,
        componentName: i.componentName,
        isUnbudgeted: i.isUnbudgeted,
        description: i.description,
        amount: Number(i.amount),
      })),
    };

    const updated = await db.$transaction(async (tx) => {
      if (wasApproved) {
        if (caps.hasEmployeeReimbursementPayments) {
          const activePayCount = await (tx.employeeReimbursementPayment as any).count({
            where: { settlementId: id, status: "ACTIVE" },
          });
          if (activePayCount > 0) {
            throw Object.assign(
              new Error(
                "Cannot modify an approved settlement that already has active employee reimbursement payments. Reverse those payment(s) first."
              ),
              { status: 422 }
            );
          }
        }
        // Clear pending unpaid auto-reimbursements while settlement undergoes re-approval
        if (caps.hasEmployeeReimbursements) {
          await (tx.employeeReimbursement as any).deleteMany({
            where: { settlementId: id, paidAmount: { lte: 0 } },
          });
        }
      }

      // Preserve existing attachments on retained line IDs; only delete removed items
      const incomingIds = new Set(
        normalizedItems.map((ni) => ni.id).filter((v): v is string => Boolean(v))
      );
      const removedItemIds = (existing.items || [])
        .map((it: any) => it.id)
        .filter((itemId: string) => !incomingIds.has(itemId));

      if (removedItemIds.length > 0) {
        // Delete attachments tied to removed lines from DB (storage cleanup handled post-tx if any)
        await (tx.iouSettlementAttachment as any).updateMany({
          where: { expenseItemId: { in: removedItemIds } },
          data: { deletedAt: new Date() },
        });
        await (tx.iouSettlementExpenseItem as any).deleteMany({
          where: { id: { in: removedItemIds } },
        });
      }

      for (const ni of normalizedItems) {
        if (ni.id && (existing.items || []).some((e: any) => e.id === ni.id)) {
          await (tx.iouSettlementExpenseItem as any).update({
            where: { id: ni.id },
            data: sanitizeIouItemWriteData(
              {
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
                amount: ni.amountDec.toFixed(2),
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
        } else {
          await (tx.iouSettlementExpenseItem as any).create({
            data: sanitizeIouItemWriteData(
              {
                settlementId: id,
                jobId: existing.jobId,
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
                amount: ni.amountDec.toFixed(2),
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
        }
      }

      const now = new Date();
      await (tx.iouSettlement as any).update({
        where: { id },
        data: sanitizeSettlementWriteData(
          {
            settlementDate: settlementDateObj,
            totalExpenseAmount: totalExpenseDec.toFixed(2),
            notes: notes ?? null,
            status: nextStatus,
            requiresReapproval: wasApproved ? true : existing.requiresReapproval,
            reapprovalReason: wasApproved ? trimmedReapprovalReason : existing.reapprovalReason,
            ...(wasApproved
              ? {
                  approvedById: null,
                  approvedAt: null,
                  submittedById: session.userId,
                  submittedAt: now,
                }
              : nextStatus === "SUBMITTED"
              ? { submittedById: session.userId, submittedAt: now }
              : {}),
            updatedById: session.userId,
          },
          caps
        ),
        select: { id: true },
      });

      if (wasApproved || (nextStatus === "SUBMITTED" && prevStatus !== "SUBMITTED")) {
        await resetSettlementItemsApprovalForCycleTx(tx, {
          settlementId: id,
          actorUserId: session.userId,
          reason: wasApproved
            ? trimmedReapprovalReason || "Settlement edited after approval; requires re-approval."
            : "Settlement submitted for review.",
        });
      }

      const activePostItems = await (tx.iouSettlementExpenseItem as any).findMany({
        where: { settlementId: id, status: "ACTIVE" },
        select: {
          amount: true,
          ...(caps.hasItemLevelApprovals ? { approvalStatus: true } : {}),
        },
      });
      let postAppDec = new Decimal(0);
      let postRejDec = new Decimal(0);
      let postPenDec = new Decimal(0);
      for (const apiItem of activePostItems) {
        const aDec = roundFinancial(apiItem.amount || 0, 2);
        const stApp = String(apiItem.approvalStatus || "PENDING").toUpperCase();
        if (stApp === "APPROVED") postAppDec = postAppDec.plus(aDec);
        else if (stApp === "REJECTED") postRejDec = postRejDec.plus(aDec);
        else postPenDec = postPenDec.plus(aDec);
      }
      await (tx.iouSettlement as any).update({
        where: { id },
        data: sanitizeSettlementWriteData(
          {
            approvedExpenseAmount: roundFinancial(postAppDec, 2).toFixed(2),
            rejectedExpenseAmount: roundFinancial(postRejDec, 2).toFixed(2),
            pendingExpenseAmount: roundFinancial(postPenDec, 2).toFixed(2),
          },
          caps
        ),
        select: { id: true },
      });

      await (tx.iouSettlementAuditLog as any).create({
        data: {
          settlementId: id,
          iouId: existing.iouId,
          userId: session.userId,
          action: wasApproved ? "REAPPROVAL_TRIGGERED" : "EDIT",
          reason: wasApproved ? trimmedReapprovalReason : null,
          previousData: prevSnapshot,
          newData: {
            status: nextStatus,
            settlementDate: dk,
            totalExpenseAmount: totalExpenseDec.toNumber(),
            itemCount: normalizedItems.length,
          },
        },
      });

      // Immediately recalculate IOU & Job P&L (if it was APPROVED, it is now excluded until re-approved!)
      await recalculateIouFinancesTx(existing.iouId, tx);

      if (wasApproved || (nextStatus === "SUBMITTED" && prevStatus !== "SUBMITTED")) {
        await syncSettlementAdditionalApprovalsTx(tx, {
          settlementId: id,
          actorUserId: session.userId,
        });
        await startApprovalWorkflowTx(tx, {
          moduleKey: "iouSettlements",
          operationKey: "IOU_SETTLEMENT_APPROVAL",
          recordId: id,
          recordReference: existing.settlementNumber,
          recordTitle: `${existing.iou?.iouNumber || ""} Settlement`,
          jobId: existing.jobId,
          submittedById: session.userId,
          comment: wasApproved ? trimmedReapprovalReason : notes ?? null,
        });
      }

      return (tx.iouSettlement as any).findUnique({
        where: { id },
        select: buildFullIouSettlementDetailSelect(caps),
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action: wasApproved ? "EDIT_APPROVED_IOU_SETTLEMENT_REAPPROVAL" : "EDIT_IOU_SETTLEMENT",
      resource: "iouSettlements",
      resourceId: id,
      details: {
        settlementNumber: existing.settlementNumber,
        wasApproved,
        newStatus: updated.status,
        totalExpenseAmount: totalExpenseDec.toNumber(),
      },
      req,
    });

    return NextResponse.json({
      success: true,
      message: wasApproved
        ? `Settlement ${existing.settlementNumber} updated and moved to Submitted for re-approval. Job P&L updated.`
        : `Settlement ${existing.settlementNumber} updated.`,
      data: serializeIouSettlement(updated),
    });
  } catch (err: any) {
    console.error(`PATCH /api/iou-settlements/${id} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to update settlement." },
      { status: 500 }
    );
  }
}

// DELETE /api/iou-settlements/[id]
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const { id } = await params;

  try {
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);
    const existing = await (db.iouSettlement as any).findFirst({
      where: { id, deletedAt: null },
      select: buildIouSettlementSelect(caps, {
        iou: { select: { id: true, requestedById: true } },
        attachments: { where: { deletedAt: null }, select: { id: true, storagePath: true, bucketName: true } },
      }),
    });

    if (!existing) {
      return NextResponse.json({ success: false, error: "Settlement not found." }, { status: 404 });
    }

    const canDelete = await checkSessionPermission(session, "iouSettlements", "delete");
    if (!canDelete) {
      return NextResponse.json(
        { success: false, error: "Forbidden: You do not have permission to delete settlements." },
        { status: 403 }
      );
    }

    const vis = await canUserAccessSettlementRecord(session, existing, "delete");
    if (!vis.allowed) {
      return NextResponse.json({ success: false, error: vis.reason || "Forbidden." }, { status: 403 });
    }

    if (!["DRAFT", "REJECTED", "CANCELLED"].includes(String(existing.status).toUpperCase())) {
      return NextResponse.json(
        {
          success: false,
          error: `Only DRAFT, REJECTED, or CANCELLED settlements can be deleted (current status: ${existing.status}).`,
        },
        { status: 422 }
      );
    }

    await db.$transaction(async (tx) => {
      await (tx.iouSettlement as any).update({
        where: { id },
        data: { deletedAt: new Date(), updatedById: session.userId },
        select: { id: true },
      });
      await (tx.iouSettlementAttachment as any).updateMany({
        where: { settlementId: id },
        data: { deletedAt: new Date() },
      });
      await (tx.iouSettlementAuditLog as any).create({
        data: {
          settlementId: id,
          iouId: existing.iouId,
          userId: session.userId,
          action: "SOFT_DELETE",
          previousData: { status: existing.status },
          newData: { deletedAt: new Date().toISOString() },
        },
      });
      await recalculateIouFinancesTx(existing.iouId, tx);
    });

    const storagePaths = (existing.attachments || [])
      .map((a: any) => a.storagePath)
      .filter(Boolean);
    if (storagePaths.length > 0) {
      cleanupOrphanedStorageFiles(storagePaths, IOU_SETTLEMENTS_BUCKET).catch(() => {});
    }

    await logAuditEvent({
      userId: session.userId,
      action: "DELETE_IOU_SETTLEMENT",
      resource: "iouSettlements",
      resourceId: id,
      details: { settlementNumber: existing.settlementNumber },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `Settlement ${existing.settlementNumber} deleted.`,
    });
  } catch (err: any) {
    console.error(`DELETE /api/iou-settlements/${id} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to delete settlement." },
      { status: 500 }
    );
  }
}
