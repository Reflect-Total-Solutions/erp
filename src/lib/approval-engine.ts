import { Prisma, StageApprovalRule } from "@prisma/client";
import { buildApprovalRecordLink } from "@/lib/approval-engine-registry";
import {
  dispatchApprovalNotificationsTx,
  getActiveAdminUserIdsTx,
} from "@/lib/approval-notifications";
import { recalculateJobFinances } from "@/lib/financial-recalculation";
import {
  dispatchEmployeeReimbursementNotificationsTx,
  getFinanceReimbursementUserIdsTx,
  recalculateIouFinancesTx,
  syncAutoEmployeeReimbursementsOnSettlementApprovalTx,
} from "@/lib/iou-helpers";
import {
  buildIouSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
  sanitizeSettlementWriteData,
} from "@/lib/db-schema-compat";
import { computeSettlementItemApprovalSummary } from "@/lib/iou-calculations";
import { roundFinancial } from "@/lib/financial";

type TxOrClient = Prisma.TransactionClient | any;

/**
 * Generates sequential workflow numbers (WF-YYYY-XXXX) safely inside a transaction.
 */
export async function generateNextWorkflowNumberTx(
  tx: TxOrClient,
  year: number = new Date().getUTCFullYear()
): Promise<string> {
  const prefix = `WF-${year}-`;
  const latest = await tx.approvalWorkflow.findFirst({
    where: { workflowNumber: { startsWith: prefix } },
    orderBy: { workflowNumber: "desc" },
    select: { workflowNumber: true },
  });
  let nextNum = 1;
  if (latest?.workflowNumber) {
    const suffix = latest.workflowNumber.slice(prefix.length);
    const parsed = parseInt(suffix, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      nextNum = parsed + 1;
    }
  }
  return `${prefix}${String(nextNum).padStart(4, "0")}`;
}

/**
 * Finds the active template for a given (moduleKey, operationKey) that actually requires approval
 * and has at least one active stage with assigned approvers.
 */
export async function resolveActiveApprovalTemplateTx(
  tx: TxOrClient,
  {
    moduleKey,
    operationKey,
    preferredTemplateId,
  }: {
    moduleKey: string;
    operationKey: string;
    preferredTemplateId?: string | null;
  }
) {
  const stageInclude = {
    stages: {
      where: { isActive: true },
      orderBy: { stageOrder: "asc" as const },
      include: {
        approvers: {
          include: {
            user: {
              select: { id: true, name: true, email: true, isActive: true, deletedAt: true },
            },
          },
        },
      },
    },
  };

  if (preferredTemplateId) {
    const explicit = await tx.approvalTemplate.findFirst({
      where: {
        id: preferredTemplateId,
        moduleKey,
        operationKey,
        isActive: true,
        requireApproval: true,
      },
      include: stageInclude,
    });
    if (explicit && explicit.stages.length > 0) return explicit;
  }

  const def = await tx.approvalTemplate.findFirst({
    where: {
      moduleKey,
      operationKey,
      isActive: true,
      requireApproval: true,
      isDefault: true,
    },
    orderBy: { updatedAt: "desc" },
    include: stageInclude,
  });
  if (def && def.stages.length > 0) return def;

  const fallback = await tx.approvalTemplate.findFirst({
    where: {
      moduleKey,
      operationKey,
      isActive: true,
      requireApproval: true,
    },
    orderBy: { createdAt: "asc" },
    include: stageInclude,
  });
  if (fallback && fallback.stages.length > 0) return fallback;

  return null;
}

/**
 * Instantiates a fresh immutable snapshot ApprovalWorkflow for an ERP record.
 * Never alters prior completed/rejected cycles on the same record (increments cycleNumber cleanly).
 */
