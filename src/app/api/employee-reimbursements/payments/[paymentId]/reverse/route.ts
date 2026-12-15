import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { employeeReimbursementPaymentReverseSchema } from "@/lib/validations/iou";
import {
  dispatchEmployeeReimbursementNotificationsTx,
  getFinanceReimbursementUserIdsTx,
  hydrateUserEmployeeCodes,
  recalculateIouFinancesTx,
  serializeIouSettlement,
} from "@/lib/iou-helpers";
import { getDbSchemaCapabilities } from "@/lib/db-schema-compat";

// POST /api/employee-reimbursements/payments/[paymentId]/reverse
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ paymentId: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canReverse = await checkSessionPermission(
    session,
    "iouSettlements",
    "reverseReimbursement"
  );
  if (!canReverse) {
    return NextResponse.json(
      {
        success: false,
        error: "Forbidden: You do not have permission to reverse employee reimbursement payments.",
      },
      { status: 403 }
    );
  }

  const { paymentId } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = employeeReimbursementPaymentReverseSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Reversal reason is required.",
      },
      { status: 422 }
    );
  }

  const trimmedReason = parsed.data.reason.trim();

  try {
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);
    if (!caps.hasEmployeeReimbursementPayments) {
      return NextResponse.json(
        { success: false, error: "Employee reimbursement payments require the latest database migration." },
        { status: 503 }
      );
    }
    const result = await db.$transaction(async (tx) => {
      const existing = await (tx.employeeReimbursementPayment as any).findUnique({
        where: { id: paymentId },
        include: {
          settlement: { select: { id: true, settlementNumber: true, iouId: true } },
          employee: { select: { id: true, name: true } },
        },
      });

      if (!existing) {
        throw Object.assign(new Error("Employee reimbursement payment not found."), { status: 404 });
      }
      if (String(existing.status).toUpperCase() === "REVERSED") {
        throw Object.assign(new Error("This payment has already been reversed."), { status: 422 });
      }

      await tx.$queryRaw`SELECT id FROM "ious" WHERE id = ${existing.iouId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "iou_settlements" WHERE id = ${existing.settlementId} FOR UPDATE`;

      await (tx.employeeReimbursementPayment as any).update({
        where: { id: paymentId },
        data: {
          status: "REVERSED",
          reversedAt: new Date(),
          reversedById: session.userId,
          reversalReason: trimmedReason,
        },
      });

      await recalculateIouFinancesTx(existing.iouId, tx);

      const postSettlement = await (tx.iouSettlement as any).findUnique({
        where: { id: existing.settlementId },
        include: {
          iou: {
            select: {
              id: true,
              iouNumber: true,
              amountRequested: true,
              amountApproved: true,
              amountIssued: true,
              totalReturnedAmount: true,
              remainingBalance: true,
              reimbursementDue: true,
              reimbursements: {
                where: { status: "PAID" },
                orderBy: { createdAt: "asc" },
                select: { id: true, settlementId: true, status: true, amount: true },
              },
            },
          },
          job: { select: { id: true, jobCode: true, name: true, clientName: true } },
          employee: { select: { id: true, name: true, email: true } },
          items: { orderBy: { rowNumber: "asc" } },
          employeeReimbursementPayments: {
            orderBy: { paymentDate: "desc" },
            include: {
              employee: { select: { id: true, name: true, email: true } },
              createdBy: { select: { id: true, name: true } },
              reversedBy: { select: { id: true, name: true } },
            },
          },
          ...(caps.hasEmployeeReimbursements
            ? {
                employeeReimbursements: {
                  orderBy: { createdAt: "asc" },
                  include: {
                    settlement: { select: { id: true, settlementNumber: true } },
                    iou: { select: { id: true, iouNumber: true } },
                    job: { select: { id: true, jobCode: true, name: true, clientName: true } },
                    jobCostCategory: { select: { id: true, name: true } },
                    employee: { select: { id: true, name: true, email: true } },
                    payments: {
                      orderBy: { paymentDate: "desc" },
                      include: {
                        employee: { select: { id: true, name: true, email: true } },
                        createdBy: { select: { id: true, name: true } },
                        reversedBy: { select: { id: true, name: true } },
                      },
                    },
                  },
                },
              }
            : {}),
          additionalApprovals: { orderBy: { createdAt: "asc" } },
        },
      });

      await (tx.iouSettlementAuditLog as any).create({
        data: {
          settlementId: existing.settlementId,
          iouId: existing.iouId,
          userId: session.userId,
          action: "EMPLOYEE_REIMBURSEMENT_REVERSED",
          reason: trimmedReason,
          previousData: {
            paymentNumber: existing.paymentNumber,
            amount: Number(existing.amount),
            status: "ACTIVE",
          },
          newData: {
            paymentNumber: existing.paymentNumber,
            status: "REVERSED",
            reversalReason: trimmedReason,
            reimbursementStatus: postSettlement?.reimbursementStatus,
            remainingPayable: Number(postSettlement?.employeeReimbursementPayable || 0),
          },
        },
      });

      const financeIds = await getFinanceReimbursementUserIdsTx(tx);
      await dispatchEmployeeReimbursementNotificationsTx(tx, {
        userIds: [...financeIds, existing.employeeId],
        type: "EMPLOYEE_REIMBURSEMENT_PAYMENT_REVERSED",
        title: `Reimbursement Payment Reversed — ${existing.paymentNumber}`,
        message: `Payment ${existing.paymentNumber} (LKR ${Number(existing.amount).toFixed(
          2
        )}) on ${existing.settlement?.settlementNumber || "settlement"} was reversed: "${trimmedReason}".`,
        linkUrl: `/admin/iou-settlements/${existing.settlementId}`,
        dedupKeyPrefix: `ermb:reversed:${paymentId}`,
        metadata: { paymentId, paymentNumber: existing.paymentNumber, settlementId: existing.settlementId },
      });

      await hydrateUserEmployeeCodes(tx, caps, postSettlement);

      return { existing, postSettlement };
    });

    await logAuditEvent({
      userId: session.userId,
      action: "REVERSE_EMPLOYEE_REIMBURSEMENT_PAYMENT",
      resource: "iouSettlements",
      resourceId: result.existing.settlementId,
      details: {
        paymentId,
        paymentNumber: result.existing.paymentNumber,
        amount: Number(result.existing.amount),
        reason: trimmedReason,
      },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `Payment ${result.existing.paymentNumber} reversed cleanly.`,
      data: serializeIouSettlement(result.postSettlement),
    });
  } catch (err: any) {
    const statusCode = err?.status || 500;
    if (statusCode >= 500) {
      console.error(`POST /api/employee-reimbursements/payments/${paymentId}/reverse error:`, err);
    }
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to reverse reimbursement payment." },
      { status: statusCode }
    );
  }
}
