import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { approvalTemplateUpdateSchema } from "@/lib/validations/approval-template";
import { getApprovalOperationDef } from "@/lib/approval-engine-registry";
import {
  APPROVAL_TEMPLATE_INCLUDE,
  serializeApprovalTemplate,
} from "@/lib/approval-engine";

// GET /api/approval-stages/templates/[id]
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

    const canView = await checkSessionPermission(session, "approvalStages", "view");
    if (!canView) {
      return NextResponse.json(
        { success: false, error: "Forbidden." },
        { status: 403 }
      );
    }

    const { id } = await params;
    const template = await prisma.approvalTemplate.findUnique({
      where: { id },
      include: APPROVAL_TEMPLATE_INCLUDE,
    });

    if (!template) {
      return NextResponse.json(
        { success: false, error: "Approval template not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: serializeApprovalTemplate(template),
    });
  } catch (error) {
    console.error("GET /api/approval-stages/templates/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to fetch approval template." },
      { status: 500 }
    );
  }
}

// PATCH /api/approval-stages/templates/[id]
// Edits future template configuration only; never mutates existing workflow snapshots.
export async function PATCH(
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

    const [canEdit, canManageStages] = await Promise.all([
      checkSessionPermission(session, "approvalStages", "editTemplate"),
      checkSessionPermission(session, "approvalStages", "manageStages"),
    ]);
    if (!canEdit && !canManageStages) {
      return NextResponse.json(
        {
          success: false,
          error: "Forbidden: You do not have permission to modify approval templates.",
        },
        { status: 403 }
      );
    }

    const { id } = await params;
    const existing = await prisma.approvalTemplate.findUnique({
      where: { id },
      include: APPROVAL_TEMPLATE_INCLUDE,
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Approval template not found." },
        { status: 404 }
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

    const parsed = approvalTemplateUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || "Validation failed.",
          issues: parsed.error.issues,
        },
        { status: 400 }
      );
    }

    const payload = parsed.data;
    const targetModuleKey = payload.moduleKey ?? existing.moduleKey;
    const targetOperationKey = payload.operationKey ?? existing.operationKey;
    if (!getApprovalOperationDef(targetModuleKey, targetOperationKey)) {
      return NextResponse.json(
        {
          success: false,
          error: `Unsupported ERP approval operation (${targetModuleKey} / ${targetOperationKey}).`,
        },
        { status: 400 }
      );
    }

    const targetIsActive = payload.isActive ?? existing.isActive;
    const targetRequireApproval = payload.requireApproval ?? existing.requireApproval;

    if (payload.stages) {
      const activeStages = payload.stages.filter((s) => s.isActive !== false);
      if (targetRequireApproval && targetIsActive && activeStages.length === 0) {
        return NextResponse.json(
          {
            success: false,
            error: "At least one active stage with assigned approvers is required when approval is enabled.",
          },
          { status: 400 }
        );
      }

      const uniqueUserIds = Array.from(
        new Set(payload.stages.flatMap((s) => s.approverUserIds || []))
      );
      const validUsers = uniqueUserIds.length
        ? await prisma.user.findMany({
            where: { id: { in: uniqueUserIds }, isActive: true, deletedAt: null },
            select: { id: true },
          })
        : [];
      const validSet = new Set(validUsers.map((u) => u.id));
      const missingUserIds = uniqueUserIds.filter((uid) => !validSet.has(uid));
      if (missingUserIds.length > 0) {
        return NextResponse.json(
          {
            success: false,
            error: "One or more selected approvers are inactive or do not exist.",
          },
          { status: 400 }
        );
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (payload.isDefault) {
        await tx.approvalTemplate.updateMany({
          where: {
            id: { not: existing.id },
            moduleKey: targetModuleKey,
            operationKey: targetOperationKey,
            isDefault: true,
          },
          data: { isDefault: false },
        });
      }

      if (payload.stages) {
        await tx.approvalTemplateStage.deleteMany({
          where: { templateId: existing.id },
        });
      }

      const normalizedStages = payload.stages
        ? payload.stages
            .slice()
            .sort((a, b) => a.stageOrder - b.stageOrder)
            .map((st, idx) => ({
              stageOrder: idx + 1,
              stageName: st.stageName.trim(),
              description: st.description?.trim() || null,
              approvalRule: st.approvalRule,
              isActive: st.isActive,
              approverUserIds: Array.from(new Set(st.approverUserIds)),
            }))
        : null;

      return tx.approvalTemplate.update({
        where: { id: existing.id },
        data: {
          name: payload.name !== undefined ? payload.name.trim() : undefined,
          moduleKey: payload.moduleKey,
          operationKey: payload.operationKey,
          description:
            payload.description !== undefined
              ? payload.description?.trim() || null
              : undefined,
          isActive: payload.isActive,
          isDefault: payload.isDefault,
          requireApproval: payload.requireApproval,
          updatedById: session.userId,
          stages: normalizedStages
            ? {
                create: normalizedStages.map((st) => ({
                  stageOrder: st.stageOrder,
                  stageName: st.stageName,
                  description: st.description,
                  approvalRule: st.approvalRule,
                  isActive: st.isActive,
                  approvers: {
                    create: st.approverUserIds.map((uid) => ({
                      userId: uid,
                      isRequired: true,
                    })),
                  },
                })),
              }
            : undefined,
        },
        include: APPROVAL_TEMPLATE_INCLUDE,
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action: "UPDATE_APPROVAL_TEMPLATE",
      resource: "approvalStages",
      resourceId: updated.id,
      details: {
        description: `Updated approval template "${updated.name}" (${updated.moduleKey}/${updated.operationKey}).`,
        previousData: {
          name: existing.name,
          isActive: existing.isActive,
          isDefault: existing.isDefault,
          requireApproval: existing.requireApproval,
          stageCount: existing.stages.length,
        },
        newData: {
          name: updated.name,
          isActive: updated.isActive,
          isDefault: updated.isDefault,
          requireApproval: updated.requireApproval,
          stageCount: updated.stages.length,
        },
      },
      req,
    });

    return NextResponse.json({
      success: true,
      data: serializeApprovalTemplate(updated),
      message: "Approval template updated cleanly. Existing active workflows retain their snapshots.",
    });
  } catch (error) {
    console.error("PATCH /api/approval-stages/templates/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to update approval template." },
      { status: 500 }
    );
  }
}

