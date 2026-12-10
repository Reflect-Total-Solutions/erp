import { Prisma } from "@prisma/client";
import { Decimal, roundFinancial, toDecimal } from "@/lib/financial";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
} from "@/lib/db-schema-compat";
import { toDateKey } from "@/lib/supplier-payment-date";
import {
  getAuthorizedUserIdsForScope,
  getModuleVisibilityScope,
  VisibilityScope,
} from "@/lib/data-visibility";
import { startApprovalWorkflowTx } from "@/lib/approval-engine";

/**
 * Generates sequential ACA-YYYY-XXXX request numbers safely inside a transaction.
 */
export async function generateNextAdditionalApprovalNumberTx(
  tx: Prisma.TransactionClient | any,
  year: number = new Date().getFullYear()
): Promise<string> {
  const prefix = `ACA-${year}-`;
  const latest = await tx.additionalCostApproval.findFirst({
    where: { requestNumber: { startsWith: prefix } },
    orderBy: { requestNumber: "desc" },
    select: { requestNumber: true },
  });

  let nextNum = 1;
  if (latest?.requestNumber) {
    const suffix = latest.requestNumber.slice(prefix.length);
    const parsed = parseInt(suffix, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      nextNum = parsed + 1;
    }
  }
  return `${prefix}${String(nextNum).padStart(4, "0")}`;
}

/**
 * Synchronizes Additional Cost Approval overrun records whenever an IouSettlement
 * is submitted or resubmitted inside a DB transaction.
 *
 * Rules:
 * - Compares each active settlement expense line against the IOU's approved component allocation
 *   (or prior submitted/approved spending on the same IOU + component).
 * - Unbudgeted or unallocated items have approvedIouAmount = 0, so their full expense triggers an overrun request.
 * - `additionalAmountRequested = max(actualExpenseAmount - remainingApprovedAllocation, 0)`.
 * - Does NOT mutate IouSettlementExpenseItem.amount. Preserves real incurred figures cleanly.
 * - Any line whose overrun drops to 0 cleans up any stale PENDING additional approval request.
 */
