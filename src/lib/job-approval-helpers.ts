import { Prisma } from "@prisma/client";

/**
 * Resolves the active approval workflow to assign when creating/submitting a Job.
 * Checks explicit `workflowId` first, then default active workflow, then any active workflow.
 */
export async function resolveApprovalWorkflowTx(
  tx: Prisma.TransactionClient | any,
  preferredWorkflowId?: string | null
) {
  if (preferredWorkflowId) {
    const explicit = await tx.jobApprovalWorkflow.findFirst({
      where: { id: preferredWorkflowId, isActive: true },
      include: {
        stages: {
          orderBy: { stageNumber: "asc" },
          include: {
            assignedApprover: { select: { id: true, name: true, email: true } },
            substituteApprover: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });
    if (explicit && explicit.stages.length > 0) return explicit;
  }

  const defaultWf = await tx.jobApprovalWorkflow.findFirst({
    where: { isActive: true, isDefault: true },
    orderBy: { updatedAt: "desc" },
    include: {
      stages: {
        orderBy: { stageNumber: "asc" },
        include: {
          assignedApprover: { select: { id: true, name: true, email: true } },
          substituteApprover: { select: { id: true, name: true, email: true } },
        },
      },
    },
  });
  if (defaultWf && defaultWf.stages.length > 0) return defaultWf;

  return tx.jobApprovalWorkflow.findFirst({
    where: { isActive: true },
    orderBy: [{ stageCount: "asc" }, { createdAt: "asc" }],
    include: {
      stages: {
        orderBy: { stageNumber: "asc" },
        include: {
          assignedApprover: { select: { id: true, name: true, email: true } },
          substituteApprover: { select: { id: true, name: true, email: true } },
        },
      },
    },
  });
}

/**
 * Instantiates a fresh snapshot cycle of `JobApprovalStageInstance` rows for a Job.
 * Historical cycles are NEVER overwritten so workflow template edits never rewrite history.
 */
export async function initializeJobApprovalCycleTx(
  tx: Prisma.TransactionClient | any,
  {
    jobId,
    preferredWorkflowId,
    markPriorPendingSuperseded = false,
  }: {
    jobId: string;
    preferredWorkflowId?: string | null;
    markPriorPendingSuperseded?: boolean;
  }
) {
  const workflow = await resolveApprovalWorkflowTx(tx, preferredWorkflowId);
  if (!workflow || !workflow.stages || workflow.stages.length === 0) {
    return null;
  }

  if (markPriorPendingSuperseded) {
    await tx.jobApprovalStageInstance.updateMany({
      where: {
        jobId,
        status: { in: ["WAITING", "PENDING"] },
      },
      data: { status: "SUPERSEDED" },
    });
  }

  const latestCycleRow = await tx.jobApprovalStageInstance.findFirst({
    where: { jobId },
    orderBy: { cycleNumber: "desc" },
    select: { cycleNumber: true },
  });
  const nextCycleNumber = (latestCycleRow?.cycleNumber || 0) + 1;

  for (const stage of workflow.stages) {
    await tx.jobApprovalStageInstance.create({
      data: {
        jobId,
        cycleNumber: nextCycleNumber,
        workflowId: workflow.id,
        workflowName: workflow.name,
        stageNumber: stage.stageNumber,
        stageName: stage.stageName,
        assignedApproverId: stage.assignedApproverId || null,
        assignedApproverName: stage.assignedApprover?.name || null,
        substituteApproverId: stage.substituteApproverId || null,
        substituteApproverName: stage.substituteApprover?.name || null,
        status: stage.stageNumber === 1 ? "PENDING" : "WAITING",
      },
    });
  }

  await tx.job.update({
    where: { id: jobId },
    data: {
      approvalWorkflowId: workflow.id,
      currentApprovalStage: 1,
    },
  });

  return { workflow, cycleNumber: nextCycleNumber };
}

/**
 * Checks if `userId` is authorized to decide the specified stage instance.
 * Strict Rule: When a stage has an assignedApproverId, ONLY that user or their
 * substituteApproverId is permitted — unassigned users (including Admins) receive false.
 */
export function isUserAuthorizedForJobStage(
  stage: {
    assignedApproverId?: string | null;
    substituteApproverId?: string | null;
  },
  userId: string,
  hasGenericJobApprovalPermission: boolean
): boolean {
  if (stage.assignedApproverId) {
    return (
      stage.assignedApproverId === userId ||
      (Boolean(stage.substituteApproverId) && stage.substituteApproverId === userId)
    );
  }
  return hasGenericJobApprovalPermission;
}

export function serializeJobApprovalWorkflow(wf: any) {
  return {
    id: wf.id,
    name: wf.name,
    description: wf.description || null,
    stageCount: wf.stageCount,
    isDefault: Boolean(wf.isDefault),
    isActive: Boolean(wf.isActive),
    createdById: wf.createdById || null,
    createdByName: wf.createdBy?.name || null,
    activeJobsCount: wf._count?.jobs ?? 0,
    stages: (wf.stages || [])
      .slice()
      .sort((a: any, b: any) => a.stageNumber - b.stageNumber)
      .map((s: any) => ({
        id: s.id,
        workflowId: s.workflowId,
        stageNumber: s.stageNumber,
        stageName: s.stageName,
        assignedApproverId: s.assignedApproverId || null,
        assignedApproverName: s.assignedApprover?.name || null,
        assignedApproverEmail: s.assignedApprover?.email || null,
        substituteApproverId: s.substituteApproverId || null,
        substituteApproverName: s.substituteApprover?.name || null,
        substituteApproverEmail: s.substituteApprover?.email || null,
        isRequired: Boolean(s.isRequired),
      })),
    createdAt: wf.createdAt ? new Date(wf.createdAt).toISOString() : "",
    updatedAt: wf.updatedAt ? new Date(wf.updatedAt).toISOString() : "",
  };
}

export function serializeJobApprovalStageInstance(inst: any) {
  return {
    id: inst.id,
    jobId: inst.jobId,
    cycleNumber: inst.cycleNumber,
    workflowId: inst.workflowId || null,
    workflowName: inst.workflowName,
    stageNumber: inst.stageNumber,
    stageName: inst.stageName,
    assignedApproverId: inst.assignedApproverId || null,
    assignedApproverName: inst.assignedApprover?.name || inst.assignedApproverName || null,
    substituteApproverId: inst.substituteApproverId || null,
    substituteApproverName: inst.substituteApprover?.name || inst.substituteApproverName || null,
    status: inst.status,
    decision: inst.decision || null,
    actualReviewerId: inst.actualReviewerId || null,
    actualReviewerName: inst.actualReviewer?.name || inst.actualReviewerName || null,
    comments: inst.comments || null,
    rejectionReason: inst.rejectionReason || null,
    decidedAt: inst.decidedAt ? new Date(inst.decidedAt).toISOString() : null,
    createdAt: inst.createdAt ? new Date(inst.createdAt).toISOString() : "",
    updatedAt: inst.updatedAt ? new Date(inst.updatedAt).toISOString() : "",
  };
}