export async function startApprovalWorkflowTx(
  tx: TxOrClient,
  {
    moduleKey,
    operationKey,
    recordId,
    recordReference,
    recordTitle,
    recordLinkUrl,
    jobId,
    submittedById,
    preferredTemplateId,
    comment,
  }: {
    moduleKey: string;
    operationKey: string;
    recordId: string;
    recordReference: string;
    recordTitle?: string | null;
    recordLinkUrl?: string | null;
    jobId?: string | null;
    submittedById: string;
    preferredTemplateId?: string | null;
    comment?: string | null;
  }
) {
  const template = await resolveActiveApprovalTemplateTx(tx, {
    moduleKey,
    operationKey,
    preferredTemplateId,
  });
  if (!template) return null;

  const activeStages = (template.stages || [])
    .filter((s: any) => s.isActive)
    .sort((a: any, b: any) => a.stageOrder - b.stageOrder);
  if (activeStages.length === 0) return null;

  // Close out any previous still-running cycles on this record safely without deleting history
  await tx.approvalWorkflow.updateMany({
    where: {
      moduleKey,
      operationKey,
      recordId,
      status: "IN_PROGRESS",
    },
    data: { status: "CANCELLED" },
  });

  const latestCycleRow = await tx.approvalWorkflow.findFirst({
    where: { moduleKey, operationKey, recordId },
    orderBy: { cycleNumber: "desc" },
    select: { cycleNumber: true },
  });
  const nextCycle = (latestCycleRow?.cycleNumber || 0) + 1;
  const workflowNumber = await generateNextWorkflowNumberTx(tx);
  const resolvedLinkUrl =
    recordLinkUrl || buildApprovalRecordLink(moduleKey, operationKey, recordId);
  const submitter = await tx.user.findUnique({
    where: { id: submittedById },
    select: { id: true, name: true },
  });
  const now = new Date();

  const createdWorkflow = await tx.approvalWorkflow.create({
    data: {
      workflowNumber,
      templateId: template.id,
      templateNameSnapshot: template.name,
      moduleKey,
      operationKey,
      recordId,
      recordReference,
      recordTitle: recordTitle || null,
      recordLinkUrl: resolvedLinkUrl,
      jobId: jobId || (moduleKey === "jobs" ? recordId : null),
      cycleNumber: nextCycle,
      currentStageOrder: 1,
      totalStages: activeStages.length,
      status: "IN_PROGRESS",
      submittedById,
      submittedAt: now,
    },
  });

  const stage1ApproverIds: string[] = [];

  for (let idx = 0; idx < activeStages.length; idx++) {
    const srcStage = activeStages[idx];
    const orderNum = idx + 1;
    const isFirst = orderNum === 1;

    const validApprovers = (srcStage.approvers || []).filter(
      (ap: any) => ap.user && !ap.user.deletedAt && ap.user.isActive
    );

    const createdStage = await tx.approvalWorkflowStage.create({
      data: {
        workflowId: createdWorkflow.id,
        stageOrder: orderNum,
        stageName: srcStage.stageName,
        description: srcStage.description || null,
        approvalRule: (srcStage.approvalRule as StageApprovalRule) || "ANY_ONE",
        status: isFirst ? "PENDING" : "WAITING",
        activatedAt: isFirst ? now : null,
        approvers: {
          create: validApprovers.map((ap: any) => ({
            userId: ap.user.id,
            userNameSnapshot: ap.user.name,
            userEmailSnapshot: ap.user.email || null,
          })),
        },
      },
    });

    if (isFirst) {
      stage1ApproverIds.push(...validApprovers.map((ap: any) => ap.user.id));
    }

    if (isFirst) {
      await tx.approvalActionHistory.create({
        data: {
          workflowId: createdWorkflow.id,
          workflowStageId: createdStage.id,
          stageOrder: orderNum,
          stageName: srcStage.stageName,
          actorUserId: submittedById,
          actorNameSnapshot: submitter?.name || "System User",
          action: nextCycle > 1 ? "RESUBMITTED" : "WORKFLOW_SUBMITTED",
          comment:
            comment ||
            `Submitted to "${template.name}" (${activeStages.length} stage${
              activeStages.length === 1 ? "" : "s"
            }).`,
          previousStatus: "NONE",
          newStatus: "PENDING",
        },
      });
    }
  }

  // Notify Stage 1 assigned approvers
  if (stage1ApproverIds.length > 0) {
    await dispatchApprovalNotificationsTx(tx, {
      userIds: stage1ApproverIds,
      approvalWorkflowId: createdWorkflow.id,
      type: "APPROVAL_STAGE_PENDING",
      title: `Approval Required: Stage 1 — ${activeStages[0].stageName}`,
      message: `${recordReference}${
        recordTitle ? ` (${recordTitle})` : ""
      } requires your Stage 1 approval (${template.name}).`,
      linkUrl: resolvedLinkUrl,
      dedupKeyPrefix: `wf:${createdWorkflow.id}:st:1:pending`,
      metadata: {
        workflowNumber,
        moduleKey,
        operationKey,
        recordId,
        stageOrder: 1,
      },
    });
  }

  return tx.approvalWorkflow.findUnique({
    where: { id: createdWorkflow.id },
    include: WORKFLOW_DETAIL_INCLUDE,
  });
}

export const WORKFLOW_DETAIL_INCLUDE = {
  job: { select: { id: true, jobCode: true, name: true } },
  submittedBy: { select: { id: true, name: true, email: true } },
  rejectedBy: { select: { id: true, name: true, email: true } },
  stages: {
    orderBy: { stageOrder: "asc" as const },
    include: {
      approvers: {
        orderBy: { createdAt: "asc" as const },
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      },
    },
  },
  histories: {
    orderBy: { createdAt: "desc" as const },
    include: {
      actorUser: { select: { id: true, name: true, email: true } },
    },
  },
};

/**
 * Executes APPROVE, REJECT, or COMMENT atomically with PostgreSQL FOR UPDATE locking.
 * Enforces sequential progression and strict assigned-approver authorization.
 */