export async function syncSettlementAdditionalApprovalsTx(
  tx: Prisma.TransactionClient | any,
  {
    settlementId,
    actorUserId,
  }: {
    settlementId: string;
    actorUserId: string;
  }
): Promise<{
  createdCount: number;
  updatedCount: number;
  clearedCount: number;
}> {
  const caps = await getDbSchemaCapabilities(tx);
  const settlement = await tx.iouSettlement.findUnique({
    where: { id: settlementId },
    select: buildIouSettlementSelect(caps, {
      iou: {
        select: buildIouSelect(caps, {
          requestedComponents: true,
        }),
      },
      items: {
        where: { status: "ACTIVE" },
        orderBy: [{ rowNumber: "asc" }, { createdAt: "asc" }],
        select: buildIouSettlementItemSelect(caps),
      },
    }),
  });

  if (!settlement || settlement.deletedAt) {
    return { createdCount: 0, updatedCount: 0, clearedCount: 0 };
  }

  // Only submitted / approved settlements hold overrun approval records
  if (!["SUBMITTED", "APPROVED"].includes(settlement.status)) {
    return { createdCount: 0, updatedCount: 0, clearedCount: 0 };
  }

  const iou = settlement.iou;
  const requestedComponents: any[] = iou?.requestedComponents || [];

  // Map component approved allocation by jobCostItemId
  const componentByItemId = new Map<string, any>();
  const approvedAllocationByItemId = new Map<string, Decimal>();
  for (const rc of requestedComponents) {
    componentByItemId.set(rc.jobCostItemId, rc);
    // Use approvedAmount if explicitly stored (> 0), else if requestedComponents exist and approvedAmount == 0:
    // if single-lump legacy IOU with no component breakdown, approvedAmount might be 0 -> compare cleanly.
    const alloc = roundFinancial(
      Number(rc.approvedAmount || 0) > 0
        ? rc.approvedAmount
        : Number(iou.amountApproved || 0) > 0 && requestedComponents.length === 1
        ? iou.amountApproved
        : rc.approvedAmount || 0,
      2
    );
    approvedAllocationByItemId.set(rc.jobCostItemId, alloc);
  }

  // Sum already-submitted or approved expenses from OTHER settlements on the same IOU per jobCostItemId
  const otherSettlementItems = await tx.iouSettlementExpenseItem.findMany({
    where: {
      status: "ACTIVE",
      settlementId: { not: settlement.id },
      settlement: {
        iouId: iou.id,
        deletedAt: null,
        status: { in: ["SUBMITTED", "APPROVED"] },
      },
    },
    select: {
      jobCostItemId: true,
      amount: true,
    },
  });

  const priorConsumedByItemId = new Map<string, Decimal>();
  for (const other of otherSettlementItems) {
    if (!other.jobCostItemId) continue;
    const prev = priorConsumedByItemId.get(other.jobCostItemId) || new Decimal(0);
    priorConsumedByItemId.set(
      other.jobCostItemId,
      prev.plus(toDecimal(other.amount))
    );
  }

  const runningRemainingByItemId = new Map<string, Decimal>();
  for (const [itemId, alloc] of approvedAllocationByItemId.entries()) {
    const priorUsed = priorConsumedByItemId.get(itemId) || new Decimal(0);
    const remaining = Decimal.max(0, alloc.minus(priorUsed));
    runningRemainingByItemId.set(itemId, roundFinancial(remaining, 2));
  }

  let createdCount = 0;
  let updatedCount = 0;
  let clearedCount = 0;

  for (const line of settlement.items) {
    const actualDec = roundFinancial(line.amount, 2);
    const itemId = line.jobCostItemId || null;
    const matchedRc = itemId ? componentByItemId.get(itemId) || null : null;

    let approvedCapForLine = new Decimal(0);
    if (!line.isUnbudgeted && itemId) {
      const rem = runningRemainingByItemId.get(itemId) || new Decimal(0);
      const consumedHere = Decimal.min(rem, actualDec);
      approvedCapForLine = roundFinancial(rem, 2);
      runningRemainingByItemId.set(
        itemId,
        roundFinancial(Decimal.max(0, rem.minus(consumedHere)), 2)
      );
    }

    const overrunDec = roundFinancial(
      Decimal.max(0, actualDec.minus(approvedCapForLine)),
      2
    );

    const existing = await tx.additionalCostApproval.findUnique({
      where: { settlementExpenseItemId: line.id },
    });

    if (overrunDec.lte(0)) {
      if (existing && existing.status === "PENDING") {
        await tx.approvalWorkflow.updateMany({
          where: {
            moduleKey: "additionalApprovals",
            operationKey: "ADDITIONAL_COST_APPROVAL",
            recordId: existing.id,
            status: "IN_PROGRESS",
          },
          data: { status: "CANCELLED" },
        });
        await tx.additionalCostApproval.delete({ where: { id: existing.id } });
        clearedCount += 1;
      }
      continue;
    }

    const approvedIouStr = approvedCapForLine.toFixed(2);
    const actualExpenseStr = actualDec.toFixed(2);
    const additionalReqStr = overrunDec.toFixed(2);

    if (!existing) {
      const requestNumber = await generateNextAdditionalApprovalNumberTx(tx);
      const createdReq = await tx.additionalCostApproval.create({
        data: {
          requestNumber,
          iouId: iou.id,
          settlementId: settlement.id,
          settlementExpenseItemId: line.id,
          iouRequestedComponentId: matchedRc?.id || null,
          jobId: settlement.jobId,
          jobCostCategoryId: line.jobCostCategoryId || matchedRc?.jobCostCategoryId || null,
          jobCostItemId: itemId,
          employeeId: settlement.employeeId,
          componentName: line.componentName,
          isUnbudgeted: Boolean(line.isUnbudgeted),
          approvedIouAmount: approvedIouStr,
          actualExpenseAmount: actualExpenseStr,
          additionalAmountRequested: additionalReqStr,
          approvedAdditionalAmount: "0.00",
          rejectedAdditionalAmount: "0.00",
          status: "PENDING",
        },
      });
      await tx.additionalCostApprovalHistory.create({
        data: {
          additionalCostApprovalId: createdReq.id,
          userId: actorUserId,
          action: "CREATED",
          previousStatus: "NONE",
          newStatus: "PENDING",
          notes: `Automatically generated for overrun of LKR ${additionalReqStr} on "${line.componentName}" (Approved IOU: LKR ${approvedIouStr}, Actual Expense: LKR ${actualExpenseStr}).`,
        },
      });
      await startApprovalWorkflowTx(tx, {
        moduleKey: "additionalApprovals",
        operationKey: "ADDITIONAL_COST_APPROVAL",
        recordId: createdReq.id,
        recordReference: createdReq.requestNumber,
        recordTitle: `${line.componentName} (+LKR ${additionalReqStr})`,
        jobId: settlement.jobId,
        submittedById: actorUserId,
      });
      createdCount += 1;
    } else if (existing.status === "PENDING") {
      const changed =
        !roundFinancial(existing.additionalAmountRequested, 2).eq(overrunDec) ||
        !roundFinancial(existing.actualExpenseAmount, 2).eq(actualDec) ||
        !roundFinancial(existing.approvedIouAmount, 2).eq(approvedCapForLine);

      if (changed) {
        await tx.additionalCostApproval.update({
          where: { id: existing.id },
          data: {
            iouRequestedComponentId: matchedRc?.id || existing.iouRequestedComponentId,
            componentName: line.componentName,
            isUnbudgeted: Boolean(line.isUnbudgeted),
            approvedIouAmount: approvedIouStr,
            actualExpenseAmount: actualExpenseStr,
            additionalAmountRequested: additionalReqStr,
          },
        });
        await tx.additionalCostApprovalHistory.create({
          data: {
            additionalCostApprovalId: existing.id,
            userId: actorUserId,
            action: "RECALCULATED",
            previousStatus: existing.status,
            newStatus: "PENDING",
            notes: `Updated overrun to LKR ${additionalReqStr} (Approved IOU: LKR ${approvedIouStr}, Actual Expense: LKR ${actualExpenseStr}).`,
          },
        });
        updatedCount += 1;
      }
    }
  }

  return { createdCount, updatedCount, clearedCount };
}

