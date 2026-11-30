import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { logAuditEvent } from "@/lib/audit";
import { checkSessionPermission } from "@/lib/permissions";
import { canUserAccessRecord } from "@/lib/data-visibility";
import {
  initializeJobApprovalCycleTx,
  isUserAuthorizedForJobStage,
  serializeJobApprovalStageInstance,
} from "@/lib/job-approval-helpers";
import {
  WORKFLOW_DETAIL_INCLUDE,
  executeApprovalWorkflowActionTx,
  serializeApprovalWorkflow,
  startApprovalWorkflowTx,
} from "@/lib/approval-engine";

// POST /api/jobs/[id]/approval
// Body: { action: "APPROVE" | "REJECT" | "MOVE_TO_PENDING" | "RESUBMIT" | "RESET", reason?: string, notes?: string, workflowId?: string }
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { success: false, error: "Unauthorized access. Please log in." },
      { status: 401 }
    );
  }

  const { id } = await params;
  const isAdmin = session.roles.some((r) => r.toLowerCase() === "admin");

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  let action = String(body.action || "").toUpperCase().trim();
  if (action === "RESET" || action === "RESUBMIT") action = "MOVE_TO_PENDING";

  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  const notes = typeof body.notes === "string" ? body.notes.trim() : "";
  const requestedStageNumber =
    body.stageNumber !== undefined && body.stageNumber !== null
      ? Number(body.stageNumber)
      : undefined;
  const preferredWorkflowId =
    typeof body.workflowId === "string" && body.workflowId.trim()
      ? body.workflowId.trim()
      : undefined;
  const preferredTemplateId =
    typeof body.approvalTemplateId === "string" && body.approvalTemplateId.trim()
      ? body.approvalTemplateId.trim()
      : undefined;

  if (!["APPROVE", "REJECT", "MOVE_TO_PENDING"].includes(action)) {
    return NextResponse.json(
      {
        success: false,
        error: "Invalid approval action. Must be APPROVE, REJECT, RESUBMIT, or MOVE_TO_PENDING.",
      },
      { status: 400 }
    );
  }

  // Enforce RBAC permissions: allow Cost Approval, Job Stage Approval, or Dynamic Approval Stage permissions
  const [
    canLegacyApprove,
    canStageApprove,
    canDynamicApprove,
    canLegacyReject,
    canStageReject,
    canDynamicReject,
    canMoveToPending,
  ] = await Promise.all([
    checkSessionPermission(session, "approvals", "approve"),
    checkSessionPermission(session, "jobApprovals", "approveAssignedStage"),
    checkSessionPermission(session, "approvalStages", "approveAssignedStage"),
    checkSessionPermission(session, "approvals", "reject"),
    checkSessionPermission(session, "jobApprovals", "rejectAssignedStage"),
    checkSessionPermission(session, "approvalStages", "rejectAssignedStage"),
    checkSessionPermission(session, "approvals", "moveToPending"),
  ]);

  if (action === "APPROVE" && !canLegacyApprove && !canStageApprove && !canDynamicApprove) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to approve job stages." },
      { status: 403 }
    );
  }
  if (action === "REJECT" && !canLegacyReject && !canStageReject && !canDynamicReject) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to reject job stages." },
      { status: 403 }
    );
  }
  if (action === "MOVE_TO_PENDING" && !canMoveToPending) {
    return NextResponse.json(
      {
        success: false,
        error: "Forbidden: You do not have permission to resubmit or move jobs to Pending Approval.",
      },
      { status: 403 }
    );
  }

  if (action === "REJECT" && !reason) {
    return NextResponse.json(
      { success: false, error: "Rejection reason is mandatory." },
      { status: 422 }
    );
  }

  if (action === "MOVE_TO_PENDING" && !reason) {
    return NextResponse.json(
      {
        success: false,
        error: "A mandatory reason is required to resubmit or move a Job back to Pending Approval.",
      },
      { status: 422 }
    );
  }

  try {
    const job = await prisma.job.findUnique({
      where: { id, deletedAt: null },
      include: {
        invoice: true,
        submittedBy: { select: { id: true, name: true, email: true } },
        approvalStageInstances: {
          orderBy: [{ cycleNumber: "asc" }, { stageNumber: "asc" }],
          include: {
            assignedApprover: { select: { id: true, name: true, email: true } },
            substituteApprover: { select: { id: true, name: true, email: true } },
            actualReviewer: { select: { id: true, name: true, email: true } },
          },
        },
      },
    });

    if (!job) {
      return NextResponse.json(
        { success: false, error: `Job with ID "${id}" was not found.` },
        { status: 404 }
      );
    }

    // Check data scope or direct assignment to an active stage on this Job
    const maxCycle = job.approvalStageInstances.reduce(
      (max, inst) => Math.max(max, inst.cycleNumber),
      0
    );
    const activeCycleStages = job.approvalStageInstances.filter(
      (inst) => inst.cycleNumber === maxCycle
    );
    const currentPendingStage = activeCycleStages.find((s) => s.status === "PENDING") || null;

    const activeDynamicOutside = await prisma.approvalWorkflow.findFirst({
      where: {
        moduleKey: "jobs",
        operationKey: "JOB_APPROVAL",
        recordId: id,
        status: "IN_PROGRESS",
      },
      orderBy: { cycleNumber: "desc" },
      include: {
        stages: {
          where: { status: "PENDING" },
          include: { approvers: true },
        },
      },
    });
    const isAssignedToDynamicPendingStage = Boolean(
      activeDynamicOutside?.stages?.[0]?.approvers?.some(
        (ap) => ap.userId === session.userId && !ap.hasApproved && !ap.hasRejected
      )
    );

    const isAssignedToActiveStage =
      isAssignedToDynamicPendingStage ||
      Boolean(
        currentPendingStage &&
          (currentPendingStage.assignedApproverId === session.userId ||
            currentPendingStage.substituteApproverId === session.userId)
      );

    if (!isAssignedToActiveStage) {
      const scopeCheck = await canUserAccessRecord(session, "approvals", job.submittedById, "view");
      if (!scopeCheck.allowed) {
        return NextResponse.json(
          { success: false, error: "Forbidden: This job is outside your authorized approval scope." },
          { status: 403 }
        );
      }
    }

    const currentStatus = job.status.toUpperCase();
    const isCurrentlyApproved = currentStatus === "APPROVED" || currentStatus === "ACTIVE";
    const isCurrentlyPending =
      currentStatus === "PENDING_APPROVAL" ||
      currentStatus === "PENDING" ||
      currentStatus === "IN REVIEW";
    const isCurrentlyRejected = currentStatus === "REJECTED";

    if (action === "APPROVE" && isCurrentlyApproved) {
      return NextResponse.json(
        { success: false, error: "This job is already fully approved." },
        { status: 400 }
      );
    }
    if (action === "APPROVE" && isCurrentlyRejected) {
      return NextResponse.json(
        {
          success: false,
          error: "This job is rejected. Resubmit / move to Pending Approval before approving.",
        },
        { status: 422 }
      );
    }

    if (action === "REJECT") {
      if (isCurrentlyRejected) {
        return NextResponse.json(
          { success: false, error: "This job is already rejected." },
          { status: 400 }
        );
      }
      if (job.invoice && !isAdmin) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Cannot reject: An active invoice is already generated. Only administrators can perform this controlled correction.",
          },
          { status: 403 }
        );
      }
    }

    if (action === "MOVE_TO_PENDING") {
      if (isCurrentlyPending) {
        return NextResponse.json(
          { success: false, error: "This job is already in Pending Approval status." },
          { status: 400 }
        );
      }

      if (isCurrentlyApproved) {
        const [activeSupplierInvoices, activePurchaseOrders] = await Promise.all([
          prisma.supplierInvoice.findMany({
            where: { jobId: id, deletedAt: null, status: { not: "CANCELLED" } },
            select: { id: true, invoiceNumber: true, totalAmount: true },
          }),
          prisma.purchaseOrder.findMany({
            where: { jobId: id, deletedAt: null, status: { notIn: ["CANCELLED", "REJECTED"] } },
            select: { id: true, poNumber: true, status: true, grandTotal: true },
          }),
        ]);

        if (activeSupplierInvoices.length > 0) {
          const totalSupplierInvoiceAmount = activeSupplierInvoices.reduce(
            (sum, inv) => sum + Number(inv.totalAmount || 0),
            0
          );
          return NextResponse.json(
            {
              success: false,
              blocked: true,
              error:
                "Cannot Move Job to Pending: Supplier invoices have already been recorded for this Job. The Job cannot be moved back to Pending Approval.",
              title: "Cannot Move Job to Pending",
              message:
                "Supplier invoices have already been recorded for this Job. The Job cannot be moved back to Pending Approval.",
              jobNumber: job.jobCode || "NO-CODE",
              jobTitle: job.name,
              supplierInvoiceCount: activeSupplierInvoices.length,
              totalSupplierInvoiceAmount,
              statusChange: "BLOCKED",
            },
            { status: 422 }
          );
        }

        if (activePurchaseOrders.length > 0) {
          return NextResponse.json(
            {
              success: false,
              blocked: true,
              error: `Cannot Move Job to Pending: ${activePurchaseOrders.length} active Purchase Order(s) (${activePurchaseOrders
                .map((p) => p.poNumber)
                .slice(0, 3)
                .join(", ")}) are linked to this Job.`,
              title: "Cannot Move Job to Pending",
              message:
                "Active Purchase Orders exist for this Job. Cancel or remove those Purchase Orders before reverting approval.",
              jobNumber: job.jobCode || "NO-CODE",
              jobTitle: job.name,
              activePoCount: activePurchaseOrders.length,
              statusChange: "BLOCKED",
            },
            { status: 422 }
          );
        }
      }
    }

    const previousStatus = job.status;
    const reviewerUser = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, name: true },
    });

    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "jobs" WHERE id = ${id} FOR UPDATE`;

      let activeDynamicWf = await tx.approvalWorkflow.findFirst({
        where: {
          moduleKey: "jobs",
          operationKey: "JOB_APPROVAL",
          recordId: id,
          status: "IN_PROGRESS",
        },
        orderBy: { cycleNumber: "desc" },
        include: WORKFLOW_DETAIL_INCLUDE,
      });

      let stagesInCycle = await tx.jobApprovalStageInstance.findMany({
        where: { jobId: id },
        orderBy: [{ cycleNumber: "asc" }, { stageNumber: "asc" }],
      });

      // If this Job has neither dynamic workflow nor legacy stage instances yet, start dynamic workflow (or legacy fallback)
      if (!activeDynamicWf && stagesInCycle.length === 0 && (action === "APPROVE" || action === "REJECT")) {
        const startedDyn = await startApprovalWorkflowTx(tx, {
          moduleKey: "jobs",
          operationKey: "JOB_APPROVAL",
          recordId: id,
          recordReference: job.jobCode || job.name,
          recordTitle: job.name,
          jobId: id,
          submittedById: job.submittedById || session.userId,
          preferredTemplateId: preferredTemplateId || null,
        });
        if (startedDyn) {
          activeDynamicWf = startedDyn;
        } else {
          await initializeJobApprovalCycleTx(tx, {
            jobId: id,
            preferredWorkflowId: job.approvalWorkflowId || preferredWorkflowId,
          });
          stagesInCycle = await tx.jobApprovalStageInstance.findMany({
            where: { jobId: id },
            orderBy: [{ cycleNumber: "asc" }, { stageNumber: "asc" }],
          });
        }
      }

      const latestCycleNum = stagesInCycle.reduce((m, s) => Math.max(m, s.cycleNumber), 0);
      const currentCycleStages = stagesInCycle.filter((s) => s.cycleNumber === latestCycleNum);

      let newStatus = previousStatus;
      let nextStageNum = job.currentApprovalStage || 1;
      let stageMetaForAudit: {
        stageNumber: number | null;
        stageName: string | null;
        assignedApproverName: string | null;
      } = { stageNumber: null, stageName: null, assignedApproverName: null };
      let approvalAction = action;
      let outcomeMessage = "";
      let dynamicWorkflowOutcome: any = null;

      if (action === "MOVE_TO_PENDING") {
        // Check locks again inside tx
        if (isCurrentlyApproved) {
          const [invCnt, poCnt] = await Promise.all([
            tx.supplierInvoice.count({
              where: { jobId: id, deletedAt: null, status: { not: "CANCELLED" } },
            }),
            tx.purchaseOrder.count({
              where: { jobId: id, deletedAt: null, status: { notIn: ["CANCELLED", "REJECTED"] } },
            }),
          ]);
          if (invCnt > 0 || poCnt > 0) {
            throw Object.assign(
              new Error("Cannot move approved Job to Pending while active invoices or POs exist."),
              { status: 422 }
            );
          }
        }

        const dynCycle = await startApprovalWorkflowTx(tx, {
          moduleKey: "jobs",
          operationKey: "JOB_APPROVAL",
          recordId: id,
          recordReference: job.jobCode || job.name,
          recordTitle: job.name,
          jobId: id,
          submittedById: session.userId,
          preferredTemplateId: preferredTemplateId || null,
          comment: reason,
        });

        if (dynCycle) {
          dynamicWorkflowOutcome = dynCycle;
          newStatus = "PENDING_APPROVAL";
          nextStageNum = 1;
          approvalAction = isCurrentlyRejected ? "RESUBMIT" : "MOVE_TO_PENDING";
          outcomeMessage = `Job "${job.name}" submitted to Stage 1 of "${dynCycle.templateNameSnapshot}" (Cycle ${dynCycle.cycleNumber}).`;
        } else {
          const wfCycle = await initializeJobApprovalCycleTx(tx, {
            jobId: id,
            preferredWorkflowId: preferredWorkflowId || job.approvalWorkflowId,
            markPriorPendingSuperseded: true,
          });

          newStatus = "PENDING_APPROVAL";
          nextStageNum = 1;
          approvalAction = isCurrentlyRejected ? "RESUBMIT" : "MOVE_TO_PENDING";
          outcomeMessage = wfCycle
            ? `Job "${job.name}" submitted to Stage 1 of "${wfCycle.workflow.name}" (Cycle ${wfCycle.cycleNumber}).`
            : `Job "${job.name}" moved back to Pending Approval.`;
        }
      } else if (activeDynamicWf) {
        const currentPendingDynStage = activeDynamicWf.stages.find(
          (s: any) => s.status === "PENDING"
        );
        const wfActionRes = await executeApprovalWorkflowActionTx(tx, {
          workflowId: activeDynamicWf.id,
          actorUserId: session.userId,
          action: action === "APPROVE" ? "APPROVE" : "REJECT",
          comment: reason || notes || null,
          expectedStageOrder: Number.isFinite(requestedStageNumber)
            ? requestedStageNumber
            : undefined,
          syncBusinessRecord: false,
        });

        dynamicWorkflowOutcome = wfActionRes.workflow;
        stageMetaForAudit = {
          stageNumber: currentPendingDynStage?.stageOrder ?? wfActionRes.workflow.currentStageOrder,
          stageName: currentPendingDynStage?.stageName ?? null,
          assignedApproverName: reviewerUser?.name || "Assigned Approver",
        };
        if (wfActionRes.workflowCompleted) {
          newStatus = "APPROVED";
          nextStageNum = wfActionRes.workflow.totalStages;
          approvalAction = "STAGE_APPROVED";
        } else if (wfActionRes.rejected) {
          newStatus = "REJECTED";
          nextStageNum = wfActionRes.workflow.currentStageOrder;
          approvalAction = "STAGE_REJECTED";
        } else {
          newStatus = "PENDING_APPROVAL";
          nextStageNum = wfActionRes.workflow.currentStageOrder;
          approvalAction = "STAGE_APPROVED";
        }
        outcomeMessage = wfActionRes.message;
      } else if (currentCycleStages.length > 0) {
        const pendingStage = currentCycleStages.find((s) => s.status === "PENDING");
        const maxStageNumber = currentCycleStages.reduce(
          (m, s) => Math.max(m, s.stageNumber),
          0
        );

        if (!pendingStage) {
          // E.g. Admin rejecting an already-approved Job without active pending stage
          if (action === "REJECT" && isAdmin) {
            newStatus = "REJECTED";
            outcomeMessage = `Job "${job.name}" has been rejected.`;
          } else {
            throw Object.assign(
              new Error("No active pending approval stage found for this Job."),
              { status: 422 }
            );
          }
        } else {
          // Sequential enforcement: prevent skipping ahead if caller targets a different stage
          if (
            requestedStageNumber !== undefined &&
            requestedStageNumber !== pendingStage.stageNumber
          ) {
            throw Object.assign(
              new Error(
                `Sequential stage rule: Stage ${pendingStage.stageNumber} ("${pendingStage.stageName}") must be decided before Stage ${requestedStageNumber}.`
              ),
              { status: 422 }
            );
          }

          // Check all prior stages in this cycle are APPROVED
          const incompletePrior = currentCycleStages.find(
            (s) => s.stageNumber < pendingStage.stageNumber && s.status !== "APPROVED"
          );
          if (incompletePrior) {
            throw Object.assign(
              new Error(
                `Cannot act on Stage ${pendingStage.stageNumber}: Prior stage ${incompletePrior.stageNumber} ("${incompletePrior.stageName}") is not approved.`
              ),
              { status: 422 }
            );
          }

          // STRICT assigned approver / substitute verification
          const hasGenericPerm = action === "APPROVE" ? canLegacyApprove : canLegacyReject;
          if (!isUserAuthorizedForJobStage(pendingStage, session.userId, hasGenericPerm)) {
            const ownerDesc = pendingStage.assignedApproverName
              ? pendingStage.substituteApproverName
                ? `${pendingStage.assignedApproverName} (or substitute ${pendingStage.substituteApproverName})`
                : pendingStage.assignedApproverName
              : "the assigned approver";
            throw Object.assign(
              new Error(
                `Forbidden: Stage ${pendingStage.stageNumber} ("${pendingStage.stageName}") is assigned to ${ownerDesc}. Unassigned users cannot approve or reject this stage.`
              ),
              { status: 403 }
            );
          }

          stageMetaForAudit = {
            stageNumber: pendingStage.stageNumber,
            stageName: pendingStage.stageName,
            assignedApproverName: pendingStage.assignedApproverName,
          };

          const now = new Date();
          if (action === "APPROVE") {
            await tx.jobApprovalStageInstance.update({
              where: { id: pendingStage.id },
              data: {
                status: "APPROVED",
                decision: "APPROVED",
                actualReviewerId: session.userId,
                actualReviewerName: reviewerUser?.name || "System User",
                comments: notes || reason || null,
                decidedAt: now,
              },
            });

            const nextStage = currentCycleStages.find(
              (s) => s.stageNumber === pendingStage.stageNumber + 1
            );

            if (nextStage) {
              await tx.jobApprovalStageInstance.update({
                where: { id: nextStage.id },
                data: { status: "PENDING" },
              });
              newStatus = "PENDING_APPROVAL";
              nextStageNum = nextStage.stageNumber;
              approvalAction = "STAGE_APPROVED";
              outcomeMessage = `Stage ${pendingStage.stageNumber} ("${pendingStage.stageName}") approved. Job advanced to Stage ${nextStage.stageNumber} ("${nextStage.stageName}").`;
            } else {
              // Final stage approved -> entire Job becomes APPROVED!
              newStatus = "APPROVED";
              nextStageNum = maxStageNumber;
              approvalAction = "STAGE_APPROVED";
              outcomeMessage = `Final Stage ${pendingStage.stageNumber} ("${pendingStage.stageName}") approved. Job "${job.name}" is now officially APPROVED and Active.`;
            }
          } else {
            // REJECT at current pending stage
            await tx.jobApprovalStageInstance.update({
              where: { id: pendingStage.id },
              data: {
                status: "REJECTED",
                decision: "REJECTED",
                actualReviewerId: session.userId,
                actualReviewerName: reviewerUser?.name || "System User",
                comments: notes || null,
                rejectionReason: reason,
                decidedAt: now,
              },
            });

            // Subsequent WAITING stages remain blocked/halted (mark SUPERSEDED so cycle is cleanly closed)
            await tx.jobApprovalStageInstance.updateMany({
              where: {
                jobId: id,
                cycleNumber: latestCycleNum,
                status: "WAITING",
              },
              data: { status: "SUPERSEDED" },
            });

            newStatus = "REJECTED";
            nextStageNum = pendingStage.stageNumber;
            approvalAction = "STAGE_REJECTED";
            outcomeMessage = `Job "${job.name}" rejected at Stage ${pendingStage.stageNumber} ("${pendingStage.stageName}").`;
          }
        }
      } else {
        // Fallback single-step mode if no active workflows exist anywhere in DB
        newStatus = action === "APPROVE" ? "APPROVED" : "REJECTED";
        outcomeMessage =
          action === "APPROVE"
            ? `Job "${job.name}" approved successfully.`
            : `Job "${job.name}" has been rejected.`;
      }

      const updatedJob = await tx.job.update({
        where: { id },
        data: {
          status: newStatus,
          currentApprovalStage: nextStageNum,
          updatedById: session.userId,
        },
      });

      const approvalRecord = await tx.jobApproval.create({
        data: {
          jobId: id,
          userId: session.userId,
          action: approvalAction,
          stageNumber: stageMetaForAudit.stageNumber,
          stageName: stageMetaForAudit.stageName,
          assignedApproverName: stageMetaForAudit.assignedApproverName,
          previousStatus,
          newStatus,
          reason: reason || null,
          notes:
            notes ||
            (job.invoice && newStatus === "APPROVED"
              ? `Existing invoice ${job.invoice.invoiceNumber} preserved.`
              : null),
        },
      });

      const freshInstances = await tx.jobApprovalStageInstance.findMany({
        where: { jobId: id },
        orderBy: [{ cycleNumber: "asc" }, { stageNumber: "asc" }],
        include: {
          assignedApprover: { select: { id: true, name: true } },
          substituteApprover: { select: { id: true, name: true } },
          actualReviewer: { select: { id: true, name: true } },
        },
      });

      if (!dynamicWorkflowOutcome) {
        dynamicWorkflowOutcome = await tx.approvalWorkflow.findFirst({
          where: {
            moduleKey: "jobs",
            operationKey: "JOB_APPROVAL",
            recordId: id,
          },
          orderBy: { cycleNumber: "desc" },
          include: WORKFLOW_DETAIL_INCLUDE,
        });
      }

      return {
        updatedJob,
        approvalRecord,
        freshInstances,
        dynamicWorkflowOutcome,
        approvalAction,
        newStatus,
        outcomeMessage,
      };
    });

    await logAuditEvent({
      userId: session.userId,
      action: result.approvalAction,
      resource: "jobs",
      resourceId: id,
      details: {
        jobCode: job.jobCode,
        jobName: job.name,
        clientName: job.clientName,
        action: result.approvalAction,
        stageNumber: result.approvalRecord.stageNumber,
        stageName: result.approvalRecord.stageName,
        previousStatus,
        newStatus: result.newStatus,
        reason: reason || null,
        notes: notes || null,
        grandTotal: job.grandTotal,
      },
      req,
    });

    return NextResponse.json({
      success: true,
      data: {
        job: result.updatedJob,
        approval: result.approvalRecord,
        approvalStageInstances: result.freshInstances.map(serializeJobApprovalStageInstance),
        dynamicApprovalWorkflow: result.dynamicWorkflowOutcome
          ? serializeApprovalWorkflow(result.dynamicWorkflowOutcome)
          : null,
      },
      message: result.outcomeMessage,
    });
  } catch (err: any) {
    console.error(`POST /api/jobs/${id}/approval error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to process job approval action." },
      { status: err?.status || 500 }
    );
  }
}

