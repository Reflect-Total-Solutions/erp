import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { Decimal, roundFinancial } from "@/lib/financial";
import { additionalCostDecisionSchema } from "@/lib/validations/additional-approval";
import {
  canUserAccessAdditionalApprovalRecord,
  serializeAdditionalCostApproval,
} from "@/lib/additional-approval-helpers";
import {
  WORKFLOW_DETAIL_INCLUDE,
  executeApprovalWorkflowActionTx,
  serializeApprovalWorkflow,
} from "@/lib/approval-engine";

// POST /api/additional-approvals/[id]/decision
export async function POST(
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

  const parsed = additionalCostDecisionSchema.safeParse(body);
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

  const { action, approvedAdditionalAmount, rejectionReason, decisionNotes } = parsed.data;
  const trimmedReason = (rejectionReason || "").trim();
  const trimmedNotes = (decisionNotes || "").trim();

  // Enforce permission per decision type
  const permAction =
    action === "APPROVE"
      ? "approve"
      : action === "PARTIAL_APPROVE"
      ? "partiallyApprove"
      : action === "REJECT"
      ? "reject"
      : "cancel";

  const hasPerm =
    (await checkSessionPermission(session, "additionalApprovals", permAction)) ||
    (action === "PARTIAL_APPROVE" &&
      (await checkSessionPermission(session, "additionalApprovals", "approve"))) ||
    (action === "APPROVE" &&
      (await checkSessionPermission(session, "approvalStages", "approveAssignedStage"))) ||
    (action === "REJECT" &&
      (await checkSessionPermission(session, "approvalStages", "rejectAssignedStage")));

  if (!hasPerm) {
    return NextResponse.json(
      {
        success: false,
        error: `Forbidden: You do not have permission to ${action.toLowerCase().replace("_", " ")} additional cost requests.`,
      },
      { status: 403 }
    );
  }

  if ((action === "REJECT" || action === "PARTIAL_APPROVE" || action === "CANCEL") && trimmedReason.length < 3) {
    return NextResponse.json(
      {
        success: false,
        error:
          action === "PARTIAL_APPROVE"
            ? "A reason explaining the partial approval / rejected portion is mandatory (min 3 characters)."
            : `A mandatory ${action === "REJECT" ? "rejection" : "cancellation"} reason is required (min 3 characters).`,
      },
      { status: 422 }
    );
  }

  try {
    const db = getPrisma();

    const updated = await db.$transaction(async (tx) => {
      const record = await tx.additionalCostApproval.findUnique({
        where: { id },
        include: {
          job: { select: { id: true, jobCode: true, name: true } },
          iou: { select: { id: true, iouNumber: true } },
          settlement: { select: { id: true, settlementNumber: true, status: true } },
        },
      });

      if (!record) {
        throw Object.assign(new Error("Additional cost approval request not found."), { status: 404 });
      }

      const activeDynOutside = await tx.approvalWorkflow.findFirst({
        where: {
          moduleKey: "additionalApprovals",
          operationKey: "ADDITIONAL_COST_APPROVAL",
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
      const isAssignedToDynStage = Boolean(
        activeDynOutside?.stages?.[0]?.approvers?.some(
          (ap: any) => ap.userId === session.userId && !ap.hasApproved && !ap.hasRejected
        )
      );

      if (!isAssignedToDynStage) {
        const canAccess = await canUserAccessAdditionalApprovalRecord(session, record);
        if (!canAccess) {
          throw Object.assign(new Error("Forbidden: Request is outside your visibility scope."), { status: 403 });
        }
      }

      if (record.status !== "PENDING") {
        throw Object.assign(
          new Error(`Only PENDING requests can be decided (current status: ${record.status}).`),
          { status: 422 }
        );
      }

      // Strict Self-Approval Segregation Rule
      if (
        ["APPROVE", "PARTIAL_APPROVE", "REJECT"].includes(action) &&
        record.employeeId === session.userId
      ) {
        throw Object.assign(
          new Error(
            "Segregation of Duties: Employees cannot approve, partially approve, or reject their own additional cost overrun requests."
          ),
          { status: 403 }
        );
      }

      const requestedDec = roundFinancial(record.additionalAmountRequested, 2);
      let nextStatus: "APPROVED" | "PARTIALLY_APPROVED" | "REJECTED" | "CANCELLED";
      let approvedDec = new Decimal(0);
      let rejectedDec = new Decimal(0);
      let historyAction: string;

      if (action === "APPROVE") {
        nextStatus = "APPROVED";
        approvedDec = requestedDec;
        rejectedDec = new Decimal(0);
        historyAction = "APPROVED";
      } else if (action === "PARTIAL_APPROVE") {
        if (approvedAdditionalAmount === undefined) {
          throw Object.assign(
            new Error("Approved additional amount is required for partial approval."),
            { status: 422 }
          );
        }
        approvedDec = roundFinancial(approvedAdditionalAmount, 2);
        if (approvedDec.lte(0) || approvedDec.gte(requestedDec)) {
          throw Object.assign(
            new Error(
              `For partial approval, amount must be strictly greater than 0 and less than requested overrun (LKR ${requestedDec.toFixed(
                2
              )}).`
            ),
            { status: 422 }
          );
        }
        rejectedDec = roundFinancial(requestedDec.minus(approvedDec), 2);
        nextStatus = "PARTIALLY_APPROVED";
        historyAction = "PARTIALLY_APPROVED";
      } else if (action === "REJECT") {
        nextStatus = "REJECTED";
        approvedDec = new Decimal(0);
        rejectedDec = requestedDec;
        historyAction = "REJECTED";
      } else {
        nextStatus = "CANCELLED";
        approvedDec = new Decimal(0);
        rejectedDec = new Decimal(0);
        historyAction = "CANCELLED";
      }

      const now = new Date();
      let dynamicWorkflowOutcome: any = null;
      let outcomeMessage: string | null = null;

      if (activeDynOutside && (action === "APPROVE" || action === "REJECT" || action === "PARTIAL_APPROVE")) {
        const wfRes = await executeApprovalWorkflowActionTx(tx, {
          workflowId: activeDynOutside.id,
          actorUserId: session.userId,
          action: action === "REJECT" ? "REJECT" : "APPROVE",
          comment: trimmedReason || trimmedNotes || null,
          syncBusinessRecord: false,
        });
        dynamicWorkflowOutcome = wfRes.workflow;
        outcomeMessage = wfRes.message;

        if (!wfRes.workflowCompleted && !wfRes.rejected) {
          if (action === "PARTIAL_APPROVE") {
            throw Object.assign(
              new Error(
                "Multi-stage workflow has remaining stages. Approve intermediate stages first and apply partial monetary decision on the final stage."
              ),
              { status: 422 }
            );
          }

          await tx.additionalCostApprovalHistory.create({
            data: {
              additionalCostApprovalId: id,
              userId: session.userId,
              action: "STAGE_APPROVED",
              previousStatus: record.status,
              newStatus: "PENDING",
              reason: trimmedReason || null,
              notes: trimmedNotes || wfRes.message,
            },
          });

          const intermediateRecord = await tx.additionalCostApproval.findUnique({
            where: { id },
            include: {
              job: { select: { id: true, jobCode: true, name: true, clientName: true } },
              iou: { select: { id: true, iouNumber: true } },
              settlement: { select: { id: true, settlementNumber: true, status: true } },
              settlementExpenseItem: {
                include: { attachments: { where: { deletedAt: null } } },
              },
              employee: { select: { id: true, name: true, email: true } },
              decidedBy: { select: { id: true, name: true, email: true } },
              history: {
                orderBy: { createdAt: "desc" },
                include: { user: { select: { id: true, name: true } } },
              },
            },
          });
          return {
            record: intermediateRecord,
            dynamicWorkflowOutcome,
            outcomeMessage,
          };
        }
      } else if (activeDynOutside && action === "CANCEL") {
        await tx.approvalWorkflowStage.updateMany({
          where: { workflowId: activeDynOutside.id, status: { in: ["WAITING", "PENDING"] } },
          data: { status: "SUPERSEDED" },
        });
        await tx.approvalWorkflow.update({
          where: { id: activeDynOutside.id },
          data: { status: "CANCELLED" },
        });
      }

      await tx.additionalCostApproval.update({
        where: { id },
        data: {
          status: nextStatus,
          approvedAdditionalAmount: approvedDec.toFixed(2),
          rejectedAdditionalAmount: rejectedDec.toFixed(2),
          decisionNotes: trimmedNotes || null,
          rejectionReason: trimmedReason || null,
          decidedById: session.userId,
          decidedAt: now,
        },
      });

      await tx.additionalCostApprovalHistory.create({
        data: {
          additionalCostApprovalId: id,
          userId: session.userId,
          action: historyAction,
          previousStatus: record.status,
          newStatus: nextStatus,
          approvedAmount: approvedDec.toFixed(2),
          rejectedAmount: rejectedDec.toFixed(2),
          reason: trimmedReason || null,
          notes: trimmedNotes || null,
        },
      });

      const finalRecord = await tx.additionalCostApproval.findUnique({
        where: { id },
        include: {
          job: { select: { id: true, jobCode: true, name: true, clientName: true } },
          iou: { select: { id: true, iouNumber: true } },
          settlement: { select: { id: true, settlementNumber: true, status: true } },
          settlementExpenseItem: {
            include: { attachments: { where: { deletedAt: null } } },
          },
          employee: { select: { id: true, name: true, email: true } },
          decidedBy: { select: { id: true, name: true, email: true } },
          history: {
            orderBy: { createdAt: "desc" },
            include: { user: { select: { id: true, name: true } } },
          },
        },
      });

      if (!dynamicWorkflowOutcome) {
        dynamicWorkflowOutcome = await tx.approvalWorkflow.findFirst({
          where: {
            moduleKey: "additionalApprovals",
            operationKey: "ADDITIONAL_COST_APPROVAL",
            recordId: id,
          },
          orderBy: { cycleNumber: "desc" },
          include: WORKFLOW_DETAIL_INCLUDE,
        });
      }

      return {
        record: finalRecord,
        dynamicWorkflowOutcome,
        outcomeMessage,
      };
    });

    await logAuditEvent({
      userId: session.userId,
      action: `ADDITIONAL_COST_${updated.record!.status}`,
      resource: "additionalApprovals",
      resourceId: id,
      details: {
        requestNumber: updated.record!.requestNumber,
        jobCode: updated.record!.job?.jobCode,
        iouNumber: updated.record!.iou?.iouNumber,
        settlementNumber: updated.record!.settlement?.settlementNumber,
        approvedAdditionalAmount: Number(updated.record!.approvedAdditionalAmount),
        rejectedAdditionalAmount: Number(updated.record!.rejectedAdditionalAmount),
        reason: trimmedReason || null,
      },
      req,
    });

    return NextResponse.json({
      success: true,
      message:
        updated.outcomeMessage ||
        `Additional cost request ${updated.record!.requestNumber} marked as ${updated.record!.status.replace(/_/g, " ")}.`,
      data: {
        ...serializeAdditionalCostApproval(updated.record),
        dynamicApprovalWorkflow: updated.dynamicWorkflowOutcome
          ? serializeApprovalWorkflow(updated.dynamicWorkflowOutcome)
          : null,
      },
    });
  } catch (err: any) {
    console.error(`POST /api/additional-approvals/${id}/decision error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to process additional cost decision." },
      { status: err?.status || 500 }
    );
  }
}
