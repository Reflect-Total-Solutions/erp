import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { jobApprovalWorkflowCreateSchema } from "@/lib/validations/job-approval";
import { serializeJobApprovalWorkflow } from "@/lib/job-approval-helpers";

// GET /api/job-approval-workflows
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canView =
    (await checkSessionPermission(session, "jobApprovals", "view")) ||
    (await checkSessionPermission(session, "jobs", "create")) ||
    (await checkSessionPermission(session, "approvals", "view"));
  if (!canView) {
    return NextResponse.json({ success: false, error: "Forbidden." }, { status: 403 });
  }

  try {
    const db = getPrisma();
    const activeOnly = req.nextUrl.searchParams.get("activeOnly") === "true";

    const workflows = await db.jobApprovalWorkflow.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: [{ isDefault: "desc" }, { stageCount: "asc" }, { createdAt: "asc" }],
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

    const includeUsers = req.nextUrl.searchParams.get("includeUsers") === "true";
    const availableApprovers = includeUsers
      ? await db.user.findMany({
          where: { deletedAt: null, isActive: true },
          orderBy: { name: "asc" },
          select: {
            id: true,
            name: true,
            email: true,
            jobTitle: true,
            roles: { include: { role: { select: { name: true } } } },
          },
        })
      : [];

    return NextResponse.json({
      success: true,
      data: workflows.map(serializeJobApprovalWorkflow),
      availableApprovers: availableApprovers.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        jobTitle: u.jobTitle || null,
        role: u.roles?.[0]?.role?.name || "User",
      })),
    });
  } catch (err: any) {
    console.error("GET /api/job-approval-workflows error:", err);
    return NextResponse.json(
      { success: false, error: "Failed to load Job approval workflows." },
      { status: 500 }
    );
  }
}

// POST /api/job-approval-workflows
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canConfig = await checkSessionPermission(session, "jobApprovals", "configureStages");
  if (!canConfig) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to configure Job approval stages." },
      { status: 403 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = jobApprovalWorkflowCreateSchema.safeParse(body);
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

  const { name, description, stageCount, isDefault, isActive, stages } = parsed.data;

  try {
    const db = getPrisma();

    // Verify all referenced approver/substitute user IDs exist and are active
    const userIdsToVerify = Array.from(
      new Set(
        stages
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
          { success: false, error: "One or more selected approver accounts are invalid or inactive." },
          { status: 422 }
        );
      }
    }

    const created = await db.$transaction(async (tx) => {
      if (isDefault) {
        await tx.jobApprovalWorkflow.updateMany({
          where: { isDefault: true },
          data: { isDefault: false },
        });
      }

      return tx.jobApprovalWorkflow.create({
        data: {
          name,
          description: description || null,
          stageCount,
          isDefault,
          isActive,
          createdById: session.userId,
          updatedById: session.userId,
          stages: {
            create: stages
              .slice()
              .sort((a, b) => a.stageNumber - b.stageNumber)
              .map((s) => ({
                stageNumber: s.stageNumber,
                stageName: s.stageName,
                assignedApproverId: s.assignedApproverId || null,
                substituteApproverId: s.substituteApproverId || null,
                isRequired: s.isRequired ?? true,
              })),
          },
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
      action: "CREATE_JOB_APPROVAL_WORKFLOW",
      resource: "jobApprovals",
      resourceId: created.id,
      details: { name: created.name, stageCount: created.stageCount, isDefault: created.isDefault },
      req,
    });

    return NextResponse.json(
      {
        success: true,
        message: `Approval workflow "${created.name}" (${created.stageCount} stages) created.`,
        data: serializeJobApprovalWorkflow(created),
      },
      { status: 201 }
    );
  } catch (err: any) {
    console.error("POST /api/job-approval-workflows error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to create Job approval workflow." },
      { status: 500 }
    );
  }
}