export function serializeAdditionalCostApproval(rec: any) {
  return {
    id: rec.id,
    requestNumber: rec.requestNumber,
    iouId: rec.iouId,
    iouNumber: rec.iou?.iouNumber || undefined,
    settlementId: rec.settlementId,
    settlementNumber: rec.settlement?.settlementNumber || undefined,
    settlementStatus: rec.settlement?.status || undefined,
    settlementExpenseItemId: rec.settlementExpenseItemId,
    expenseDescription: rec.settlementExpenseItem?.description || undefined,
    expenseDate: toDateKey(rec.settlementExpenseItem?.expenseDate) || undefined,
    vendorName: rec.settlementExpenseItem?.vendorName || null,
    receiptNumber: rec.settlementExpenseItem?.receiptNumber || null,
    iouRequestedComponentId: rec.iouRequestedComponentId || null,
    jobId: rec.jobId,
    jobCode: rec.job?.jobCode || undefined,
    jobName: rec.job?.name || undefined,
    clientName: rec.job?.clientName || null,
    jobCostCategoryId: rec.jobCostCategoryId || null,
    jobCostItemId: rec.jobCostItemId || null,
    employeeId: rec.employeeId,
    employeeName: rec.employee?.name || undefined,
    componentName: rec.componentName,
    isUnbudgeted: Boolean(rec.isUnbudgeted),
    approvedIouAmount: Number(rec.approvedIouAmount || 0),
    actualExpenseAmount: Number(rec.actualExpenseAmount || 0),
    additionalAmountRequested: Number(rec.additionalAmountRequested || 0),
    approvedAdditionalAmount: Number(rec.approvedAdditionalAmount || 0),
    rejectedAdditionalAmount: Number(rec.rejectedAdditionalAmount || 0),
    status: rec.status,
    decisionNotes: rec.decisionNotes || null,
    rejectionReason: rec.rejectionReason || null,
    decidedById: rec.decidedById || null,
    decidedByName: rec.decidedBy?.name || null,
    decidedAt: rec.decidedAt ? new Date(rec.decidedAt).toISOString() : null,
    attachments: (rec.settlementExpenseItem?.attachments || [])
      .filter((a: any) => !a.deletedAt)
      .map((a: any) => ({
        id: a.id,
        settlementId: a.settlementId,
        expenseItemId: a.expenseItemId || null,
        scope: a.scope,
        fileName: a.fileName,
        originalFileName: a.originalFileName || a.fileName,
        bucketName: a.bucketName,
        storagePath: a.storagePath,
        fileSize: a.fileSize,
        mimeType: a.mimeType,
        fileUrl: `/api/iou-settlements/attachments/${a.id}`,
        createdAt: a.createdAt ? new Date(a.createdAt).toISOString() : "",
      })),
    history: (rec.history || []).map((h: any) => ({
      id: h.id,
      additionalCostApprovalId: h.additionalCostApprovalId,
      userId: h.userId || null,
      userName: h.user?.name || "System",
      action: h.action,
      previousStatus: h.previousStatus,
      newStatus: h.newStatus,
      approvedAmount: h.approvedAmount != null ? Number(h.approvedAmount) : null,
      rejectedAmount: h.rejectedAmount != null ? Number(h.rejectedAmount) : null,
      reason: h.reason || null,
      notes: h.notes || null,
      createdAt: h.createdAt ? new Date(h.createdAt).toISOString() : "",
    })),
    createdAt: rec.createdAt ? new Date(rec.createdAt).toISOString() : "",
    updatedAt: rec.updatedAt ? new Date(rec.updatedAt).toISOString() : "",
  };
}

