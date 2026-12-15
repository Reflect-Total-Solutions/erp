import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { iouReturnCancelSchema } from "@/lib/validations/iou";
import {
  buildIouEmployeeReimbursementPaymentsRelation,
  canUserAccessIouRecord,
  recalculateIouFinancesTx,
  serializeIou,
} from "@/lib/iou-helpers";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
} from "@/lib/db-schema-compat";

// PATCH /api/ious/[id]/returns/[returnId]
// Cancels a recorded return with mandatory audit reason and recalculates IOU balance.
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; returnId: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canRecordReturn = await checkSessionPermission(session, "ious", "recordReturn");
  if (!canRecordReturn) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to cancel IOU returns." },
      { status: 403 }
    );
  }

  const { id, returnId } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = iouReturnCancelSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Cancellation reason is mandatory.", issues: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }

  try {
    const db = getPrisma();
    const updatedIou = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ious" WHERE id = ${id} FOR UPDATE`;

      const ret = await (tx.iouReturn as any).findUnique({
        where: { id: returnId },
        include: { iou: true },
      });

      if (!ret || ret.iouId !== id || ret.iou?.deletedAt) {
        throw Object.assign(new Error("IOU return record not found."), { status: 404 });
      }

      const accessCheck = await canUserAccessIouRecord(session, ret.iou, "recordReturn");
      if (!accessCheck.allowed) {
        throw Object.assign(new Error(accessCheck.reason || "Forbidden."), { status: 403 });
      }

      if (ret.status === "CANCELLED") {
        throw Object.assign(new Error("This return record is already cancelled."), { status: 400 });
      }

      await (tx.iouReturn as any).update({
        where: { id: returnId },
        data: {
          status: "CANCELLED",
          cancellationReason: parsed.data.reason,
          cancelledAt: new Date(),
          cancelledById: session.userId,
        },
      });

      const { iou: recalculated } = await recalculateIouFinancesTx(id, tx);

      await (tx.iouAuditLog as any).create({
        data: {
          iouId: id,
          userId: session.userId,
          action: "RETURN_CANCELLED",
          reason: parsed.data.reason,
          previousData: { returnNumber: ret.returnNumber, amount: Number(ret.amount), status: "RECORDED" },
          newData: {
            returnNumber: ret.returnNumber,
            status: "CANCELLED",
            remainingBalance: Number(recalculated.remainingBalance),
            iouStatus: recalculated.status,
          },
        },
      });

      const caps = await getDbSchemaCapabilities(tx);
      return (tx.iou as any).findUnique({
        where: { id },
        select: buildIouSelect(caps, {
          job: { select: { id: true, jobCode: true, name: true, clientName: true, status: true } },
          requestedBy: { select: { id: true, name: true, email: true } },
          settlements: {
            where: { deletedAt: null },
            select: buildIouSettlementSelect(caps, {
              items: { where: { status: "ACTIVE" }, select: buildIouSettlementItemSelect(caps) },
            }),
          },
          returns: { orderBy: { createdAt: "desc" } },
          reimbursements: { where: { status: "PAID" }, orderBy: { createdAt: "asc" } },
          ...buildIouEmployeeReimbursementPaymentsRelation(caps),
        }),
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action: "CANCEL_IOU_RETURN",
      resource: "ious",
      resourceId: id,
      details: { returnId, reason: parsed.data.reason },
      req,
    });

    return NextResponse.json({
      success: true,
      message: "IOU return cancelled and balance recalculated.",
      data: serializeIou(updatedIou),
    });
  } catch (err: any) {
    const statusCode = err?.status || 500;
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to cancel IOU return." },
      { status: statusCode }
    );
  }
}
