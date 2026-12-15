import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { canUserAccessSettlementRecord, serializeIouSettlement } from "@/lib/iou-helpers";
import { computeSettlementItemApprovalSummary } from "@/lib/iou-calculations";
import { getDbSchemaCapabilities } from "@/lib/db-schema-compat";
import { buildFullIouSettlementDetailSelect } from "@/lib/iou-settlement-item-approvals";

// GET /api/iou-settlements/[id]/item-approvals
// Returns settlement-level approved/rejected/pending totals, per-item approval state,
// and complete individual expense approval histories.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const { id } = await params;

  try {
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);
    const settlement = await (db.iouSettlement as any).findFirst({
      where: { id, deletedAt: null },
      select: buildFullIouSettlementDetailSelect(caps),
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

    const serialized = serializeIouSettlement(settlement);
    const stUpper = String(settlement.status || "").toUpperCase();
    const summary = computeSettlementItemApprovalSummary(
      settlement.items || [],
      stUpper === "APPROVED" || stUpper === "PARTIALLY_APPROVED" ? "APPROVED" : "PENDING"
    );

    return NextResponse.json({
      success: true,
      data: {
        settlementId: serialized.id,
        settlementNumber: serialized.settlementNumber,
        settlementStatus: serialized.status,
        summary,
        items: serialized.items,
        histories: serialized.itemApprovalHistories || [],
      },
    });
  } catch (err: any) {
    console.error(`GET /api/iou-settlements/${id}/item-approvals error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to load settlement item approvals." },
      { status: 500 }
    );
  }
}
