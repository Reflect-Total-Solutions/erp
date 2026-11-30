import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { getApprovalOperationDef } from "@/lib/approval-engine-registry";
import {
  WORKFLOW_DETAIL_INCLUDE,
  serializeApprovalWorkflow,
} from "@/lib/approval-engine";

// GET /api/approval-workflows/[id]
export async function GET(
  _req: NextRequest,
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

    const { id } = await params;
    const workflow = await prisma.approvalWorkflow.findUnique({
      where: { id },
      include: WORKFLOW_DETAIL_INCLUDE,
    });

    if (!workflow) {
      return NextResponse.json(
        { success: false, error: "Approval workflow not found." },
        { status: 404 }
      );
    }

    const [
      canViewRequests,
      canViewHistory,
      canViewTemplates,
      canApprovePerm,
      canRejectPerm,
    ] = await Promise.all([
      checkSessionPermission(session, "approvalStages", "viewRequests"),
      checkSessionPermission(session, "approvalStages", "viewHistory"),
      checkSessionPermission(session, "approvalStages", "view"),
      checkSessionPermission(session, "approvalStages", "approveAssignedStage"),
      checkSessionPermission(session, "approvalStages", "rejectAssignedStage"),
    ]);

    const isParticipant =
      workflow.submittedById === session.userId ||
      workflow.stages.some((s) =>
        s.approvers.some((a) => a.userId === session.userId)
      );

    if (!canViewRequests && !canViewHistory && !canViewTemplates && !isParticipant) {
      return NextResponse.json(
        { success: false, error: "Forbidden." },
        { status: 403 }
      );
    }

    const serialized = serializeApprovalWorkflow(workflow);
    const pendingStage =
      serialized.stages.find((s: any) => s.status === "PENDING") || null;
    const assignedPending = pendingStage
      ? pendingStage.approvers.find((ap: any) => ap.userId === session.userId)
      : null;
    const canActOnPending =
      serialized.status === "IN_PROGRESS" &&
      Boolean(assignedPending) &&
      !assignedPending.hasApproved &&
      !assignedPending.hasRejected;

    return NextResponse.json({
      success: true,
      data: {
        ...serialized,
        operation: getApprovalOperationDef(workflow.moduleKey, workflow.operationKey) || null,
        pendingStageOrder: pendingStage?.stageOrder ?? null,
        pendingStageName: pendingStage?.stageName ?? null,
        canCurrentUserApprove: canActOnPending && canApprovePerm,
        canCurrentUserReject: canActOnPending && canRejectPerm,
        isCurrentUserAssignedToPendingStage: Boolean(assignedPending),
      },
    });
  } catch (error) {
    console.error("GET /api/approval-workflows/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch approval workflow." },
      { status: 500 }
    );
  }
}