export async function executeApprovalWorkflowActionTx(
  tx: TxOrClient,
  {
    workflowId,
    actorUserId,
    action,
    comment,
    expectedStageOrder,
    syncBusinessRecord = true,
  }: {
    workflowId: string;
    actorUserId: string;
    action: "APPROVE" | "REJECT" | "COMMENT";
    comment?: string | null;
    expectedStageOrder?: number;
    syncBusinessRecord?: boolean;
  }
) {
  // Lock workflow row cleanly to guarantee concurrent requests never produce duplicate approvals
  await tx.$queryRaw`SELECT id FROM "approval_workflows" WHERE id = ${workflowId} FOR UPDATE`;

  const workflow = await tx.approvalWorkflow.findUnique({
    where: { id: workflowId },
    include: WORKFLOW_DETAIL_INCLUDE,
  });

  if (!workflow) {
    throw Object.assign(new Error("Approval workflow not found."), { status: 404 });
  }

  const actor = await tx.user.findUnique({
    where: { id: actorUserId },
    select: { id: true, name: true, email: true, isActive: true, deletedAt: true },
  });
  if (!actor || actor.deletedAt || !actor.isActive) {
    throw Object.assign(new Error("Actor user account is inactive."), { status: 403 });
  }

  const trimmedComment = (comment || "").trim();

  // Comments may be added without advancing status
  if (action === "COMMENT") {
    if (!trimmedComment) {
      throw Object.assign(new Error("Comment text is required."), { status: 422 });
    }
    const pendingStage = workflow.stages.find((s: any) => s.status === "PENDING") || null;
    await tx.approvalActionHistory.create({
      data: {
        workflowId: workflow.id,
        workflowStageId: pendingStage?.id || null,
        stageOrder: pendingStage?.stageOrder || workflow.currentStageOrder,
        stageName: pendingStage?.stageName || null,
        actorUserId: actor.id,
        actorNameSnapshot: actor.name,
        action: "COMMENT_ADDED",
        comment: trimmedComment,
        previousStatus: workflow.status,
        newStatus: workflow.status,
      },
    });
    const fresh = await tx.approvalWorkflow.findUnique({
      where: { id: workflow.id },
      include: WORKFLOW_DETAIL_INCLUDE,
    });
    return {
      workflow: fresh,
      stageCompleted: false,
      workflowCompleted: false,
      rejected: false,
      message: "Comment recorded.",
    };
  }

  if (workflow.status !== "IN_PROGRESS") {
    throw Object.assign(
      new Error(`Workflow ${workflow.workflowNumber} is already finalized (${workflow.status}).`),
      { status: 422 }
    );
  }

  const pendingStage = workflow.stages.find((s: any) => s.status === "PENDING");
  if (!pendingStage) {
    throw Object.assign(new Error("No active pending approval stage found."), { status: 422 });
  }

  if (
    expectedStageOrder !== undefined &&
    expectedStageOrder !== pendingStage.stageOrder
  ) {
    throw Object.assign(
      new Error(
        `Out-of-order approval blocked: Stage ${pendingStage.stageOrder} ("${pendingStage.stageName}") is currently active.`
      ),
      { status: 422 }
    );
  }

  // Ensure all prior stages are strictly APPROVED
  const incompletePrior = workflow.stages.find(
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

  // Strict assigned-approver check: NEVER grant approval based on role alone
  const assignedApprover = pendingStage.approvers.find(
    (ap: any) => ap.userId === actor.id
  );
  if (!assignedApprover) {
    const names = pendingStage.approvers.map((ap: any) => ap.userNameSnapshot).join(", ");
    throw Object.assign(
      new Error(
        `Forbidden: Only assigned approver(s) (${names || "None assigned"}) can ${action.toLowerCase()} Stage ${pendingStage.stageOrder} ("${pendingStage.stageName}").`
      ),
      { status: 403 }
    );
  }

  if (action === "REJECT" && !trimmedComment) {
    throw Object.assign(
      new Error("A rejection reason or comment is mandatory when rejecting a stage."),
      { status: 422 }
    );
  }

  if (action === "APPROVE" && assignedApprover.hasApproved) {
    throw Object.assign(
      new Error(`You have already approved Stage ${pendingStage.stageOrder}.`),
      { status: 409 }
    );
  }

  const now = new Date();
  const linkUrl =
    workflow.recordLinkUrl ||
    buildApprovalRecordLink(workflow.moduleKey, workflow.operationKey, workflow.recordId);

  if (action === "REJECT") {
    await tx.approvalWorkflowApprover.update({
      where: { id: assignedApprover.id },
      data: {
        hasRejected: true,
        decision: "REJECTED",
        comment: trimmedComment,
        decidedAt: now,
      },
    });

    await tx.approvalWorkflowStage.update({
      where: { id: pendingStage.id },
      data: {
        status: "REJECTED",
        completedAt: now,
        decidedBySummary: `Rejected by ${actor.name}`,
      },
    });

    await tx.approvalWorkflowStage.updateMany({
      where: {
        workflowId: workflow.id,
        status: "WAITING",
      },
      data: { status: "SUPERSEDED" },
    });

    await tx.approvalWorkflow.update({
      where: { id: workflow.id },
      data: {
        status: "REJECTED",
        rejectedById: actor.id,
        rejectedAt: now,
        rejectionReason: trimmedComment,
      },
    });

    await tx.approvalActionHistory.create({
      data: {
        workflowId: workflow.id,
        workflowStageId: pendingStage.id,
        stageOrder: pendingStage.stageOrder,
        stageName: pendingStage.stageName,
        actorUserId: actor.id,
        actorNameSnapshot: actor.name,
        action: "STAGE_REJECTED",
        comment: trimmedComment,
        previousStatus: "PENDING",
        newStatus: "REJECTED",
      },
    });

    // Notify submitter + admins
    const adminIds = await getActiveAdminUserIdsTx(tx);
    const recipients = [
      ...(workflow.submittedById ? [workflow.submittedById] : []),
      ...adminIds,
    ].filter((uid) => uid !== actor.id);

    await dispatchApprovalNotificationsTx(tx, {
      userIds: recipients,
      approvalWorkflowId: workflow.id,
      type: "APPROVAL_WORKFLOW_REJECTED",
      title: `Rejected at Stage ${pendingStage.stageOrder}: ${pendingStage.stageName}`,
      message: `${workflow.recordReference} was rejected by ${actor.name}: "${trimmedComment}".`,
      linkUrl,
      dedupKeyPrefix: `wf:${workflow.id}:st:${pendingStage.stageOrder}:rejected:${actor.id}`,
      metadata: {
        workflowNumber: workflow.workflowNumber,
        recordId: workflow.recordId,
        stageOrder: pendingStage.stageOrder,
      },
    });

    if (syncBusinessRecord) {
      await syncBusinessRecordApprovalOutcomeTx(tx, {
        workflow,
        outcome: "REJECTED",
        actorUserId: actor.id,
        actorName: actor.name,
        stageOrder: pendingStage.stageOrder,
        stageName: pendingStage.stageName,
        reason: trimmedComment,
      });
    }

    const fresh = await tx.approvalWorkflow.findUnique({
      where: { id: workflow.id },
      include: WORKFLOW_DETAIL_INCLUDE,
    });
    return {
      workflow: fresh,
      stageCompleted: true,
      workflowCompleted: false,
      rejected: true,
      message: `Stage ${pendingStage.stageOrder} ("${pendingStage.stageName}") rejected. Workflow stopped.`,
    };
  }

  // APPROVE action
  if (workflow.moduleKey === "iouSettlements") {
    const stCaps = await getDbSchemaCapabilities(tx);
    if (stCaps.hasItemLevelApprovals) {
      const stItems = await (tx.iouSettlementExpenseItem as any).findMany({
        where: { settlementId: workflow.recordId, status: "ACTIVE" },
        select: { id: true, status: true, amount: true, approvalStatus: true },
      });
      const itemAppSum = computeSettlementItemApprovalSummary(stItems, "PENDING");
      if (itemAppSum.pendingCount > 0) {
        throw Object.assign(
          new Error(
            `Cannot approve stage while ${itemAppSum.pendingCount} expense item(s) remain PENDING. Please approve or reject each expense item individually first.`
          ),
          { status: 422 }
        );
      }
      if (itemAppSum.approvedCount === 0) {
        throw Object.assign(
          new Error("Cannot approve settlement stage because all active expense items are REJECTED."),
          { status: 422 }
        );
      }
    }
  }

  await tx.approvalWorkflowApprover.update({
    where: { id: assignedApprover.id },
    data: {
      hasApproved: true,
      decision: "APPROVED",
      comment: trimmedComment || null,
      decidedAt: now,
    },
  });

  const updatedApprovers = pendingStage.approvers.map((ap: any) =>
    ap.id === assignedApprover.id ? { ...ap, hasApproved: true } : ap
  );

  const stageSatisfied =
    pendingStage.approvalRule === "ALL_REQUIRED"
      ? updatedApprovers.every((ap: any) => ap.hasApproved)
      : updatedApprovers.some((ap: any) => ap.hasApproved);

  if (!stageSatisfied) {
    // Still waiting for remaining co-approvers in ALL_REQUIRED stage
    await tx.approvalActionHistory.create({
      data: {
        workflowId: workflow.id,
        workflowStageId: pendingStage.id,
        stageOrder: pendingStage.stageOrder,
        stageName: pendingStage.stageName,
        actorUserId: actor.id,
        actorNameSnapshot: actor.name,
        action: "STAGE_PARTIAL_APPROVER_SIGNED",
        comment:
          trimmedComment ||
          `Signed by ${actor.name}. Waiting for remaining co-approvers on Stage ${pendingStage.stageOrder}.`,
        previousStatus: "PENDING",
        newStatus: "PENDING",
      },
    });

    const fresh = await tx.approvalWorkflow.findUnique({
      where: { id: workflow.id },
      include: WORKFLOW_DETAIL_INCLUDE,
    });
    return {
      workflow: fresh,
      stageCompleted: false,
      workflowCompleted: false,
      rejected: false,
      message: `Your signature was recorded on Stage ${pendingStage.stageOrder} ("${pendingStage.stageName}"). Waiting for remaining assigned approver(s).`,
    };
  }

  // Stage completed!
  const signerNames = updatedApprovers
    .filter((ap: any) => ap.hasApproved)
    .map((ap: any) => ap.userNameSnapshot)
    .join(", ");

  await tx.approvalWorkflowStage.update({
    where: { id: pendingStage.id },
    data: {
      status: "APPROVED",
      completedAt: now,
      decidedBySummary: signerNames || actor.name,
    },
  });

  await tx.approvalActionHistory.create({
    data: {
      workflowId: workflow.id,
      workflowStageId: pendingStage.id,
      stageOrder: pendingStage.stageOrder,
      stageName: pendingStage.stageName,
      actorUserId: actor.id,
      actorNameSnapshot: actor.name,
      action: "STAGE_APPROVED",
      comment: trimmedComment || `Approved Stage ${pendingStage.stageOrder}.`,
      previousStatus: "PENDING",
      newStatus: "APPROVED",
    },
  });

  // Check if there is a next stage
  const nextStage = workflow.stages.find(
    (s: any) => s.stageOrder === pendingStage.stageOrder + 1 && s.status === "WAITING"
  );

  if (nextStage) {
    await tx.approvalWorkflowStage.update({
      where: { id: nextStage.id },
      data: { status: "PENDING", activatedAt: now },
    });

    await tx.approvalWorkflow.update({
      where: { id: workflow.id },
      data: { currentStageOrder: nextStage.stageOrder },
    });

    // Notify Submitter of stage progress & Next Stage approver(s)
    if (workflow.submittedById && workflow.submittedById !== actor.id) {
      await dispatchApprovalNotificationsTx(tx, {
        userIds: [workflow.submittedById],
        approvalWorkflowId: workflow.id,
        type: "APPROVAL_STAGE_APPROVED",
        title: `Stage ${pendingStage.stageOrder} Approved — ${workflow.recordReference}`,
        message: `${actor.name} approved Stage ${pendingStage.stageOrder} ("${pendingStage.stageName}"). Advancing to Stage ${nextStage.stageOrder} ("${nextStage.stageName}").`,
        linkUrl,
        dedupKeyPrefix: `wf:${workflow.id}:st:${pendingStage.stageOrder}:approved-sub`,
      });
    }

    const nextApproverIds = (nextStage.approvers || []).map((ap: any) => ap.userId);
    if (nextApproverIds.length > 0) {
      await dispatchApprovalNotificationsTx(tx, {
        userIds: nextApproverIds,
        approvalWorkflowId: workflow.id,
        type: "APPROVAL_STAGE_PENDING",
        title: `Approval Required: Stage ${nextStage.stageOrder} — ${nextStage.stageName}`,
        message: `${workflow.recordReference} passed Stage ${pendingStage.stageOrder} and now awaits your Stage ${nextStage.stageOrder} approval.`,
        linkUrl,
        dedupKeyPrefix: `wf:${workflow.id}:st:${nextStage.stageOrder}:pending`,
      });
    }

    if (syncBusinessRecord && workflow.moduleKey === "jobs") {
      await tx.job.update({
        where: { id: workflow.recordId },
        data: { currentApprovalStage: nextStage.stageOrder },
      });
      await tx.jobApproval.create({
        data: {
          jobId: workflow.recordId,
          userId: actor.id,
          action: "STAGE_APPROVED",
          stageNumber: pendingStage.stageOrder,
          stageName: pendingStage.stageName,
          assignedApproverName: signerNames,
          previousStatus: "PENDING_APPROVAL",
          newStatus: "PENDING_APPROVAL",
          notes: trimmedComment || null,
        },
      });
    }

    const fresh = await tx.approvalWorkflow.findUnique({
      where: { id: workflow.id },
      include: WORKFLOW_DETAIL_INCLUDE,
    });
    return {
      workflow: fresh,
      stageCompleted: true,
      workflowCompleted: false,
      rejected: false,
      message: `Stage ${pendingStage.stageOrder} ("${pendingStage.stageName}") approved. Activated Stage ${nextStage.stageOrder} ("${nextStage.stageName}").`,
    };
  }

  // FINAL STAGE APPROVED -> Complete entire workflow!
  await tx.approvalWorkflow.update({
    where: { id: workflow.id },
    data: {
      status: "APPROVED",
      completedAt: now,
      currentStageOrder: workflow.totalStages,
    },
  });

  await tx.approvalActionHistory.create({
    data: {
      workflowId: workflow.id,
      workflowStageId: pendingStage.id,
      stageOrder: pendingStage.stageOrder,
      stageName: pendingStage.stageName,
      actorUserId: actor.id,
      actorNameSnapshot: actor.name,
      action: "WORKFLOW_COMPLETED",
      comment: `All ${workflow.totalStages} stage(s) approved. Final authorization granted.`,
      previousStatus: "IN_PROGRESS",
      newStatus: "APPROVED",
    },
  });

  const adminIds = await getActiveAdminUserIdsTx(tx);
  const completionRecipients = [
    ...(workflow.submittedById ? [workflow.submittedById] : []),
    ...adminIds,
  ];
  await dispatchApprovalNotificationsTx(tx, {
    userIds: completionRecipients,
    approvalWorkflowId: workflow.id,
    type: "APPROVAL_WORKFLOW_COMPLETED",
    title: `Workflow Approved: ${workflow.recordReference}`,
    message: `All ${workflow.totalStages} approval stages completed for ${workflow.recordReference} (${workflow.templateNameSnapshot}).`,
    linkUrl,
    dedupKeyPrefix: `wf:${workflow.id}:completed`,
  });

  if (syncBusinessRecord) {
    await syncBusinessRecordApprovalOutcomeTx(tx, {
      workflow,
      outcome: "APPROVED",
      actorUserId: actor.id,
      actorName: actor.name,
      stageOrder: pendingStage.stageOrder,
      stageName: pendingStage.stageName,
      notes: trimmedComment || null,
    });
  }

  const fresh = await tx.approvalWorkflow.findUnique({
    where: { id: workflow.id },
    include: WORKFLOW_DETAIL_INCLUDE,
  });
  return {
    workflow: fresh,
    stageCompleted: true,
    workflowCompleted: true,
    rejected: false,
    message: `Final stage "${pendingStage.stageName}" approved! ${workflow.recordReference} is now APPROVED.`,
  };
}

/**
 * Updates the underlying business record ONLY upon final approval or stage rejection.
 * Preserves module-specific invariants (JobApproval, PO history, P&L recalculation, IOU balances).
 */
export async function syncBusinessRecordApprovalOutcomeTx(
  tx: TxOrClient,
  {
    workflow,
    outcome,
    actorUserId,
    actorName,
    stageOrder,
    stageName,
    reason,
    notes,
  }: {
    workflow: { moduleKey: string; operationKey: string; recordId: string };
    outcome: "APPROVED" | "REJECTED";
    actorUserId: string;
    actorName: string;
    stageOrder: number;
    stageName: string;
    reason?: string | null;
    notes?: string | null;
  }
) {
  const now = new Date();
  if (workflow.moduleKey === "jobs") {
    const job = await tx.job.findUnique({ where: { id: workflow.recordId } });
    if (!job) return;
    await tx.job.update({
      where: { id: job.id },
      data: {
        status: outcome,
        currentApprovalStage: stageOrder,
        updatedById: actorUserId,
      },
    });
    await tx.jobApproval.create({
      data: {
        jobId: job.id,
        userId: actorUserId,
        action: outcome === "APPROVED" ? "STAGE_APPROVED" : "STAGE_REJECTED",
        stageNumber: stageOrder,
        stageName,
        assignedApproverName: actorName,
        previousStatus: job.status,
        newStatus: outcome,
        reason: reason || null,
        notes: notes || null,
      },
    });
  } else if (workflow.moduleKey === "purchaseOrders") {
    const po = await tx.purchaseOrder.findUnique({ where: { id: workflow.recordId } });
    if (!po) return;
    await tx.purchaseOrder.update({
      where: { id: po.id },
      data: {
        status: outcome,
        approvalStatus: outcome,
        ...(outcome === "APPROVED"
          ? { approvedById: actorUserId, approvedAt: now }
          : { rejectedById: actorUserId, rejectedAt: now, rejectionReason: reason || null }),
        updatedById: actorUserId,
      },
    });
    await tx.purchaseOrderApprovalHistory.create({
      data: {
        purchaseOrderId: po.id,
        userId: actorUserId,
        action: outcome === "APPROVED" ? "APPROVE" : "REJECT",
        previousStatus: po.status,
        newStatus: outcome,
        reason: reason || null,
        notes: notes || `Stage ${stageOrder} (${stageName})`,
      },
    });
    await tx.purchaseOrderAuditLog.create({
      data: {
        purchaseOrderId: po.id,
        userId: actorUserId,
        action: `PO_${outcome === "APPROVED" ? "APPROVE" : "REJECT"}`,
        reason: reason || null,
        previousData: { status: po.status },
        newData: { status: outcome, stageOrder, stageName },
      },
    });
    const poCaps = await getDbSchemaCapabilities(tx);
    if (poCaps.hasPoComponentLocks && (tx as any).poComponentLock) {
      const heldLocks = await (tx.poComponentLock as any).findMany({
        where: { purchaseOrderId: po.id },
        select: { jobCostItemId: true },
      });
      if (heldLocks.length > 0) {
        await (tx.poComponentLock as any).deleteMany({ where: { purchaseOrderId: po.id } });
        await tx.purchaseOrderAuditLog.create({
          data: {
            purchaseOrderId: po.id,
            userId: actorUserId,
            action: "COMPONENT_RELEASED",
            reason: `Released ${heldLocks.length} component lock(s) after workflow outcome ${outcome}.`,
            previousData: { releasedCostItemIds: heldLocks.map((l: any) => l.jobCostItemId) },
            newData: { newPoStatus: outcome },
          },
        });
      }
    }
    await recalculateJobFinances(po.jobId, tx);
  } else if (workflow.moduleKey === "ious") {
    const iouCaps = await getDbSchemaCapabilities(tx);
    const iou = await tx.iou.findUnique({
      where: { id: workflow.recordId },
      select: buildIouSelect(iouCaps, { requestedComponents: true }),
    });
    if (!iou) return;
    if (outcome === "APPROVED") {
      const amtDec = roundFinancial(iou.amountRequested, 2);
      for (const rc of iou.requestedComponents || []) {
        const compAmt =
          Number(rc.approvedAmount || 0) > 0
            ? rc.approvedAmount
            : Number(rc.requestedAmount || 0) > 0
            ? rc.requestedAmount
            : amtDec.toFixed(2);
        await tx.iouRequestedComponent.update({
          where: { id: rc.id },
          data: { approvedAmount: roundFinancial(compAmt, 2).toFixed(2) },
        });
      }
      await tx.iou.update({
        where: { id: iou.id },
        data: {
          status: "APPROVED",
          amountApproved:
            Number(iou.amountApproved || 0) > 0
              ? iou.amountApproved
              : amtDec.toFixed(2),
          approvedById: actorUserId,
          approvedAt: now,
          updatedById: actorUserId,
        },
        select: { id: true },
      });
    } else {
      await tx.iou.update({
        where: { id: iou.id },
        data: {
          status: "REJECTED",
          rejectedById: actorUserId,
          rejectedAt: now,
          rejectionReason: reason || null,
          updatedById: actorUserId,
        },
        select: { id: true },
      });
    }
    await tx.iouApprovalHistory.create({
      data: {
        iouId: iou.id,
        userId: actorUserId,
        action: outcome === "APPROVED" ? "APPROVE" : "REJECT",
        previousStatus: iou.status,
        newStatus: outcome,
        reason: reason || null,
        notes: notes || `Stage ${stageOrder} (${stageName})`,
      },
    });
  } else if (workflow.moduleKey === "iouSettlements") {
    const setCaps = await getDbSchemaCapabilities(tx);
    const settlement = await tx.iouSettlement.findUnique({
      where: { id: workflow.recordId },
      select: buildIouSettlementSelect(setCaps, {
        items: {
          where: { status: "ACTIVE" },
          select: {
            id: true,
            status: true,
            amount: true,
            ...(setCaps.hasItemLevelApprovals ? { approvalStatus: true } : {}),
          },
        },
      }),
    });
    if (!settlement) return;

    let finalOutcome: "APPROVED" | "PARTIALLY_APPROVED" | "REJECTED" = outcome;
    let approvedAmtStr = Number(settlement.totalExpenseAmount || 0).toFixed(2);
    let rejectedAmtStr = "0.00";
    let pendingAmtStr = "0.00";

    if (setCaps.hasItemLevelApprovals) {
      const itemAppSum = computeSettlementItemApprovalSummary(
        settlement.items || [],
        "PENDING"
      );
      approvedAmtStr = itemAppSum.approvedExpenseAmount.toFixed(2);
      rejectedAmtStr = itemAppSum.rejectedExpenseAmount.toFixed(2);
      pendingAmtStr = itemAppSum.pendingExpenseAmount.toFixed(2);
      if (outcome === "APPROVED") {
        if (itemAppSum.pendingCount > 0) {
          throw Object.assign(
            new Error(
              `Cannot finalize settlement while ${itemAppSum.pendingCount} expense item(s) remain PENDING.`
            ),
            { status: 422 }
          );
        }
        if (itemAppSum.approvedCount === 0) {
          finalOutcome = "REJECTED";
        } else if (itemAppSum.rejectedCount > 0) {
          finalOutcome = "PARTIALLY_APPROVED";
        } else {
          finalOutcome = "APPROVED";
        }
      }
    }

    await tx.iouSettlement.update({
      where: { id: settlement.id },
      data: sanitizeSettlementWriteData(
        {
          status: finalOutcome,
          approvedExpenseAmount: approvedAmtStr,
          rejectedExpenseAmount: rejectedAmtStr,
          pendingExpenseAmount: pendingAmtStr,
          ...(finalOutcome === "APPROVED" || finalOutcome === "PARTIALLY_APPROVED"
            ? { approvedById: actorUserId, approvedAt: now, requiresReapproval: false }
            : { rejectedById: actorUserId, rejectedAt: now, rejectionReason: reason || null }),
          updatedById: actorUserId,
        },
        setCaps
      ),
      select: { id: true },
    });
    await tx.iouSettlementAuditLog.create({
      data: {
        settlementId: settlement.id,
        iouId: settlement.iouId,
        userId: actorUserId,
        action:
          finalOutcome === "PARTIALLY_APPROVED"
            ? "PARTIAL_APPROVE"
            : finalOutcome === "APPROVED"
            ? "APPROVE"
            : "REJECT",
        reason: reason || null,
        previousData: { status: settlement.status },
        newData: { status: finalOutcome, stageOrder, stageName },
      },
    });
    if (
      (finalOutcome === "APPROVED" || finalOutcome === "PARTIALLY_APPROVED") &&
      setCaps.hasEmployeeReimbursements
    ) {
      await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
        settlementId: settlement.id,
        actorUserId,
        approvalDate: now,
      });
    } else if (finalOutcome === "REJECTED" && (tx as any).additionalCostApproval) {
      const pendingAddls = await (tx.additionalCostApproval as any).findMany({
        where: { settlementId: settlement.id, status: "PENDING" },
      });
      for (const addl of pendingAddls) {
        const rejNote =
          reason || "Automatically rejected because the IOU Settlement was rejected.";
        await (tx.additionalCostApproval as any).update({
          where: { id: addl.id },
          data: {
            status: "REJECTED",
            approvedAdditionalAmount: "0.00",
            rejectedAdditionalAmount: addl.additionalAmountRequested,
            decidedById: actorUserId,
            decidedAt: now,
            rejectionReason: rejNote,
            decisionNotes: rejNote,
          },
        });
      }
    }
    await recalculateIouFinancesTx(settlement.iouId, tx);
    if (
      (finalOutcome === "APPROVED" || finalOutcome === "PARTIALLY_APPROVED") &&
      setCaps.hasSettlementExt
    ) {
      const postSet = await tx.iouSettlement.findUnique({
        where: { id: settlement.id },
        select: {
          employeeId: true,
          settlementNumber: true,
          employeeReimbursementPayable: true,
          employee: { select: { name: true } },
        },
      });
      const payableNum = Number(postSet?.employeeReimbursementPayable || 0);
      if (payableNum > 0) {
        const financeUserIds = await getFinanceReimbursementUserIdsTx(tx);
        await dispatchEmployeeReimbursementNotificationsTx(tx, {
          userIds: [...financeUserIds, settlement.employeeId],
          type: "EMPLOYEE_REIMBURSEMENT_APPROVED",
          title: `Reimbursement Payable Approved — ${settlement.settlementNumber}`,
          message: `Settlement ${settlement.settlementNumber} is ${finalOutcome.replace(
            "_",
            " "
          )} with LKR ${payableNum.toFixed(2)} reimbursement payable to ${
            postSet?.employee?.name || "Employee"
          }.`,
          linkUrl: `/admin/employee-reimbursements`,
          dedupKeyPrefix: `ermb:approved:${settlement.id}:${payableNum.toFixed(2)}`,
          metadata: {
            settlementId: settlement.id,
            settlementNumber: settlement.settlementNumber,
            amountPayable: payableNum,
          },
        });
      }
    }
  } else if (workflow.moduleKey === "additionalApprovals") {
    const reqRec = await tx.additionalCostApproval.findUnique({
      where: { id: workflow.recordId },
    });
    if (!reqRec || reqRec.status !== "PENDING") return;
    const reqDec = roundFinancial(reqRec.additionalAmountRequested, 2);
    await tx.additionalCostApproval.update({
      where: { id: reqRec.id },
      data: {
        status: outcome,
        approvedAdditionalAmount: outcome === "APPROVED" ? reqDec.toFixed(2) : "0.00",
        rejectedAdditionalAmount: outcome === "REJECTED" ? reqDec.toFixed(2) : "0.00",
        decidedById: actorUserId,
        decidedAt: now,
        rejectionReason: reason || null,
        decisionNotes: notes || null,
      },
    });
    await tx.additionalCostApprovalHistory.create({
      data: {
        additionalCostApprovalId: reqRec.id,
        userId: actorUserId,
        action: outcome,
        previousStatus: reqRec.status,
        newStatus: outcome,
        approvedAmount: outcome === "APPROVED" ? reqDec.toFixed(2) : "0.00",
        rejectedAmount: outcome === "REJECTED" ? reqDec.toFixed(2) : "0.00",
        reason: reason || null,
        notes: notes || `Finalized via ${stageName}`,
      },
    });
  }
}

