import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { Decimal, roundFinancial } from "@/lib/financial";
import { toDateKey } from "@/lib/supplier-payment-date";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { getPrisma } from "@/lib/prisma";
import { iouSettlementItemDecisionSchema } from "@/lib/validations/iou";
import { computeSettlementItemApprovalSummary } from "@/lib/iou-calculations";
import {
  checkIouExpenseDuplicateRisks,
  dispatchEmployeeReimbursementNotificationsTx,
  getFinanceReimbursementUserIdsTx,
  recalculateIouFinancesTx,
  serializeIouSettlement,
  syncAutoEmployeeReimbursementsOnSettlementApprovalTx,
} from "@/lib/iou-helpers";
import {
  WORKFLOW_DETAIL_INCLUDE,
  executeApprovalWorkflowActionTx,
  serializeApprovalWorkflow,
} from "@/lib/approval-engine";
import {
  DbSchemaCapabilities,
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
  sanitizeIouItemWriteData,
  sanitizeSettlementWriteData,
} from "@/lib/db-schema-compat";

/**
 * Shared full-detail Prisma select for IOU Settlements across GET, PATCH,
 * settlement workflow, and individual item decision endpoints.
 */
export function buildFullIouSettlementDetailSelect(caps: DbSchemaCapabilities) {
  return buildIouSettlementSelect(caps, {
    iou: {
      select: buildIouSelect(caps, {
        requestedBy: { select: { id: true, name: true, email: true } },
        settlements: {
          where: { deletedAt: null },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            settlementNumber: true,
            status: true,
            createdAt: true,
            totalExpenseAmount: true,
            ...(caps.hasItemLevelApprovals ? { approvedExpenseAmount: true } : {}),
            items: {
              where: { status: "ACTIVE" },
              select: buildIouSettlementItemSelect(caps),
            },
            ...(caps.hasEmployeeReimbursementPayments
              ? {
                  employeeReimbursementPayments: {
                    where: { status: "ACTIVE" },
                    select: { id: true, status: true, amount: true },
                  },
                }
              : {}),
          },
        },
        returns: { where: { status: "RECORDED" } },
        reimbursements: { orderBy: { createdAt: "asc" } },
        ...(caps.hasEmployeeReimbursementPayments
          ? {
              employeeReimbursementPayments: {
                where: { status: "ACTIVE" },
                select: { id: true, status: true, amount: true },
              },
            }
          : {}),
        requestedComponents: {
          orderBy: [{ itemNumber: "asc" }, { createdAt: "asc" }],
        },
      }),
    },
    job: {
      select: {
        id: true,
        jobCode: true,
        name: true,
        clientName: true,
        status: true,
        date: true,
      },
    },
    employee: { select: { id: true, name: true, email: true } },
    createdBy: { select: { id: true, name: true } },
    submittedBy: { select: { id: true, name: true } },
    approvedBy: { select: { id: true, name: true } },
    rejectedBy: { select: { id: true, name: true } },
    cancelledBy: { select: { id: true, name: true } },
    items: {
      orderBy: { rowNumber: "asc" },
      select: buildIouSettlementItemSelect(caps, {
        jobCostItem: {
          select: { id: true, totalCost: true, description: true, categoryId: true },
        },
        approvedBy: { select: { id: true, name: true } },
        rejectedBy: { select: { id: true, name: true } },
        decidedBy: { select: { id: true, name: true } },
        attachments: {
          where: { deletedAt: null },
          include: { uploadedBy: { select: { id: true, name: true } } },
        },
        ...(caps.hasEmployeeReimbursements
          ? {
              employeeReimbursement: {
                include: {
                  job: { select: { id: true, jobCode: true, name: true, clientName: true } },
                  iou: { select: { id: true, iouNumber: true } },
                  settlement: { select: { id: true, settlementNumber: true } },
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
        ...(caps.hasItemLevelApprovals
          ? {
              approvalHistories: {
                orderBy: { createdAt: "desc" },
                include: { approverUser: { select: { id: true, name: true } } },
              },
            }
          : {}),
      }),
    },
    attachments: {
      where: { deletedAt: null },
      include: { uploadedBy: { select: { id: true, name: true } } },
    },
    ...(caps.hasItemLevelApprovals
      ? {
          expenseApprovalHistories: {
            orderBy: { createdAt: "desc" },
            include: { approverUser: { select: { id: true, name: true } } },
          },
        }
      : {}),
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
    ...(caps.hasEmployeeReimbursements
      ? {
          employeeReimbursements: {
            orderBy: { createdAt: "asc" },
            include: {
              job: { select: { id: true, jobCode: true, name: true, clientName: true } },
              iou: { select: { id: true, iouNumber: true } },
              settlement: { select: { id: true, settlementNumber: true } },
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
    auditLogs: {
      orderBy: { createdAt: "desc" },
      include: { user: { select: { id: true, name: true, email: true } } },
    },
    additionalApprovals: {
      orderBy: { createdAt: "asc" },
      include: { decidedBy: { select: { id: true, name: true } } },
    },
  });
}

/**
 * Ensures an IOU Settlement has ZERO still-PENDING expense items and at least one
 * APPROVED item before advancing or finalizing a settlement approval stage.
 */
export async function assertSettlementReadyToFinalizeOrAdvanceStageTx(
  tx: Prisma.TransactionClient | any,
  settlementId: string
): Promise<{
  outcomeStatus: "APPROVED" | "PARTIALLY_APPROVED";
  summary: ReturnType<typeof computeSettlementItemApprovalSummary>;
}> {
  const caps = await getDbSchemaCapabilities(tx);
  const items = await (tx.iouSettlementExpenseItem as any).findMany({
    where: { settlementId, status: "ACTIVE" },
    select: {
      id: true,
      status: true,
      amount: true,
      ...(caps.hasItemLevelApprovals ? { approvalStatus: true } : {}),
    },
  });

  if (!items.length) {
    throw Object.assign(
      new Error("Settlement has no active expense items to approve."),
      { status: 422 }
    );
  }

  const summary = computeSettlementItemApprovalSummary(
    items,
    caps.hasItemLevelApprovals ? "PENDING" : "APPROVED"
  );

  if (summary.pendingCount > 0) {
    throw Object.assign(
      new Error(
        `Cannot approve settlement while ${summary.pendingCount} expense item(s) remain PENDING. Review and decide each expense item individually first.`
      ),
      { status: 422 }
    );
  }

  if (summary.approvedCount === 0) {
    throw Object.assign(
      new Error("Cannot approve settlement because all active expense items have been REJECTED."),
      { status: 422 }
    );
  }

  const outcomeStatus: "APPROVED" | "PARTIALLY_APPROVED" =
    summary.rejectedCount > 0 ? "PARTIALLY_APPROVED" : "APPROVED";

  return { outcomeStatus, summary };
}

/**
 * Auto-rejects any still-PENDING AdditionalCostApproval records for a settlement
 * when the entire settlement is rejected.
 */
export async function rejectPendingAdditionalApprovalsForSettlementTx(
  tx: Prisma.TransactionClient | any,
  {
    settlementId,
    actorUserId,
    reason,
    decidedAt = new Date(),
  }: {
    settlementId: string;
    actorUserId?: string | null;
    reason?: string | null;
    decidedAt?: Date;
  }
): Promise<void> {
  if (!(tx as any).additionalCostApproval) return;
  const pendingRows = await (tx.additionalCostApproval as any).findMany({
    where: { settlementId, status: "PENDING" },
  });
  for (const addl of pendingRows) {
    const noteText =
      reason || "Automatically rejected because the IOU Settlement was rejected.";
    await (tx.additionalCostApproval as any).update({
      where: { id: addl.id },
      data: {
        status: "REJECTED",
        approvedAdditionalAmount: "0.00",
        rejectedAdditionalAmount: addl.additionalAmountRequested,
        ...(actorUserId ? { decidedBy: { connect: { id: actorUserId } } } : {}),
        decidedAt,
        rejectionReason: noteText,
        decisionNotes: noteText,
      },
    });
    if ((tx as any).additionalCostApprovalHistory) {
      await (tx.additionalCostApprovalHistory as any).create({
        data: {
          additionalCostApprovalId: addl.id,
          userId: actorUserId || null,
          action: "AUTO_REJECTED_ON_SETTLEMENT_REJECTION",
          previousStatus: addl.status,
          newStatus: "REJECTED",
          approvedAmount: "0.00",
          rejectedAmount: addl.additionalAmountRequested,
          reason: noteText,
          notes: noteText,
        },
      });
    }
  }
}

/**
 * Resets item-level approval fields back to PENDING cleanly without ever deleting
 * existing `IouSettlementExpenseApprovalHistory` rows (creates `RESET_TO_PENDING` audit trail).
 */
export async function resetSettlementItemsApprovalForCycleTx(
  tx: Prisma.TransactionClient | any,
  {
    settlementId,
    itemIds,
    actorUserId,
    actorName,
    reason,
  }: {
    settlementId: string;
    itemIds?: string[];
    actorUserId?: string | null;
    actorName?: string | null;
    reason?: string | null;
  }
): Promise<void> {
  const caps = await getDbSchemaCapabilities(tx);
  if (!caps.hasItemLevelApprovals) return;

  const targetItems = await (tx.iouSettlementExpenseItem as any).findMany({
    where: {
      settlementId,
      status: "ACTIVE",
      ...(itemIds && itemIds.length > 0 ? { id: { in: itemIds } } : {}),
      approvalStatus: { not: "PENDING" },
    },
    select: { id: true, approvalStatus: true },
  });

  if (targetItems.length === 0) return;

  const actor =
    actorName ||
    (actorUserId
      ? (
          await (tx.user as any).findUnique({
            where: { id: actorUserId },
            select: { name: true },
          })
        )?.name
      : null) ||
    "System User";

  for (const it of targetItems) {
    await (tx.iouSettlementExpenseItem as any).update({
      where: { id: it.id },
      data: sanitizeIouItemWriteData(
        {
          approvalStatus: "PENDING",
          approvedById: null,
          approvedAt: null,
          rejectedById: null,
          rejectedAt: null,
          decidedById: null,
          decidedAt: null,
          approverComment: null,
        },
        caps
      ),
      select: { id: true },
    });

    await (tx.iouSettlementExpenseApprovalHistory as any).create({
      data: {
        settlementId,
        expenseItemId: it.id,
        approverUserId: actorUserId || null,
        approverNameSnapshot: actor,
        decision: "RESET_TO_PENDING",
        comment: reason || "Reset to PENDING for new review / re-approval cycle.",
        previousStatus: String(it.approvalStatus || "PENDING"),
        newStatus: "PENDING",
      },
    });
  }
}

/**
 * Approves or rejects a single expense item inside an IOU Settlement transaction.
 * Enforces row-level locks (`FOR UPDATE`), duplicate decision prevention (`409`),
 * active Dynamic Approval Workflow stage & assigned-approver restrictions (`403`),
 * mandatory rejection reasons (`422`), complete audit history preservation,
 * and settlement/P&L/reimbursement reconciliation strictly when finalized.
 */
export async function decideIouSettlementExpenseItemTx(
  tx: Prisma.TransactionClient | any,
  {
    settlementId,
    itemId,
    actorUserId,
    isAdmin = false,
    decision,
    comment,
  }: {
    settlementId: string;
    itemId: string;
    actorUserId: string;
    isAdmin?: boolean;
    decision: "APPROVED" | "REJECTED";
    comment?: string | null;
  }
): Promise<{
  settlement: any;
  item: any;
  workflow: any;
  itemApprovalSummary: ReturnType<typeof computeSettlementItemApprovalSummary>;
  finalizedStatus: string;
  workflowAdvanced: boolean;
}> {
  const caps = await getDbSchemaCapabilities(tx);
  if (!caps.hasItemLevelApprovals) {
    throw Object.assign(
      new Error("Individual expense-level approvals require the latest database migration."),
      { status: 503 }
    );
  }

  // Deterministic PostgreSQL lock order: settlement -> iou -> item -> active workflow
  await tx.$queryRaw`SELECT id FROM "iou_settlements" WHERE id = ${settlementId} FOR UPDATE`;

  const settlement = await (tx.iouSettlement as any).findFirst({
    where: { id: settlementId, deletedAt: null },
    select: buildIouSettlementSelect(caps, {
      iou: { select: { id: true, iouNumber: true, status: true, deletedAt: true } },
      job: { select: { id: true, jobCode: true, name: true, deletedAt: true } },
      employee: { select: { id: true, name: true, email: true } },
    }),
  });
  if (!settlement) {
    throw Object.assign(new Error("IOU Settlement not found."), { status: 404 });
  }

  await tx.$queryRaw`SELECT id FROM "ious" WHERE id = ${settlement.iouId} FOR UPDATE`;

  const lockedItems = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "iou_settlement_expense_items"
    WHERE id = ${itemId} AND settlement_id = ${settlementId}
    FOR UPDATE
  `;
  if (!lockedItems || lockedItems.length === 0) {
    throw Object.assign(new Error("Expense item not found on this settlement."), { status: 404 });
  }

  const targetItem = await (tx.iouSettlementExpenseItem as any).findUnique({
    where: { id: itemId },
    select: buildIouSettlementItemSelect(caps),
  });
  if (!targetItem || targetItem.settlementId !== settlementId) {
    throw Object.assign(new Error("Expense item not found on this settlement."), { status: 404 });
  }

  const actor = await (tx.user as any).findUnique({
    where: { id: actorUserId },
    select: { id: true, name: true, email: true, isActive: true, deletedAt: true },
  });
  if (!actor || actor.deletedAt || !actor.isActive) {
    throw Object.assign(new Error("Actor user account is inactive."), { status: 403 });
  }

  if (settlement.job?.deletedAt) {
    throw Object.assign(new Error("Cannot process settlement: linked Job has been deleted."), {
      status: 422,
    });
  }

  const settlementStatus = String(settlement.status || "").toUpperCase();
  if (settlementStatus !== "SUBMITTED") {
    throw Object.assign(
      new Error(
        `Expense items can only be approved or rejected when the settlement is SUBMITTED (current: ${settlementStatus}).`
      ),
      { status: 422 }
    );
  }

  if (String(targetItem.status || "ACTIVE").toUpperCase() !== "ACTIVE") {
    throw Object.assign(
      new Error(`Expense item #${targetItem.rowNumber} is ${targetItem.status} and cannot be decided.`),
      { status: 422 }
    );
  }

  const prevItemStatus = String(targetItem.approvalStatus || "PENDING").toUpperCase();
  if (prevItemStatus !== "PENDING") {
    throw Object.assign(
      new Error(
        `Expense item #${targetItem.rowNumber} (${targetItem.componentName}) has already been ${prevItemStatus}. Duplicate decisions are prevented.`
      ),
      { status: 409 }
    );
  }

  const trimmedComment = (comment || "").trim();
  if (decision === "REJECTED" && trimmedComment.length < 3) {
    throw Object.assign(
      new Error("A mandatory rejection reason (min 3 characters) is required when rejecting an expense item."),
      { status: 422 }
    );
  }

  if (
    !settlement.iou ||
    settlement.iou.deletedAt ||
    !["ISSUED", "PARTIALLY_SETTLED", "AWAITING_REIMBURSEMENT", "SETTLED"].includes(
      String(settlement.iou.status || "").toUpperCase()
    )
  ) {
    throw Object.assign(
      new Error(
        `Parent IOU ${settlement.iou?.iouNumber || ""} is not issued or eligible (status: ${settlement.iou?.status}).`
      ),
      { status: 422 }
    );
  }

  // Enforce Dynamic Approval Workflow active stage & assigned-approver restrictions
  const activeWf = await (tx.approvalWorkflow as any).findFirst({
    where: {
      moduleKey: "iouSettlements",
      operationKey: "IOU_SETTLEMENT_APPROVAL",
      recordId: settlementId,
      status: "IN_PROGRESS",
    },
    orderBy: { cycleNumber: "desc" },
    include: WORKFLOW_DETAIL_INCLUDE,
  });

  let pendingStage: any = null;
  if (activeWf) {
    await tx.$queryRaw`SELECT id FROM "approval_workflows" WHERE id = ${activeWf.id} FOR UPDATE`;
    pendingStage = (activeWf.stages || []).find((s: any) => s.status === "PENDING") || null;
    if (!pendingStage) {
      throw Object.assign(new Error("No active pending approval stage found on workflow."), {
        status: 422,
      });
    }
    const incompletePrior = (activeWf.stages || []).find(
      (s: any) => s.stageOrder < pendingStage.stageOrder && s.status !== "APPROVED"
    );
    if (incompletePrior) {
      throw Object.assign(
        new Error(
          `Cannot decide Stage ${pendingStage.stageOrder}: Prior stage ${incompletePrior.stageOrder} ("${incompletePrior.stageName}") is not approved.`
        ),
        { status: 422 }
      );
    }

    const assignedApprover = (pendingStage.approvers || []).find(
      (ap: any) => ap.userId === actorUserId
    );
    if (!assignedApprover) {
      const names = (pendingStage.approvers || [])
        .map((ap: any) => ap.userNameSnapshot)
        .join(", ");
      throw Object.assign(
        new Error(
          `Forbidden: Only assigned approver(s) (${names || "None assigned"}) can review expense items at Stage ${pendingStage.stageOrder} ("${pendingStage.stageName}").`
        ),
        { status: 403 }
      );
    }
    if (assignedApprover.hasApproved || assignedApprover.hasRejected) {
      throw Object.assign(
        new Error(`You have already completed your decision on Stage ${pendingStage.stageOrder}.`),
        { status: 409 }
      );
    }
  } else {
    // Non-workflow direct RBAC path preserves Segregation of Duties for non-admins
    if (
      !isAdmin &&
      (settlement.createdById === actorUserId || settlement.submittedById === actorUserId)
    ) {
      throw Object.assign(
        new Error(
          "Segregation of Duties: Non-admin users cannot approve or reject their own submitted settlement items."
        ),
        { status: 403 }
      );
    }
  }

  const now = new Date();
  await (tx.iouSettlementExpenseItem as any).update({
    where: { id: itemId },
    data: sanitizeIouItemWriteData(
      {
        approvalStatus: decision,
        decidedById: actorUserId,
        decidedAt: now,
        approverComment: trimmedComment || null,
        ...(decision === "APPROVED"
          ? { approvedById: actorUserId, approvedAt: now }
          : { rejectedById: actorUserId, rejectedAt: now }),
      },
      caps
    ),
    select: { id: true },
  });

  await (tx.iouSettlementExpenseApprovalHistory as any).create({
    data: {
      settlementId,
      expenseItemId: itemId,
      workflowId: activeWf?.id || null,
      workflowStageOrder: pendingStage?.stageOrder ?? null,
      workflowStageName: pendingStage?.stageName ?? null,
      approverUserId: actorUserId,
      approverNameSnapshot: actor.name,
      decision,
      comment: trimmedComment || null,
      previousStatus: prevItemStatus,
      newStatus: decision,
    },
  });

  await (tx.iouSettlementAuditLog as any).create({
    data: {
      settlementId,
      iouId: settlement.iouId,
      userId: actorUserId,
      action: decision === "APPROVED" ? "ITEM_APPROVE" : "ITEM_REJECT",
      reason: trimmedComment || null,
      previousData: {
        itemId,
        rowNumber: targetItem.rowNumber,
        componentName: targetItem.componentName,
        amount: Number(targetItem.amount),
        approvalStatus: prevItemStatus,
      },
      newData: {
        itemId,
        rowNumber: targetItem.rowNumber,
        componentName: targetItem.componentName,
        amount: Number(targetItem.amount),
        approvalStatus: decision,
        comment: trimmedComment || null,
        workflowStageOrder: pendingStage?.stageOrder ?? null,
        workflowStageName: pendingStage?.stageName ?? null,
      },
    },
  });

  if (activeWf) {
    await (tx.approvalActionHistory as any).create({
      data: {
        workflowId: activeWf.id,
        workflowStageId: pendingStage?.id || null,
        stageOrder: pendingStage?.stageOrder ?? activeWf.currentStageOrder,
        stageName: pendingStage?.stageName || null,
        actorUserId,
        actorNameSnapshot: actor.name,
        action: decision === "APPROVED" ? "ITEM_APPROVED" : "ITEM_REJECTED",
        comment: `Line #${targetItem.rowNumber} (${targetItem.componentName}, LKR ${roundFinancial(
          targetItem.amount,
          2
        ).toFixed(2)}): ${trimmedComment || decision}`,
        previousStatus: prevItemStatus,
        newStatus: decision,
      },
    });
  }

  // Recompute summary totals from all active items in this settlement
  const freshActiveItems = await (tx.iouSettlementExpenseItem as any).findMany({
    where: { settlementId, status: "ACTIVE" },
    orderBy: { rowNumber: "asc" },
    select: buildIouSettlementItemSelect(caps),
  });

  const itemSummary = computeSettlementItemApprovalSummary(freshActiveItems, "PENDING");
  let nextSettlementStatus = settlementStatus;
  let workflowAdvanced = false;
  const settlementUpdateExtra: Record<string, any> = {
    approvedExpenseAmount: itemSummary.approvedExpenseAmount.toFixed(2),
    rejectedExpenseAmount: itemSummary.rejectedExpenseAmount.toFixed(2),
    pendingExpenseAmount: itemSummary.pendingExpenseAmount.toFixed(2),
    updatedById: actorUserId,
  };

  if (itemSummary.pendingCount === 0 && itemSummary.approvedCount === 0) {
    // ALL active expense items were rejected -> Settlement immediately REJECTED & workflow stopped
    nextSettlementStatus = "REJECTED";
    const summaryReason =
      trimmedComment || "All settlement expense items were individually rejected.";

    if (activeWf) {
      await executeApprovalWorkflowActionTx(tx, {
        workflowId: activeWf.id,
        actorUserId,
        action: "REJECT",
        comment: summaryReason,
        syncBusinessRecord: false,
      });
      workflowAdvanced = true;
    }

    settlementUpdateExtra.status = "REJECTED";
    settlementUpdateExtra.rejectedById = actorUserId;
    settlementUpdateExtra.rejectedAt = now;
    settlementUpdateExtra.rejectionReason = summaryReason;

    await (tx.iouSettlement as any).update({
      where: { id: settlementId },
      data: sanitizeSettlementWriteData(settlementUpdateExtra, caps),
      select: { id: true },
    });

    await rejectPendingAdditionalApprovalsForSettlementTx(tx, {
      settlementId,
      actorUserId,
      reason: summaryReason,
      decidedAt: now,
    });

    await (tx.iouSettlementAuditLog as any).create({
      data: {
        settlementId,
        iouId: settlement.iouId,
        userId: actorUserId,
        action: "REJECT",
        reason: summaryReason,
        previousData: { status: settlementStatus },
        newData: {
          status: "REJECTED",
          approvedExpenseAmount: 0,
          rejectedExpenseAmount: itemSummary.rejectedExpenseAmount,
        },
      },
    });
  } else if (itemSummary.pendingCount === 0 && itemSummary.approvedCount > 0) {
    // Zero pending items left and at least 1 approved item!
    const targetOutcome = itemSummary.derivedSettlementOutcome as "APPROVED" | "PARTIALLY_APPROVED";
    const approvedOnlyItems = freshActiveItems.filter(
      (it: any) => String(it.approvalStatus || "PENDING").toUpperCase() === "APPROVED"
    );

    // Check double-counting risks only on approved items before finalizing
    const dupCheck = await checkIouExpenseDuplicateRisks({
      jobId: settlement.jobId,
      items: approvedOnlyItems.map((it: any) => ({
        rowNumber: it.rowNumber,
        receiptNumber: it.receiptNumber,
        vendorName: it.vendorName,
        description: it.description,
        expenseDate: toDateKey(it.expenseDate) || "",
        amount: Number(it.amount),
      })),
      excludeSettlementId: settlementId,
      confirmNotDuplicate: true,
      client: tx,
    });
    if (dupCheck.blockedError) {
      throw Object.assign(new Error(dupCheck.blockedError), { status: 409 });
    }

    let shouldFinalizeSettlement = true;
    if (activeWf) {
      const wfRes = await executeApprovalWorkflowActionTx(tx, {
        workflowId: activeWf.id,
        actorUserId,
        action: "APPROVE",
        comment: `Item review complete (${itemSummary.approvedCount} approved, ${itemSummary.rejectedCount} rejected).`,
        syncBusinessRecord: false,
      });
      workflowAdvanced = true;
      shouldFinalizeSettlement = wfRes.workflowCompleted;
    }

    if (shouldFinalizeSettlement) {
      nextSettlementStatus = targetOutcome;
      settlementUpdateExtra.status = targetOutcome;
      settlementUpdateExtra.approvedById = actorUserId;
      settlementUpdateExtra.approvedAt = now;
      settlementUpdateExtra.requiresReapproval = false;

      await (tx.iouSettlement as any).update({
        where: { id: settlementId },
        data: sanitizeSettlementWriteData(settlementUpdateExtra, caps),
        select: { id: true },
      });

      await (tx.iouSettlementAuditLog as any).create({
        data: {
          settlementId,
          iouId: settlement.iouId,
          userId: actorUserId,
          action: targetOutcome === "PARTIALLY_APPROVED" ? "PARTIAL_APPROVE" : "APPROVE",
          reason:
            targetOutcome === "PARTIALLY_APPROVED"
              ? `Partially approved: ${itemSummary.approvedCount} approved (LKR ${itemSummary.approvedExpenseAmount.toFixed(
                  2
                )}), ${itemSummary.rejectedCount} rejected (LKR ${itemSummary.rejectedExpenseAmount.toFixed(
                  2
                )}).`
              : `All ${itemSummary.approvedCount} expense item(s) approved.`,
          previousData: { status: settlementStatus },
          newData: {
            status: targetOutcome,
            approvedExpenseAmount: itemSummary.approvedExpenseAmount,
            rejectedExpenseAmount: itemSummary.rejectedExpenseAmount,
          },
        },
      });

      if (caps.hasEmployeeReimbursements) {
        await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
          settlementId,
          actorUserId,
          approvalDate: now,
        });
      }
    } else {
      await (tx.iouSettlement as any).update({
        where: { id: settlementId },
        data: sanitizeSettlementWriteData(settlementUpdateExtra, caps),
        select: { id: true },
      });
    }
  } else {
    // Pending items still remain -> NEVER finalize settlement or workflow!
    await (tx.iouSettlement as any).update({
      where: { id: settlementId },
      data: sanitizeSettlementWriteData(settlementUpdateExtra, caps),
      select: { id: true },
    });
  }

  await recalculateIouFinancesTx(settlement.iouId, tx);

  if (
    (nextSettlementStatus === "APPROVED" || nextSettlementStatus === "PARTIALLY_APPROVED") &&
    caps.hasSettlementExt
  ) {
    const refreshedAmounts = await (tx.iouSettlement as any).findUnique({
      where: { id: settlementId },
      select: { employeeReimbursementPayable: true },
    });
    const payableNum = Number(refreshedAmounts?.employeeReimbursementPayable || 0);
    if (payableNum > 0) {
      const financeUserIds = await getFinanceReimbursementUserIdsTx(tx);
      await dispatchEmployeeReimbursementNotificationsTx(tx, {
        userIds: [...financeUserIds, settlement.employeeId],
        type: "EMPLOYEE_REIMBURSEMENT_APPROVED",
        title: `Reimbursement Payable Approved — ${settlement.settlementNumber}`,
        message: `Settlement ${settlement.settlementNumber} is ${nextSettlementStatus.replace(
          "_",
          " "
        )} with LKR ${payableNum.toFixed(2)} reimbursement payable to ${
          settlement.employee?.name || "Employee"
        }.`,
        linkUrl: `/admin/employee-reimbursements`,
        dedupKeyPrefix: `ermb:approved:${settlementId}:${payableNum.toFixed(2)}`,
        metadata: {
          settlementId,
          settlementNumber: settlement.settlementNumber,
          amountPayable: payableNum,
        },
      });
    }
  }

  const [finalSettlement, dynWf, updatedItem] = await Promise.all([
    (tx.iouSettlement as any).findUnique({
      where: { id: settlementId },
      select: buildFullIouSettlementDetailSelect(caps),
    }),
    (tx.approvalWorkflow as any).findFirst({
      where: {
        moduleKey: "iouSettlements",
        operationKey: "IOU_SETTLEMENT_APPROVAL",
        recordId: settlementId,
      },
      orderBy: { cycleNumber: "desc" },
      include: WORKFLOW_DETAIL_INCLUDE,
    }),
    (tx.iouSettlementExpenseItem as any).findUnique({
      where: { id: itemId },
      select: buildIouSettlementItemSelect(caps, {
        approvedBy: { select: { id: true, name: true } },
        rejectedBy: { select: { id: true, name: true } },
        decidedBy: { select: { id: true, name: true } },
        approvalHistories: {
          orderBy: { createdAt: "desc" },
          include: { approverUser: { select: { id: true, name: true } } },
        },
      }),
    }),
  ]);

  return {
    settlement: finalSettlement,
    item: updatedItem,
    workflow: dynWf,
    itemApprovalSummary: itemSummary,
    finalizedStatus: nextSettlementStatus,
    workflowAdvanced,
  };
}

/**
 * Shared HTTP POST handler for `/items/[itemId]/decision`, `/approve`, and `/reject`.
 */
export async function handleIouSettlementItemDecisionRequest(
  req: NextRequest,
  settlementId: string,
  itemId: string,
  forcedDecision?: "APPROVED" | "REJECTED"
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  let body: Record<string, any> = {};
  try {
    const raw = await req.json();
    if (raw && typeof raw === "object") {
      body = raw as Record<string, any>;
    }
  } catch {
    if (!forcedDecision) {
      return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
    }
  }

  const parsed = iouSettlementItemDecisionSchema.safeParse({
    decision: forcedDecision || body.decision,
    comment: body.comment ?? null,
    reason: body.reason ?? null,
  });

  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Invalid item decision request.",
        issues: parsed.error.flatten().fieldErrors,
      },
      { status: 422 }
    );
  }

  const { decision, comment, reason } = parsed.data;
  const resolvedComment = (comment || reason || "").trim() || null;

  const hasPerm =
    decision === "APPROVED"
      ? (await checkSessionPermission(session, "iouSettlements", "approve")) ||
        (await checkSessionPermission(session, "approvalStages", "approveAssignedStage"))
      : (await checkSessionPermission(session, "iouSettlements", "reject")) ||
        (await checkSessionPermission(session, "approvalStages", "rejectAssignedStage"));

  if (!hasPerm) {
    return NextResponse.json(
      {
        success: false,
        error: `Forbidden: You lack permission to ${
          decision === "APPROVED" ? "approve" : "reject"
        } expense items on IOU Settlements.`,
      },
      { status: 403 }
    );
  }

  try {
    const db = getPrisma();
    const isAdmin = session.roles?.some((r) => r.toLowerCase() === "admin") ?? false;

    const result = await db.$transaction(async (tx) => {
      return decideIouSettlementExpenseItemTx(tx, {
        settlementId,
        itemId,
        actorUserId: session.userId,
        isAdmin,
        decision,
        comment: resolvedComment,
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action:
        decision === "APPROVED"
          ? "IOU_SETTLEMENT_ITEM_APPROVE"
          : "IOU_SETTLEMENT_ITEM_REJECT",
      resource: "iouSettlements",
      resourceId: settlementId,
      details: {
        settlementNumber: result.settlement.settlementNumber,
        itemId,
        rowNumber: result.item?.rowNumber,
        componentName: result.item?.componentName,
        amount: Number(result.item?.amount || 0),
        decision,
        comment: resolvedComment || undefined,
        settlementStatus: result.finalizedStatus,
        itemApprovalSummary: result.itemApprovalSummary,
      },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `Expense line #${result.item?.rowNumber} (${result.item?.componentName}) marked ${decision}. Settlement status: ${result.finalizedStatus}.`,
      data: {
        ...serializeIouSettlement(result.settlement),
        dynamicApprovalWorkflow: result.workflow
          ? serializeApprovalWorkflow(result.workflow)
          : null,
      },
      itemApprovalSummary: result.itemApprovalSummary,
      finalizedStatus: result.finalizedStatus,
      workflowAdvanced: result.workflowAdvanced,
    });
  } catch (err: any) {
    const statusCode = err?.status || 500;
    if (statusCode >= 500) {
      console.error(
        `POST /api/iou-settlements/${settlementId}/items/${itemId}/decision error:`,
        err
      );
    }
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to process expense item decision." },
      { status: statusCode }
    );
  }
}
