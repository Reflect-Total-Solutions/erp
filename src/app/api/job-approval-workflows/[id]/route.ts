import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { jobApprovalWorkflowUpdateSchema } from "@/lib/validations/job-approval";
import { serializeJobApprovalWorkflow } from "@/lib/job-approval-helpers";

// PATCH /api/job-approval-workflows/[id]
// Edits template stages for FUTURE jobs only. Existing JobApprovalStageInstance snapshots are untouched.
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canConfig = await checkSessionPermission(session, "jobApprovals", "configureStages");
  const canAssign = await checkSessionPermission(session, "jobApprovals", "assignApprovers");
  if (!canConfig && !canAssign) {
    return NextResponse.json({ success: false, error: "Forbidden." }, { status: 403 });
  }

  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = jobApprovalWorkflowUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Validation failed.", issues: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }

  try {
    const db = getPrisma();
    const existing = await db.jobApprovalWorkflow.findUnique({
      where: { id },
      include: { stages: true },
    });
    if (!existing) {
      return NextResponse.json({ success: false, error: "Workflow not found." }, { status: 404 });
    }

    const nextStageCount = parsed.data.stageCount ?? existing.stageCount;
    if (parsed.data.stages && parsed.data.stages.length !== nextStageCount) {
      return NextResponse.json(
        {
          success: false,
          error: `Provided stages (${parsed.data.stages.length}) must match stageCount (${nextStageCount}).`,
        },
        { status: 422 }
      );
    }

    if (parsed.data.stages) {
      const userIdsToVerify = Array.from(
        new Set(
          parsed.data.stages
            .flatMap((s) => [s.assignedApproverId, s.substituteApproverId])
            .filter(Boolean) as string[]
        )
      );
      if (userIdsToVerify.length > 0) {
        const validUsers = await db.user.findMany({
          where: { id: { in: userIdsToVerify }, deletedAt: null, isActive: true },
          select: { id: true },
        });
        if (validUsers.length !== userIdsToVerify.length) {
          return NextResponse.json(
            { success: false, error: "One or more selected approvers are invalid or inactive." },
            { status: 422 }
          );
        }
      }
    }

    const updated = await db.$transaction(async (tx) => {
      if (parsed.data.isDefault) {
        await tx.jobApprovalWorkflow.updateMany({
          where: { id: { not: id }, isDefault: true },
          data: { isDefault: false },
        });
      }

      if (parsed.data.stages) {
        await tx.jobApprovalWorkflowStage.deleteMany({ where: { workflowId: id } });
        await tx.jobApprovalWorkflowStage.createMany({
          data: parsed.data.stages
            .slice()
            .sort((a, b) => a.stageNumber - b.stageNumber)
            .map((s) => ({
              workflowId: id,
              stageNumber: s.stageNumber,
              stageName: s.stageName,
              assignedApproverId: s.assignedApproverId || null,
              substituteApproverId: s.substituteApproverId || null,
              isRequired: s.isRequired ?? true,
            })),
        });
      }

      return tx.jobApprovalWorkflow.update({
        where: { id },
        data: {
          name: parsed.data.name ?? existing.name,
          description:
            parsed.data.description !== undefined ? parsed.data.description : existing.description,
          stageCount: nextStageCount,
          isDefault: parsed.data.isDefault ?? existing.isDefault,
          isActive: parsed.data.isActive ?? existing.isActive,
          updatedById: session.userId,
        },
        include: {
          createdBy: { select: { id: true, name: true } },
          _count: { select: { jobs: true } },
          stages: {
            orderBy: { stageNumber: "asc" },
            include: {
              assignedApprover: { select: { id: true, name: true, email: true } },
              substituteApprover: { select: { id: true, name: true, email: true } },
            },
          },
        },
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action: "UPDATE_JOB_APPROVAL_WORKFLOW",
      resource: "jobApprovals",
      resourceId: id,
      details: {
        name: updated.name,
        stageCount: updated.stageCount,
        isDefault: updated.isDefault,
        isActive: updated.isActive,
      },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `Workflow "${updated.name}" updated. Changes apply to new Jobs and future resubmissions only.`,
      data: serializeJobApprovalWorkflow(updated),
    });
  } catch (err: any) {
    console.error(`PATCH /api/job-approval-workflows/${id} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to update Job approval workflow." },
      { status: 500 }
    );
  }
}

// DELETE /api/job-approval-workflows/[id]
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canConfig = await checkSessionPermission(session, "jobApprovals", "configureStages");
  if (!canConfig) {
    return NextResponse.json({ success: false, error: "Forbidden." }, { status: 403 });
  }

  const { id } = await params;

  try {
    const db = getPrisma();
    const existing = await db.jobApprovalWorkflow.findUnique({
      where: { id },
      include: { _count: { select: { jobs: true } } },
    });
    if (!existing) {
      return NextResponse.json({ success: false, error: "Workflow not found." }, { status: 404 });
    }
    if (existing.isDefault) {
      return NextResponse.json(
        { success: false, error: "Cannot delete the active default workflow. Set another workflow as default first." },
        { status: 422 }
      );
    }

    if ((existing._count?.jobs || 0) > 0) {
      // Soft deactivate instead of destroying FK references on existing jobs
      await db.jobApprovalWorkflow.update({
        where: { id },
        data: { isActive: false, updatedById: session.userId },
      });
      await logAuditEvent({
        userId: session.userId,
        action: "DEACTIVATE_JOB_APPROVAL_WORKFLOW",
        resource: "jobApprovals",
        resourceId: id,
        details: { name: existing.name, linkedJobsCount: existing._count.jobs },
        req,
      });
      return NextResponse.json({
        success: true,
        message: `Workflow "${existing.name}" has historical Jobs and was deactivated instead of deleted.`,
      });
    }

    await db.jobApprovalWorkflow.delete({ where: { id } });
    await logAuditEvent({
      userId: session.userId,
      action: "DELETE_JOB_APPROVAL_WORKFLOW",
      resource: "jobApprovals",
      resourceId: id,
      details: { name: existing.name },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `Workflow "${existing.name}" deleted.`,
    });
  } catch (err: any) {
    console.error(`DELETE /api/job-approval-workflows/${id} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to delete workflow." },
      { status: 500 }
    );
  }
}
