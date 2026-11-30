import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { approvalWorkflowStartSchema } from "@/lib/validations/approval-template";
import {
  getApprovalOperationDef,
} from "@/lib/approval-engine-registry";
import {
  WORKFLOW_DETAIL_INCLUDE,
  serializeApprovalWorkflow,
  startApprovalWorkflowTx,
} from "@/lib/approval-engine";

function enrichWorkflowPermissions(wf: any, userId: string, canApprovePerm: boolean, canRejectPerm: boolean) {
  const serialized = serializeApprovalWorkflow(wf);
  const pendingStage = serialized.stages.find((s: any) => s.status === "PENDING") || null;
  const assignedPending = pendingStage
    ? pendingStage.approvers.find((ap: any) => ap.userId === userId)
    : null;
  const canActOnPendingStage =
    serialized.status === "IN_PROGRESS" &&
    Boolean(assignedPending) &&
    !assignedPending.hasApproved &&
    !assignedPending.hasRejected;

  return {
    ...serialized,
    pendingStageOrder: pendingStage?.stageOrder ?? null,
    pendingStageName: pendingStage?.stageName ?? null,
    canCurrentUserApprove: canActOnPendingStage && canApprovePerm,
    canCurrentUserReject: canActOnPendingStage && canRejectPerm,
    isCurrentUserAssignedToPendingStage: Boolean(assignedPending),
  };
}

// GET /api/approval-workflows
export async function GET(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json(
        { success: false, error: "Unauthorized access. Please log in." },
        { status: 401 }
      );
    }

    const [canViewRequests, canViewTemplates, canApprovePerm, canRejectPerm] =
      await Promise.all([
        checkSessionPermission(session, "approvalStages", "viewRequests"),
        checkSessionPermission(session, "approvalStages", "view"),
        checkSessionPermission(session, "approvalStages", "approveAssignedStage"),
        checkSessionPermission(session, "approvalStages", "rejectAssignedStage"),
      ]);

    if (!canViewRequests && !canViewTemplates) {
      return NextResponse.json(
        { success: false, error: "Forbidden: Missing workflow view permission." },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(req.url);
    const tab = searchParams.get("tab") || "my-pending";
    const moduleKey = searchParams.get("moduleKey")?.trim() || undefined;
    const operationKey = searchParams.get("operationKey")?.trim() || undefined;
    const recordId = searchParams.get("recordId")?.trim() || undefined;
    const jobId = searchParams.get("jobId")?.trim() || undefined;
    const search = searchParams.get("search")?.trim() || undefined;
    const page = Math.max(1, Number(searchParams.get("page") || 1) || 1);
    const limit = Math.min(50, Math.max(1, Number(searchParams.get("limit") || 20) || 20));
    const skip = (page - 1) * limit;

    const baseWhere: any = {};
    if (moduleKey) baseWhere.moduleKey = moduleKey;
    if (operationKey) baseWhere.operationKey = operationKey;
    if (recordId) baseWhere.recordId = recordId;
    if (jobId) baseWhere.jobId = jobId;
    if (search) {
      baseWhere.OR = [
        { workflowNumber: { contains: search, mode: "insensitive" } },
        { recordReference: { contains: search, mode: "insensitive" } },
        { recordTitle: { contains: search, mode: "insensitive" } },
        { templateNameSnapshot: { contains: search, mode: "insensitive" } },
        { job: { jobCode: { contains: search, mode: "insensitive" } } },
        { job: { name: { contains: search, mode: "insensitive" } } },
      ];
    }

    const myPendingFilter = {
      status: "IN_PROGRESS" as const,
      stages: {
        some: {
          status: "PENDING" as const,
          approvers: {
            some: {
              userId: session.userId,
              hasApproved: false,
              hasRejected: false,
            },
          },
        },
      },
    };

    const myCompletedFilter = {
      stages: {
        some: {
          approvers: {
            some: {
              userId: session.userId,
              decision: { in: ["APPROVED", "REJECTED"] },
            },
          },
        },
      },
    };

    const tabWhere: any = { ...baseWhere };
    if (tab === "my-pending") {
      Object.assign(tabWhere, myPendingFilter);
    } else if (tab === "my-completed") {
      Object.assign(tabWhere, myCompletedFilter);
    } else if (tab === "rejected") {
      tabWhere.status = "REJECTED";
    } else if (tab === "completed") {
      tabWhere.status = "APPROVED";
    } else if (tab === "in-progress") {
      tabWhere.status = "IN_PROGRESS";
    }

    const [
      workflows,
      totalCount,
      myPendingCount,
      myCompletedCount,
      inProgressCount,
      completedCount,
      rejectedCount,
      allCount,
    ] = await Promise.all([
      prisma.approvalWorkflow.findMany({
        where: tabWhere,
        orderBy: [{ submittedAt: "desc" }, { createdAt: "desc" }],
        skip,
        take: limit,
        include: WORKFLOW_DETAIL_INCLUDE,
      }),
      prisma.approvalWorkflow.count({ where: tabWhere }),
      prisma.approvalWorkflow.count({ where: { ...baseWhere, ...myPendingFilter } }),
      prisma.approvalWorkflow.count({ where: { ...baseWhere, ...myCompletedFilter } }),
      prisma.approvalWorkflow.count({ where: { ...baseWhere, status: "IN_PROGRESS" } }),
      prisma.approvalWorkflow.count({ where: { ...baseWhere, status: "APPROVED" } }),
      prisma.approvalWorkflow.count({ where: { ...baseWhere, status: "REJECTED" } }),
      prisma.approvalWorkflow.count({ where: baseWhere }),
    ]);

    return NextResponse.json({
      success: true,
      data: workflows.map((w) =>
        enrichWorkflowPermissions(w, session.userId, canApprovePerm, canRejectPerm)
      ),
      pagination: {
        page,
        limit,
        totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / limit)),
      },
      summary: {
        myPendingCount,
        myCompletedCount,
        inProgressCount,
        completedCount,
        rejectedCount,
        allCount,
      },
    });
  } catch (error) {
    console.error("GET /api/approval-workflows error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to load approval workflows." },
      { status: 500 }
    );
  }
}