export interface SessionLike {
  userId: string;
  roles: string[];
}

export async function buildAdditionalApprovalVisibilityWhere(
  session: SessionLike
): Promise<{
  where: Record<string, any>;
  scope: VisibilityScope;
  authorizedIds: string[] | null;
}> {
  if (!session?.userId) {
    return { where: { id: "__UNAUTHORIZED__" }, scope: "own", authorizedIds: [] };
  }

  const scope = await getModuleVisibilityScope(session, "additionalApprovals");
  if (scope === "all") {
    return { where: {}, scope, authorizedIds: null };
  }

  if (scope === "own") {
    return {
      where: {
        OR: [{ employeeId: session.userId }, { decidedById: session.userId }],
      },
      scope,
      authorizedIds: [session.userId],
    };
  }

  const authorizedIds = await getAuthorizedUserIdsForScope(session.userId, "team");
  const ids = authorizedIds && authorizedIds.length > 0 ? authorizedIds : [session.userId];
  return {
    where: {
      OR: [{ employeeId: { in: ids } }, { decidedById: { in: ids } }],
    },
    scope,
    authorizedIds: ids,
  };
}

export async function canUserAccessAdditionalApprovalRecord(
  session: SessionLike,
  rec: { employeeId?: string | null; decidedById?: string | null }
): Promise<boolean> {
  if (!session?.userId) return false;
  const scope = await getModuleVisibilityScope(session, "additionalApprovals");
  if (scope === "all") return true;

  const ownerIds = [rec.employeeId, rec.decidedById].filter(Boolean) as string[];
  if (scope === "own") return ownerIds.includes(session.userId);

  const authorizedIds = await getAuthorizedUserIdsForScope(session.userId, "team");
  const ids = new Set(authorizedIds && authorizedIds.length > 0 ? authorizedIds : [session.userId]);
  return ownerIds.some((id) => ids.has(id));
}
