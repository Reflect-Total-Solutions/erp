import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { roundFinancial } from "@/lib/financial";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import { iouReturnSchema } from "@/lib/validations/iou";
import { IOU_SETTLEABLE_STATUSES } from "@/lib/iou-calculations";
import {
  buildIouEmployeeReimbursementPaymentsRelation,
  canUserAccessIouRecord,
  generateNextReturnNumberTx,
  recalculateIouFinancesTx,
  serializeIou,
} from "@/lib/iou-helpers";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
} from "@/lib/db-schema-compat";

// POST /api/ious/[id]/returns
// Records unused IOU advance money returned by the employee to the company.
// NOTE: Returned money reduces remaining IOU balance only; it is NOT a negative Job expense.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canRecordReturn = await checkSessionPermission(session, "ious", "recordReturn");
  if (!canRecordReturn) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to record IOU returns." },
      { status: 403 }
    );
  }

  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = iouReturnSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Validation failed.", issues: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }

  const { returnDate, amount, paymentMethod, referenceNumber, receivedById, notes } =
    parsed.data;

  const dateKey = toDateKey(returnDate);
  const returnDateObj = parseDateKeyToUtcMidnight(dateKey);
  if (!returnDateObj) {
    return NextResponse.json(
      { success: false, error: "Valid return date (YYYY-MM-DD) is required." },
      { status: 422 }
    );
  }

  const returnAmtDec = roundFinancial(amount, 2);

  try {
    const db = getPrisma();
    const receiverId = receivedById || session.userId;

    const receiver = await db.user.findUnique({
      where: { id: receiverId },
      select: { id: true, name: true, isActive: true, deletedAt: true },
    });
    if (!receiver || receiver.deletedAt || !receiver.isActive) {
      return NextResponse.json(
        { success: false, error: "Selected received-by user is invalid or inactive." },
        { status: 422 }
      );
    }

    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ious" WHERE id = ${id} FOR UPDATE`;
      const caps = await getDbSchemaCapabilities(tx);

      const iou = await (tx.iou as any).findFirst({
        where: { id, deletedAt: null },
        select: buildIouSelect(caps, {
          settlements: {
            where: { deletedAt: null },
            select: buildIouSettlementSelect(caps, {
              items: {
                where: { status: "ACTIVE" },
                select: buildIouSettlementItemSelect(caps),
              },
            }),
          },
          returns: { where: { status: "RECORDED" } },
          reimbursements: { where: { status: "PAID" } },
        }),
      });

      if (!iou) {
        throw Object.assign(new Error("IOU not found."), { status: 404 });
      }

      const accessCheck = await canUserAccessIouRecord(session, iou, "recordReturn");
      if (!accessCheck.allowed) {
        throw Object.assign(new Error(accessCheck.reason || "Forbidden."), { status: 403 });
      }

      if (!IOU_SETTLEABLE_STATUSES.includes(String(iou.status).toUpperCase() as any)) {
        throw Object.assign(
          new Error(`Cannot record cash return for IOU in status "${iou.status}".`),
          { status: 422 }
        );
      }

      const { summary: preSummary } = await recalculateIouFinancesTx(id, tx);
      const remainingDec = roundFinancial(preSummary.remainingBalance, 2);

      if (remainingDec.lte(0)) {
        throw Object.assign(
          new Error("This IOU has no remaining unaccounted balance to return."),
          { status: 422 }
        );
      }
      if (returnAmtDec.gt(remainingDec)) {
        throw Object.assign(
          new Error(
            `Return amount (${returnAmtDec.toFixed(2)}) exceeds remaining unaccounted balance (${remainingDec.toFixed(2)}).`
          ),
          { status: 422 }
        );
      }

      const returnNumber = await generateNextReturnNumberTx(tx);
      const createdReturn = await (tx.iouReturn as any).create({
        data: {
          returnNumber,
          iouId: id,
          jobId: iou.jobId,
          returnDate: returnDateObj,
          amount: returnAmtDec.toFixed(2),
          paymentMethod,
          referenceNumber: referenceNumber || null,
          receivedById: receiver.id,
          returnedById: iou.requestedById,
          notes: notes || null,
          status: "RECORDED",
          createdById: session.userId,
        },
      });

      const { iou: updatedIou } = await recalculateIouFinancesTx(id, tx);

      await (tx.iouAuditLog as any).create({
        data: {
          iouId: id,
          userId: session.userId,
          action: "RETURN_RECORDED",
          previousData: {
            remainingBalance: preSummary.remainingBalance,
            totalReturnedAmount: preSummary.totalReturnedAmount,
            status: iou.status,
          },
          newData: {
            returnNumber,
            amount: returnAmtDec.toNumber(),
            paymentMethod,
            referenceNumber: referenceNumber || null,
            receivedByName: receiver.name,
            remainingBalance: Number(updatedIou.remainingBalance),
            status: updatedIou.status,
          },
        },
      });

      const fullIou = await (tx.iou as any).findUnique({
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
          returns: {
            orderBy: { createdAt: "desc" },
            include: {
              receivedBy: { select: { id: true, name: true } },
              returnedBy: { select: { id: true, name: true } },
            },
          },
          reimbursements: { where: { status: "PAID" }, orderBy: { createdAt: "asc" } },
          ...buildIouEmployeeReimbursementPaymentsRelation(caps),
        }),
      });

      return { createdReturn, fullIou };
    });

    await logAuditEvent({
      userId: session.userId,
      action: "RECORD_IOU_RETURN",
      resource: "ious",
      resourceId: id,
      details: {
        returnNumber: result.createdReturn.returnNumber,
        amount: returnAmtDec.toNumber(),
        paymentMethod,
      },
      req,
    });

    return NextResponse.json(
      {
        success: true,
        message: `Return ${result.createdReturn.returnNumber} (LKR ${returnAmtDec.toFixed(2)}) recorded.`,
        data: serializeIou(result.fullIou),
      },
      { status: 201 }
    );
  } catch (err: any) {
    const statusCode = err?.status || 500;
    if (statusCode >= 500) {
      console.error(`POST /api/ious/${id}/returns error:`, err);
    }
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to record IOU return." },
      { status: statusCode }
    );
  }
}