export const APPROVAL_TEMPLATE_INCLUDE = {
  createdBy: { select: { id: true, name: true, email: true } },
  _count: { select: { workflows: true } },
  stages: {
    orderBy: { stageOrder: "asc" as const },
    include: {
      approvers: {
        orderBy: { createdAt: "asc" as const },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              jobTitle: true,
              isActive: true,
              roles: { include: { role: { select: { name: true } } } },
            },
          },
        },
      },
    },
  },
};

export function serializeApprovalTemplate(tpl: any) {
  return {
    id: tpl.id,
    name: tpl.name,
    moduleKey: tpl.moduleKey,
    operationKey: tpl.operationKey,
    description: tpl.description || null,
    isActive: Boolean(tpl.isActive),
    isDefault: Boolean(tpl.isDefault),
    requireApproval: Boolean(tpl.requireApproval),
    createdById: tpl.createdById || null,
    createdByName: tpl.createdBy?.name || null,
    workflowCount: tpl._count?.workflows ?? 0,
    stages: (tpl.stages || [])
      .slice()
      .sort((a: any, b: any) => a.stageOrder - b.stageOrder)
      .map((st: any) => ({
        id: st.id,
        templateId: st.templateId,
        stageOrder: st.stageOrder,
        stageName: st.stageName,
        description: st.description || null,
        approvalRule: st.approvalRule,
        isActive: Boolean(st.isActive),
        approvers: (st.approvers || []).map((ap: any) => ({
          id: ap.id,
          userId: ap.userId,
          userName: ap.user?.name || "Unknown User",
          userEmail: ap.user?.email || null,
          jobTitle: ap.user?.jobTitle || null,
          roleName: ap.user?.roles?.[0]?.role?.name || null,
          isRequired: Boolean(ap.isRequired),
        })),
      })),
    createdAt: tpl.createdAt ? new Date(tpl.createdAt).toISOString() : "",
    updatedAt: tpl.updatedAt ? new Date(tpl.updatedAt).toISOString() : "",
  };
}