// POST /api/approval-workflows
export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json(
        { success: false, error: "Unauthorized access. Please log in." },
        { status: 401 }
      );
    }

    const canManage = await checkSessionPermission(
      session,
      "approvalStages",
      "manageWorkflows"
    );
    if (!canManage) {
      return NextResponse.json(
        { success: false, error: "Forbidden: Missing workflow initiation permission." },
        { status: 403 }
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

    const parsed = approvalWorkflowStartSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || "Validation failed.",
        },
        { status: 400 }
      );
    }

    const payload = parsed.data;
    if (!getApprovalOperationDef(payload.moduleKey, payload.operationKey)) {
      return NextResponse.json(
        { success: false, error: "Invalid moduleKey or operationKey." },
        { status: 400 }
      );
    }

    const workflow = await prisma.$transaction(async (tx) => {
      return startApprovalWorkflowTx(tx, {
        moduleKey: payload.moduleKey,
        operationKey: payload.operationKey,
        recordId: payload.recordId,
        recordReference: payload.recordReference,
        recordTitle: payload.recordTitle,
        recordLinkUrl: payload.recordLinkUrl,
        jobId: payload.jobId,
        submittedById: session.userId,
        preferredTemplateId: payload.preferredTemplateId,
      });
    });

    if (!workflow) {
      return NextResponse.json(
        {
          success: false,
          error: "No active approval template with stages requires approval for this operation.",
        },
        { status: 422 }
      );
    }

    await logAuditEvent({
      userId: session.userId,
      action: "START_APPROVAL_WORKFLOW",
      resource: "approvalStages",
      resourceId: workflow.id,
      details: {
        description: `Started approval workflow ${workflow.workflowNumber} for ${workflow.recordReference}.`,
        workflowNumber: workflow.workflowNumber,
        moduleKey: workflow.moduleKey,
        operationKey: workflow.operationKey,
        recordId: workflow.recordId,
      },
      req,
    });

    return NextResponse.json(
      {
        success: true,
        data: serializeApprovalWorkflow(workflow),
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/approval-workflows error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to start approval workflow." },
      { status: 500 }
    );
  }
}
