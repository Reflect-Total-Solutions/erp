import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { buildRecordVisibilityFilter, canUserAccessRecord } from "@/lib/data-visibility";
import { isJobEligibleForIou, IOU_ELIGIBLE_JOB_STATUSES } from "@/lib/iou-calculations";
import { getJobCostItemsWithSettlementStatus } from "@/lib/iou-helpers";

// GET /api/ious/meta?jobId=...
// Provides eligible Jobs & active Employees, or when jobId is provided, returns that
// Job's existing categories and individual cost components without modifying quotation data.
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const [canViewIous, canCreateIou, canEditIou, canViewSettlements] = await Promise.all([
    checkSessionPermission(session, "ious", "view"),
    checkSessionPermission(session, "ious", "create"),
    checkSessionPermission(session, "ious", "edit"),
    checkSessionPermission(session, "iouSettlements", "view"),
  ]);

  if (!canViewIous && !canCreateIou && !canEditIou && !canViewSettlements) {
    return NextResponse.json(
      { success: false, error: "Forbidden: Access required for IOU metadata." },
      { status: 403 }
    );
  }

  try {
    const db = getPrisma();
    const { searchParams } = new URL(req.url);
    const requestedJobId = searchParams.get("jobId")?.trim();

    if (requestedJobId) {
      const targetJob = await db.job.findUnique({
        where: { id: requestedJobId },
        select: {
          id: true,
          status: true,
          deletedAt: true,
          submittedById: true,
        },
      });

      if (!targetJob || targetJob.deletedAt) {
        return NextResponse.json(
          { success: false, error: "Selected Job was not found." },
          { status: 404 }
        );
      }

      if (!isJobEligibleForIou(targetJob.status, targetJob.deletedAt)) {
        return NextResponse.json(
          {
            success: false,
            error: `Only Approved / Active Jobs are eligible for IOU component loading (current status: ${targetJob.status}).`,
          },
          { status: 422 }
        );
      }

      const jobVis = await canUserAccessRecord(session, "jobs", targetJob.submittedById, "view");
      if (!jobVis.allowed && !canViewIous && !canCreateIou) {
        return NextResponse.json(
          { success: false, error: jobVis.reason || "Forbidden: You cannot access this Job." },
          { status: 403 }
        );
      }

      const jobComponents = await getJobCostItemsWithSettlementStatus(requestedJobId, null, db);
      if (!jobComponents) {
        return NextResponse.json(
          { success: false, error: "Unable to load components for selected Job." },
          { status: 404 }
        );
      }

      return NextResponse.json({
        success: true,
        jobComponents: {
          job: jobComponents.job,
          categories: jobComponents.categories,
        },
      });
    }

    const { filter: jobVisFilter } = await buildRecordVisibilityFilter(
      session,
      "jobs",
      "submittedById"
    );

    const jobWhere: any = {
      deletedAt: null,
      status: { in: IOU_ELIGIBLE_JOB_STATUSES },
      ...(jobVisFilter.submittedById
        ? { submittedById: jobVisFilter.submittedById }
        : jobVisFilter.OR
        ? { OR: jobVisFilter.OR }
        : {}),
    };

    const [jobs, users] = await Promise.all([
      db.job.findMany({
        where: jobWhere,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          jobCode: true,
          name: true,
          clientName: true,
          status: true,
          date: true,
        },
      }),
      db.user.findMany({
        where: { deletedAt: null, isActive: true },
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          email: true,
          department: true,
          jobTitle: true,
          roles: {
            select: {
              role: { select: { name: true } },
            },
          },
        },
      }),
    ]);

    return NextResponse.json({
      success: true,
      jobs,
      users: users.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        department: u.department || null,
        jobTitle: u.jobTitle || null,
        role: u.roles?.[0]?.role?.name || "employee",
      })),
    });
  } catch (err: any) {
    console.error("GET /api/ious/meta error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to load IOU metadata." },
      { status: 500 }
    );
  }
}