export function serializeApprovalWorkflow(wf: any) {
  return {
    id: wf.id,
    workflowNumber: wf.workflowNumber,
    templateId: wf.templateId || null,
    templateName: wf.templateNameSnapshot,
    moduleKey: wf.moduleKey,
    operationKey: wf.operationKey,
    recordId: wf.recordId,
    recordReference: wf.recordReference,
    recordTitle: wf.recordTitle || null,
    recordLinkUrl:
      wf.recordLinkUrl ||
      buildApprovalRecordLink(wf.moduleKey, wf.operationKey, wf.recordId),
    jobId: wf.jobId || null,
    jobCode: wf.job?.jobCode || null,
    jobName: wf.job?.name || null,
    cycleNumber: wf.cycleNumber,
    currentStageOrder: wf.currentStageOrder,
    totalStages: wf.totalStages,
    status: wf.status,
    submittedById: wf.submittedById || null,
    submittedByName: wf.submittedBy?.name || null,
    submittedAt: wf.submittedAt ? new Date(wf.submittedAt).toISOString() : "",
    completedAt: wf.completedAt ? new Date(wf.completedAt).toISOString() : null,
    rejectedById: wf.rejectedById || null,
    rejectedByName: wf.rejectedBy?.name || null,
    rejectedAt: wf.rejectedAt ? new Date(wf.rejectedAt).toISOString() : null,
    rejectionReason: wf.rejectionReason || null,
    stages: (wf.stages || [])
      .slice()
      .sort((a: any, b: any) => a.stageOrder - b.stageOrder)
      .map((st: any) => ({
        id: st.id,
        workflowId: st.workflowId,
        stageOrder: st.stageOrder,
        stageName: st.stageName,
        description: st.description || null,
        approvalRule: st.approvalRule,
        status: st.status,
        activatedAt: st.activatedAt ? new Date(st.activatedAt).toISOString() : null,
        completedAt: st.completedAt ? new Date(st.completedAt).toISOString() : null,
        decidedBySummary: st.decidedBySummary || null,
        approvers: (st.approvers || []).map((ap: any) => ({
          id: ap.id,
          workflowStageId: ap.workflowStageId,
          userId: ap.userId,
          userName: ap.user?.name || ap.userNameSnapshot,
          userEmail: ap.user?.email || ap.userEmailSnapshot || null,
          hasApproved: Boolean(ap.hasApproved),
          hasRejected: Boolean(ap.hasRejected),
          decision: ap.decision || null,
          comment: ap.comment || null,
          decidedAt: ap.decidedAt ? new Date(ap.decidedAt).toISOString() : null,
        })),
      })),
    histories: (wf.histories || []).map((h: any) => ({
      id: h.id,
      workflowId: h.workflowId,
      workflowStageId: h.workflowStageId || null,
      stageOrder: h.stageOrder ?? null,
      stageName: h.stageName || null,
      actorUserId: h.actorUserId || null,
      actorName: h.actorUser?.name || h.actorNameSnapshot,
      action: h.action,
      comment: h.comment || null,
      previousStatus: h.previousStatus,
      newStatus: h.newStatus,
      createdAt: h.createdAt ? new Date(h.createdAt).toISOString() : "",
    })),
    createdAt: wf.createdAt ? new Date(wf.createdAt).toISOString() : "",
    updatedAt: wf.updatedAt ? new Date(wf.updatedAt).toISOString() : "",
  };
}
