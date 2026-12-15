import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { canUserAccessSettlementRecord } from "@/lib/iou-helpers";
import { buildIouSettlementItemSelect, getDbSchemaCapabilities } from "@/lib/db-schema-compat";

// GET /api/iou-settlements/[id]/items/[itemId]/history
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; itemId: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const { id: settlementId, itemId } = await params;

  try {
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);

    const settlement = await (db.iouSettlement as any).findFirst({
      where: { id: settlementId, deletedAt: null },
      select: {
        id: true,
        settlementNumber: true,
        employeeId: true,
        createdById: true,
        status: true,
        iou: { select: { requestedById: true } },
      },
    });
    if (!settlement) {
      return NextResponse.json({ success: false, error: "Settlement not found." }, { status: 404 });
    }

    const vis = await canUserAccessSettlementRecord(session, settlement, "view");
    if (!vis.allowed) {
      return NextResponse.json(
        { success: false, error: vis.reason || "Forbidden." },
        { status: 403 }
      );
    }

    const item = await (db.iouSettlementExpenseItem as any).findFirst({
      where: { id: itemId, settlementId },
      select: buildIouSettlementItemSelect(caps, {
        approvedBy: { select: { id: true, name: true } },
        rejectedBy: { select: { id: true, name: true } },
        decidedBy: { select: { id: true, name: true } },
        ...(caps.hasItemLevelApprovals
          ? {
              approvalHistories: {
                orderBy: { createdAt: "desc" },
                include: { approverUser: { select: { id: true, name: true, email: true } } },
              },
            }
          : {}),
      }),
    });

    if (!item) {
      return NextResponse.json(
        { success: false, error: "Expense item not found on this settlement." },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: {
        settlementId,
        settlementNumber: settlement.settlementNumber,
        settlementStatus: settlement.status,
        itemId: item.id,
        rowNumber: item.rowNumber,
        componentName: item.componentName,
        amount: Number(item.amount || 0),
        approvalStatus: item.approvalStatus || "PENDING",
        approverComment: item.approverComment || null,
        approvedByName: item.approvedBy?.name || null,
        approvedAt: item.approvedAt ? new Date(item.approvedAt).toISOString() : null,
        rejectedByName: item.rejectedBy?.name || null,
        rejectedAt: item.rejectedAt ? new Date(item.rejectedAt).toISOString() : null,
        decidedByName: item.decidedBy?.name || null,
        decidedAt: item.decidedAt ? new Date(item.decidedAt).toISOString() : null,
        histories: (item.approvalHistories || []).map((h: any) => ({
          id: h.id,
          settlementId: h.settlementId,
          expenseItemId: h.expenseItemId,
          workflowId: h.workflowId || null,
          workflowStageOrder: h.workflowStageOrder ?? null,
          workflowStageName: h.workflowStageName || null,
          approverUserId: h.approverUserId || null,
          approverName: h.approverUser?.name || h.approverNameSnapshot,
          decision: h.decision,
          comment: h.comment || null,
          previousStatus: h.previousStatus,
          newStatus: h.newStatus,
          createdAt: h.createdAt ? new Date(h.createdAt).toISOString() : "",
        })),
      },
    });
  } catch (err: any) {
    console.error(`GET /api/iou-settlements/${settlementId}/items/${itemId}/history error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to load expense item history." },
      { status: 500 }
    );
  }
}
