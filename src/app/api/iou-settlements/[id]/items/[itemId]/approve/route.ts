import { NextRequest } from "next/server";
import { handleIouSettlementItemDecisionRequest } from "@/lib/iou-settlement-item-approvals";

// POST /api/iou-settlements/[id]/items/[itemId]/approve
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; itemId: string }> }
) {
  const { id, itemId } = await params;
  return handleIouSettlementItemDecisionRequest(req, id, itemId, "APPROVED");
}
