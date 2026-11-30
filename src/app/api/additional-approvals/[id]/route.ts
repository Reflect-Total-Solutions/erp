import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import {
  canUserAccessAdditionalApprovalRecord,
  serializeAdditionalCostApproval,
} from "@/lib/additional-approval-helpers";
import { WORKFLOW_DETAIL_INCLUDE, serializeApprovalWorkflow } from "@/lib/approval-engine";

// GET /api/additional-approvals/[id]
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canView = await checkSessionPermission(session, "additionalApprovals", "view");
  if (!canView) {
    return NextResponse.json({ success: false, error: "Forbidden." }, { status: 403 });
  }

  const { id } = await params;

  try {
    const db = getPrisma();
    const record = await db.additionalCostApproval.findUnique({
      where: { id },
      include: {
        job: { select: { id: true, jobCode: true, name: true, clientName: true, status: true } },
        iou: { select: { id: true, iouNumber: true, amountRequested: true, amountApproved: true, amountIssued: true } },
        settlement: { select: { id: true, settlementNumber: true, status: true, settlementDate: true } },
        settlementExpenseItem: {
          include: {
            attachments: { where: { deletedAt: null } },
          },
        },
        employee: { select: { id: true, name: true, email: true, jobTitle: true } },
        decidedBy: { select: { id: true, name: true, email: true } },
        history: {
          orderBy: { createdAt: "desc" },
          include: { user: { select: { id: true, name: true, email: true } } },
        },
      },
    });

    if (!record) {
      return NextResponse.json(
        { success: false, error: "Additional approval request not found." },
        { status: 404 }
      );
    }

    const canAccess = await canUserAccessAdditionalApprovalRecord(session, record);
    if (!canAccess) {
      return NextResponse.json(
        { success: false, error: "Forbidden: Request is outside your visibility scope." },
        { status: 403 }
      );
    }

    const dynWf = await db.approvalWorkflow.findFirst({
      where: {
        moduleKey: "additionalApprovals",
        operationKey: "ADDITIONAL_COST_APPROVAL",
        recordId: record.id,
      },
      orderBy: { cycleNumber: "desc" },
      include: WORKFLOW_DETAIL_INCLUDE,
    });

    return NextResponse.json({
      success: true,
      data: {
        ...serializeAdditionalCostApproval(record),
        dynamicApprovalWorkflow: dynWf ? serializeApprovalWorkflow(dynWf) : null,
      },
    });
  } catch (err: any) {
    console.error(`GET /api/additional-approvals/${id} error:`, err);
    return NextResponse.json(
      { success: false, error: "Failed to load additional cost approval." },
      { status: 500 }
    );
  }
}
