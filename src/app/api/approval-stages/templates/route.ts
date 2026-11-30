import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { approvalTemplateCreateSchema } from "@/lib/validations/approval-template";
import {
  ERP_APPROVAL_OPERATIONS,
  getApprovalOperationDef,
} from "@/lib/approval-engine-registry";
import {
  APPROVAL_TEMPLATE_INCLUDE,
  serializeApprovalTemplate,
} from "@/lib/approval-engine";

// GET /api/approval-stages/templates
export async function GET(req: NextRequest) {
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
        { success: false, error: "Forbidden: Missing approval stages view permission." },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(req.url);
    const moduleKey = searchParams.get("moduleKey")?.trim() || undefined;
    const operationKey = searchParams.get("operationKey")?.trim() || undefined;
    const includeInactive = searchParams.get("includeInactive") !== "false";

    const where: any = {};
    if (moduleKey) where.moduleKey = moduleKey;
    if (operationKey) where.operationKey = operationKey;
    if (!includeInactive) where.isActive = true;

    const [templates, activeUsers, inProgressByTemplate] = await Promise.all([
      prisma.approvalTemplate.findMany({
        where,
        orderBy: [
          { moduleKey: "asc" },
          { operationKey: "asc" },
          { isDefault: "desc" },
          { updatedAt: "desc" },
        ],
        include: APPROVAL_TEMPLATE_INCLUDE,
      }),
      prisma.user.findMany({
        where: { isActive: true, deletedAt: null },
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          email: true,
          jobTitle: true,
          roles: {
            include: { role: { select: { id: true, name: true } } },
          },
        },
      }),
      prisma.approvalWorkflow.groupBy({
        by: ["templateId"],
        where: { status: "IN_PROGRESS", templateId: { not: null } },
        _count: { _all: true },
      }),
    ]);

    const activeCountMap = new Map<string, number>();
    for (const row of inProgressByTemplate) {
      if (row.templateId) {
        activeCountMap.set(row.templateId, row._count._all);
      }
    }

    return NextResponse.json({
      success: true,
      data: {
        templates: templates.map((t) => ({
          ...serializeApprovalTemplate(t),
          activeWorkflowCount: activeCountMap.get(t.id) || 0,
        })),
        operations: ERP_APPROVAL_OPERATIONS,
        users: activeUsers.map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          jobTitle: u.jobTitle || null,
          roleName: u.roles?.[0]?.role?.name || "Employee",
        })),
      },
    });
  } catch (error) {
    console.error("GET /api/approval-stages/templates error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to load approval templates." },
      { status: 500 }
    );
  }
}

// POST /api/approval-stages/templates
export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json(
        { success: false, error: "Unauthorized access. Please log in." },
        { status: 401 }
      );
    }

    const canCreate = await checkSessionPermission(
      session,
      "approvalStages",
      "createTemplate"
    );
    if (!canCreate) {
      return NextResponse.json(
        {
          success: false,
          error: "Forbidden: You do not have permission to create approval templates.",
        },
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

    const parsed = approvalTemplateCreateSchema.safeParse(rawBody);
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
    const opDef = getApprovalOperationDef(payload.moduleKey, payload.operationKey);
    if (!opDef) {
      return NextResponse.json(
        {
          success: false,
          error: `Unsupported ERP approval operation (${payload.moduleKey} / ${payload.operationKey}).`,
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

    const normalizedStages = payload.stages
      .slice()
      .sort((a, b) => a.stageOrder - b.stageOrder)
      .map((st, idx) => ({
        stageOrder: idx + 1,
        stageName: st.stageName.trim(),
        description: st.description?.trim() || null,
        approvalRule: st.approvalRule,
        isActive: st.isActive,
        approverUserIds: Array.from(new Set(st.approverUserIds)),
      }));

    const created = await prisma.$transaction(async (tx) => {
      if (payload.isDefault) {
        await tx.approvalTemplate.updateMany({
          where: {
            moduleKey: payload.moduleKey,
            operationKey: payload.operationKey,
            isDefault: true,
          },
          data: { isDefault: false },
        });
      }

      return tx.approvalTemplate.create({
        data: {
          name: payload.name.trim(),
          moduleKey: payload.moduleKey,
          operationKey: payload.operationKey,
          description: payload.description?.trim() || null,
          isActive: payload.isActive,
          isDefault: payload.isDefault,
          requireApproval: payload.requireApproval,
          createdById: session.userId,
          updatedById: session.userId,
          stages: {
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
          },
        },
        include: APPROVAL_TEMPLATE_INCLUDE,
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action: "CREATE_APPROVAL_TEMPLATE",
      resource: "approvalStages",
      resourceId: created.id,
      details: {
        description: `Created approval template "${created.name}" (${created.moduleKey}/${created.operationKey}) with ${normalizedStages.length} stage(s).`,
        id: created.id,
        name: created.name,
        moduleKey: created.moduleKey,
        operationKey: created.operationKey,
        stageCount: normalizedStages.length,
        isDefault: created.isDefault,
        requireApproval: created.requireApproval,
      },
      req,
    });

    return NextResponse.json(
      {
        success: true,
        data: serializeApprovalTemplate(created),
        message: "Approval template created successfully.",
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("POST /api/approval-stages/templates error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create approval template." },
      { status: 500 }
    );
  }
}