// DELETE /api/approval-stages/templates/[id]
export async function DELETE(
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

    const canEdit = await checkSessionPermission(session, "approvalStages", "editTemplate");
    if (!canEdit) {
      return NextResponse.json(
        { success: false, error: "Forbidden." },
        { status: 403 }
      );
    }

    const { id } = await params;
    const existing = await prisma.approvalTemplate.findUnique({
      where: { id },
      include: { _count: { select: { workflows: true } } },
    });

    if (!existing) {
      return NextResponse.json(
        { success: false, error: "Approval template not found." },
        { status: 404 }
      );
    }

    if (existing._count.workflows > 0) {
      const deactivated = await prisma.approvalTemplate.update({
        where: { id },
        data: {
          isActive: false,
          isDefault: false,
          requireApproval: false,
          updatedById: session.userId,
        },
        include: APPROVAL_TEMPLATE_INCLUDE,
      });

      await logAuditEvent({
        userId: session.userId,
        action: "DEACTIVATE_APPROVAL_TEMPLATE",
        resource: "approvalStages",
        resourceId: id,
        details: {
          description: `Deactivated template "${existing.name}" because ${existing._count.workflows} workflow(s) reference it.`,
        },
        req,
      });

      return NextResponse.json({
        success: true,
        deactivated: true,
        data: serializeApprovalTemplate(deactivated),
        message: "Template has historical workflows and was deactivated to preserve audit history.",
      });
    }

    await prisma.approvalTemplate.delete({ where: { id } });

    await logAuditEvent({
      userId: session.userId,
      action: "DELETE_APPROVAL_TEMPLATE",
      resource: "approvalStages",
      resourceId: id,
      details: {
        description: `Deleted unused approval template "${existing.name}".`,
      },
      req,
    });

    return NextResponse.json({
      success: true,
      deactivated: false,
      message: "Approval template deleted.",
    });
  } catch (error) {
    console.error("DELETE /api/approval-stages/templates/[id] error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to delete approval template." },
      { status: 500 }
    );
  }
}