// GET /api/jobs/[id]/approval
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { success: false, error: "Unauthorized access." },
      { status: 401 }
    );
  }

  const { id } = await params;

  try {
    const [history, stageInstances, dynamicWorkflow] = await Promise.all([
      prisma.jobApproval.findMany({
        where: { jobId: id },
        include: {
          user: { select: { id: true, name: true, email: true, jobTitle: true } },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.jobApprovalStageInstance.findMany({
        where: { jobId: id },
        orderBy: [{ cycleNumber: "asc" }, { stageNumber: "asc" }],
        include: {
          assignedApprover: { select: { id: true, name: true, email: true } },
          substituteApprover: { select: { id: true, name: true, email: true } },
          actualReviewer: { select: { id: true, name: true, email: true } },
        },
      }),
      prisma.approvalWorkflow.findFirst({
        where: {
          moduleKey: "jobs",
          operationKey: "JOB_APPROVAL",
          recordId: id,
        },
        orderBy: { cycleNumber: "desc" },
        include: WORKFLOW_DETAIL_INCLUDE,
      }),
    ]);

    return NextResponse.json({
      success: true,
      data: history.map((h) => ({
        id: h.id,
        jobId: h.jobId,
        action: h.action,
        stageNumber: h.stageNumber,
        stageName: h.stageName,
        assignedApproverName: h.assignedApproverName,
        previousStatus: h.previousStatus,
        newStatus: h.newStatus,
        reason: h.reason,
        notes: h.notes,
        createdAt: h.createdAt.toISOString(),
        approver: h.user
          ? {
              id: h.user.id,
              name: h.user.name,
              email: h.user.email,
              jobTitle: h.user.jobTitle,
            }
          : null,
      })),
      stageInstances: stageInstances.map(serializeJobApprovalStageInstance),
      dynamicApprovalWorkflow: dynamicWorkflow ? serializeApprovalWorkflow(dynamicWorkflow) : null,
    });
  } catch (err: any) {
    console.error(`GET /api/jobs/${id}/approval error:`, err);
    return NextResponse.json(
      { success: false, error: "Failed to load approval history." },
      { status: 500 }
    );
  }
}
