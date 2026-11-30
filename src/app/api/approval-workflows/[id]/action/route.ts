import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { approvalWorkflowActionSchema } from "@/lib/validations/approval-template";
import {
  executeApprovalWorkflowActionTx,
  serializeApprovalWorkflow,
} from "@/lib/approval-engine";

// POST /api/approval-workflows/[id]/action
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json(
        { success: false, error: "Unauthorized access. Please log in." },
        { status: 401 }
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const parsed = approvalWorkflowActionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || "Invalid approval action payload.",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const { action, comment, expectedStageOrder } = parsed.data;

    if (action === "APPROVE") {
      const allowed = await checkSessionPermission(
        session,
        "approvalStages",
        "approveAssignedStage"
      );
      if (!allowed) {
        return NextResponse.json(
          {
            success: false,
            error: "Forbidden: Missing permission to approve assigned workflow stages.",
          },
          { status: 403 }
        );
      }
    } else if (action === "REJECT") {
      const allowed = await checkSessionPermission(
        session,
        "approvalStages",
        "rejectAssignedStage"
      );
      if (!allowed) {
        return NextResponse.json(
          {
            success: false,
            error: "Forbidden: Missing permission to reject assigned workflow stages.",
          },
          { status: 403 }
        );
      }
    } else {
      const canComment =
        (await checkSessionPermission(session, "approvalStages", "viewRequests")) ||
        (await checkSessionPermission(session, "approvalStages", "approveAssignedStage")) ||
        (await checkSessionPermission(session, "approvalStages", "view"));
      if (!canComment) {
        return NextResponse.json(
          { success: false, error: "Forbidden." },
          { status: 403 }
        );
      }
    }

    const { id } = await params;

    const result = await prisma.$transaction(async (tx) => {
      return executeApprovalWorkflowActionTx(tx, {
        workflowId: id,
        actorUserId: session.userId,
        action,
        comment,
        expectedStageOrder,
        syncBusinessRecord: true,
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action: `WORKFLOW_${action}`,
      resource: "approvalStages",
      resourceId: id,
      details: {
        description: `${result.workflow.workflowNumber} (${result.workflow.recordReference}): ${result.message}`,
        action,
        workflowStatus: result.workflow.status,
        currentStageOrder: result.workflow.currentStageOrder,
        stageCompleted: result.stageCompleted,
        workflowCompleted: result.workflowCompleted,
      },
      req,
    });

    const serialized = serializeApprovalWorkflow(result.workflow);
    const pendingStage =
      serialized.stages.find((s: any) => s.status === "PENDING") || null;
    const assignedPending = pendingStage
      ? pendingStage.approvers.find((ap: any) => ap.userId === session.userId)
      : null;

    return NextResponse.json({
      success: true,
      message: result.message,
      stageCompleted: result.stageCompleted,
      workflowCompleted: result.workflowCompleted,
      rejected: result.rejected,
      data: {
        ...serialized,
        pendingStageOrder: pendingStage?.stageOrder ?? null,
        pendingStageName: pendingStage?.stageName ?? null,
        canCurrentUserApprove:
          serialized.status === "IN_PROGRESS" &&
          Boolean(assignedPending) &&
          !assignedPending.hasApproved &&
          !assignedPending.hasRejected,
        canCurrentUserReject:
          serialized.status === "IN_PROGRESS" &&
          Boolean(assignedPending) &&
          !assignedPending.hasApproved &&
          !assignedPending.hasRejected,
        isCurrentUserAssignedToPendingStage: Boolean(assignedPending),
      },
    });
  } catch (error: any) {
    const status = typeof error?.status === "number" ? error.status : 500;
    if (status >= 500) {
      console.error("POST /api/approval-workflows/[id]/action error:", error);
    }
    return NextResponse.json(
      {
        success: false,
        error: error?.message || "Failed to execute workflow action.",
      },
      { status }
    );
  }
}
