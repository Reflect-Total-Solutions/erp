import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission, ERPAction } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { Decimal, roundFinancial } from "@/lib/financial";
import { toDateKey } from "@/lib/supplier-payment-date";
import { iouSettlementWorkflowSchema } from "@/lib/validations/iou";
import {
  canTransitionSettlementStatus,
  isIouEligibleForSettlement,
} from "@/lib/iou-calculations";
import {
  canUserAccessSettlementRecord,
  checkIouExpenseDuplicateRisks,
  dispatchEmployeeReimbursementNotificationsTx,
  getFinanceReimbursementUserIdsTx,
  recalculateIouFinancesTx,
  serializeIouSettlement,
  syncAutoEmployeeReimbursementsOnSettlementApprovalTx,
} from "@/lib/iou-helpers";
import { syncSettlementAdditionalApprovalsTx } from "@/lib/additional-approval-helpers";
import {
  WORKFLOW_DETAIL_INCLUDE,
  executeApprovalWorkflowActionTx,
  serializeApprovalWorkflow,
  startApprovalWorkflowTx,
} from "@/lib/approval-engine";
import {
  buildFullIouSettlementDetailSelect,
  assertSettlementReadyToFinalizeOrAdvanceStageTx,
  rejectPendingAdditionalApprovalsForSettlementTx,
  resetSettlementItemsApprovalForCycleTx,
} from "@/lib/iou-settlement-item-approvals";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
  sanitizeSettlementWriteData,
} from "@/lib/db-schema-compat";

// POST /api/iou-settlements/[id]/workflow
// Actions: SUBMIT | APPROVE | REJECT | CANCEL | RETURN_TO_DRAFT
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = iouSettlementWorkflowSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Invalid workflow request.", issues: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }

  const { action, reason, notes } = parsed.data;
  const trimmedReason = (reason || "").trim();
  const trimmedNotes = (notes || "").trim();

  const permMap: Record<string, ERPAction> = {
    SUBMIT: "submit",
    APPROVE: "approve",
    REJECT: "reject",
    CANCEL: "cancel",
    RETURN_TO_DRAFT: "edit",
  };
  const requiredPerm = permMap[action];
  const hasPerm =
    (await checkSessionPermission(session, "iouSettlements", requiredPerm)) ||
    (action === "APPROVE" &&
      (await checkSessionPermission(session, "approvalStages", "approveAssignedStage"))) ||
    (action === "REJECT" &&
      (await checkSessionPermission(session, "approvalStages", "rejectAssignedStage")));
  if (!hasPerm) {
    return NextResponse.json(
      { success: false, error: `Forbidden: You lack "${requiredPerm}" permission on IOU Settlements.` },
      { status: 403 }
    );
  }

  if ((action === "REJECT" || action === "CANCEL") && trimmedReason.length < 3) {
    return NextResponse.json(
      {
        success: false,
        error: `A mandatory reason (min 3 characters) is required to ${action.toLowerCase()} a settlement.`,
      },
      { status: 422 }
    );
  }

  try {
    const db = getPrisma();
    const isAdmin = session.roles?.some((r) => r.toLowerCase() === "admin");

    const updatedSettlement = await db.$transaction(async (tx) => {
      const caps = await getDbSchemaCapabilities(tx);
      const settlement = await (tx.iouSettlement as any).findFirst({
        where: { id, deletedAt: null },
        select: buildIouSettlementSelect(caps, {
          iou: {
            select: buildIouSelect(caps, {
              reimbursements: { where: { status: "PAID" } },
            }),
          },
          job: { select: { id: true, jobCode: true, deletedAt: true } },
          items: {
            where: { status: "ACTIVE" },
            select: buildIouSettlementItemSelect(caps),
          },
        }),
      });

      if (!settlement) {
        throw Object.assign(new Error("Settlement not found."), { status: 404 });
      }

      // Lock parent IOU row to serialize concurrent settlement approvals/cancellations
      await tx.$queryRaw`SELECT id FROM "ious" WHERE id = ${settlement.iouId} FOR UPDATE`;

      const accessCheck = await canUserAccessSettlementRecord(
        session,
        settlement,
        action === "SUBMIT" || action === "RETURN_TO_DRAFT"
          ? "submit"
          : action === "CANCEL"
          ? "cancel"
          : "view"
      );
      if (!accessCheck.allowed) {
        throw Object.assign(new Error(accessCheck.reason || "Forbidden."), { status: 403 });
      }

      if (settlement.job?.deletedAt) {
        throw Object.assign(new Error("Cannot process settlement: linked Job has been deleted."), {
          status: 422,
        });
      }

      const prevStatus = String(settlement.status).toUpperCase();
      let nextStatus = prevStatus;
      const now = new Date();
      const extraData: Record<string, any> = {};

      // Authoritative recompute of line items total
      let totalDec = new Decimal(0);
      for (const it of settlement.items || []) {
        totalDec = totalDec.plus(roundFinancial(it.amount, 2));
      }
      totalDec = roundFinancial(totalDec, 2);

      if (action === "SUBMIT") {
        if (!canTransitionSettlementStatus(prevStatus, "SUBMITTED")) {
          throw Object.assign(
            new Error(`Only DRAFT or REJECTED settlements can be submitted (current: ${prevStatus}).`),
            { status: 422 }
          );
        }
        if ((settlement.items || []).length === 0 || totalDec.lte(0)) {
          throw Object.assign(
            new Error("Settlement must contain at least one active expense line greater than 0.00."),
            { status: 422 }
          );
        }
        if (
          !isIouEligibleForSettlement(
            settlement.iou?.status,
            settlement.iou?.amountIssued,
            settlement.iou?.deletedAt
          )
        ) {
          throw Object.assign(
            new Error(`Parent IOU ${settlement.iou?.iouNumber || ""} is not eligible for settlement.`),
            { status: 422 }
          );
        }
        nextStatus = "SUBMITTED";
        extraData.submittedById = session.userId;
        extraData.submittedAt = now;
        extraData.approvedExpenseAmount = "0.00";
        extraData.rejectedExpenseAmount = "0.00";
        extraData.pendingExpenseAmount = totalDec.toFixed(2);
      } else if (action === "APPROVE") {
        if (prevStatus !== "SUBMITTED") {
          throw Object.assign(
            new Error(`Only SUBMITTED settlements can be approved (current: ${prevStatus}).`),
            { status: 422 }
          );
        }
        if (
          !isAdmin &&
          (settlement.createdById === session.userId || settlement.submittedById === session.userId)
        ) {
          throw Object.assign(
            new Error(
              "Segregation of Duties: Non-admin users cannot approve their own submitted settlement."
            ),
            { status: 403 }
          );
        }
        if (
          !settlement.iou ||
          settlement.iou.deletedAt ||
          !["ISSUED", "PARTIALLY_SETTLED", "AWAITING_REIMBURSEMENT", "SETTLED"].includes(
            String(settlement.iou.status).toUpperCase()
          )
        ) {
          throw Object.assign(
            new Error(
              `Parent IOU ${settlement.iou?.iouNumber || ""} is not issued or eligible (status: ${settlement.iou?.status}).`
            ),
            { status: 422 }
          );
        }

        // Enforce individual expense-level decisions before advancing or finalizing settlement approval
        const readiness = await assertSettlementReadyToFinalizeOrAdvanceStageTx(tx, id);
        const approvedOnlyItems = caps.hasItemLevelApprovals
          ? (settlement.items || []).filter(
              (it: any) => String(it.approvalStatus || "PENDING").toUpperCase() === "APPROVED"
            )
          : settlement.items || [];

        // Re-check double-counting before posting to Job P&L
        const dupCheck = await checkIouExpenseDuplicateRisks({
          jobId: settlement.jobId,
          items: approvedOnlyItems.map((it: any) => ({
            rowNumber: it.rowNumber,
            receiptNumber: it.receiptNumber,
            vendorName: it.vendorName,
            description: it.description,
            expenseDate: toDateKey(it.expenseDate) || "",
            amount: Number(it.amount),
          })),
          excludeSettlementId: settlement.id,
          confirmNotDuplicate: true, // hard blocks still apply
          client: tx,
        });
        if (dupCheck.blockedError) {
          throw Object.assign(new Error(dupCheck.blockedError), { status: 409 });
        }

        nextStatus = readiness.outcomeStatus;
        extraData.approvedById = session.userId;
        extraData.approvedAt = now;
        extraData.requiresReapproval = false;
        extraData.approvedExpenseAmount = readiness.summary.approvedExpenseAmount.toFixed(2);
        extraData.rejectedExpenseAmount = readiness.summary.rejectedExpenseAmount.toFixed(2);
        extraData.pendingExpenseAmount = readiness.summary.pendingExpenseAmount.toFixed(2);
      } else if (action === "REJECT") {
        if (prevStatus !== "SUBMITTED") {
          throw Object.assign(
            new Error(`Only SUBMITTED settlements can be rejected (current: ${prevStatus}).`),
            { status: 422 }
          );
        }
        if (
          !isAdmin &&
          (settlement.createdById === session.userId || settlement.submittedById === session.userId)
        ) {
          throw Object.assign(
            new Error("Segregation of Duties: Non-admin users cannot reject their own settlement."),
            { status: 403 }
          );
        }
        nextStatus = "REJECTED";
        extraData.rejectedById = session.userId;
        extraData.rejectedAt = now;
        extraData.rejectionReason = trimmedReason;
      } else if (action === "RETURN_TO_DRAFT") {
        if (!["SUBMITTED", "REJECTED"].includes(prevStatus)) {
          throw Object.assign(
            new Error(`Cannot return settlement in status "${prevStatus}" to Draft.`),
            { status: 422 }
          );
        }
        nextStatus = "DRAFT";
        extraData.approvedExpenseAmount = "0.00";
        extraData.rejectedExpenseAmount = "0.00";
        extraData.pendingExpenseAmount = totalDec.toFixed(2);
      } else if (action === "CANCEL") {
        if (prevStatus === "CANCELLED") {
          throw Object.assign(new Error("This settlement is already cancelled."), { status: 400 });
        }
        // Check if cancelling an approved/partially-approved settlement would invalidate already-paid reimbursements
        if (prevStatus === "APPROVED" || prevStatus === "PARTIALLY_APPROVED") {
          if (caps.hasEmployeeReimbursementPayments) {
            const activeEmpPays = await (tx.employeeReimbursementPayment as any).count({
              where: { settlementId: id, status: "ACTIVE" },
            });
            if (activeEmpPays > 0) {
              throw Object.assign(
                new Error(
                  `Cannot cancel approved settlement ${settlement.settlementNumber}: ${activeEmpPays} active employee reimbursement payment(s) exist. Reverse those payment(s) first.`
                ),
                { status: 422 }
              );
            }
          }
          if (caps.hasEmployeeReimbursements) {
            await (tx.employeeReimbursement as any).deleteMany({
              where: { settlementId: id, paidAmount: { lte: 0 } },
            });
          }
          const paidReimbursements = (settlement.iou?.reimbursements || []).reduce(
            (s: Decimal, r: any) => s.plus(roundFinancial(r.amount, 2)),
            new Decimal(0)
          );
          if (paidReimbursements.gt(0)) {
            const otherApproved = await (tx.iouSettlement as any).findMany({
              where: {
                iouId: settlement.iouId,
                id: { not: id },
                deletedAt: null,
                status: caps.hasItemLevelApprovals
                  ? { in: ["APPROVED", "PARTIALLY_APPROVED"] }
                  : "APPROVED",
              },
              select: {
                totalExpenseAmount: true,
                status: true,
                ...(caps.hasItemLevelApprovals ? { approvedExpenseAmount: true } : {}),
              },
            });
            const otherTotal = otherApproved.reduce(
              (s: Decimal, os: any) =>
                s.plus(
                  roundFinancial(
                    os.status === "PARTIALLY_APPROVED"
                      ? os.approvedExpenseAmount ?? os.totalExpenseAmount
                      : os.totalExpenseAmount,
                    2
                  )
                ),
              new Decimal(0)
            );
            const issued = roundFinancial(settlement.iou?.amountIssued || 0, 2);
            const returned = roundFinancial(settlement.iou?.totalReturnedAmount || 0, 2);
            const remainingExcess = Decimal.max(
              new Decimal(0),
              otherTotal.plus(returned).minus(issued)
            );
            if (paidReimbursements.gt(remainingExcess)) {
              throw Object.assign(
                new Error(
                  `Cannot cancel approved settlement ${settlement.settlementNumber}: LKR ${paidReimbursements.toFixed(
                    2
                  )} in reimbursements have already been paid based on these expenses. Cancel the reimbursement record(s) first.`
                ),
                { status: 422 }
              );
            }
          }
        }
        nextStatus = "CANCELLED";
        extraData.cancelledById = session.userId;
        extraData.cancelledAt = now;
        extraData.cancellationReason = trimmedReason;
      }

      if (action === "SUBMIT" || action === "RETURN_TO_DRAFT") {
        await resetSettlementItemsApprovalForCycleTx(tx, {
          settlementId: id,
          actorUserId: session.userId,
          reason:
            action === "RETURN_TO_DRAFT"
              ? trimmedNotes || trimmedReason || "Settlement returned to Draft."
              : trimmedNotes || trimmedReason || "Settlement submitted for review.",
        });
      }

      if (action === "SUBMIT") {
        await startApprovalWorkflowTx(tx, {
          moduleKey: "iouSettlements",
          operationKey: "IOU_SETTLEMENT_APPROVAL",
          recordId: id,
          recordReference: settlement.settlementNumber,
          recordTitle: `${settlement.iou?.iouNumber || ""} Settlement`,
          jobId: settlement.jobId,
          submittedById: session.userId,
          comment: trimmedNotes || trimmedReason || null,
        });
      } else if (action === "APPROVE" || action === "REJECT") {
        const activeWf = await (tx.approvalWorkflow as any).findFirst({
          where: {
            moduleKey: "iouSettlements",
            operationKey: "IOU_SETTLEMENT_APPROVAL",
            recordId: id,
            status: "IN_PROGRESS",
          },
          orderBy: { cycleNumber: "desc" },
        });
        if (activeWf) {
          const wfRes = await executeApprovalWorkflowActionTx(tx, {
            workflowId: activeWf.id,
            actorUserId: session.userId,
            action,
            comment: trimmedReason || trimmedNotes || null,
            syncBusinessRecord: false,
          });
          if (!wfRes.workflowCompleted && !wfRes.rejected) {
            nextStatus = "SUBMITTED";
            delete extraData.approvedById;
            delete extraData.approvedAt;
          }
        }
      } else if (action === "RETURN_TO_DRAFT" || action === "CANCEL") {
        const openWfs = await (tx.approvalWorkflow as any).findMany({
          where: {
            moduleKey: "iouSettlements",
            operationKey: "IOU_SETTLEMENT_APPROVAL",
            recordId: id,
            status: "IN_PROGRESS",
          },
          select: { id: true },
        });
        if (openWfs.length > 0) {
          const openIds = openWfs.map((w: any) => w.id);
          await (tx.approvalWorkflowStage as any).updateMany({
            where: { workflowId: { in: openIds }, status: { in: ["WAITING", "PENDING"] } },
            data: { status: "SUPERSEDED" },
          });
          await (tx.approvalWorkflow as any).updateMany({
            where: { id: { in: openIds } },
            data: { status: "CANCELLED" },
          });
        }
      }

      await (tx.iouSettlement as any).update({
        where: { id },
        data: sanitizeSettlementWriteData(
          {
            status: nextStatus,
            totalExpenseAmount: totalDec.toFixed(2),
            ...extraData,
            updatedById: session.userId,
          },
          caps
        ),
        select: { id: true },
      });

      await (tx.iouSettlementAuditLog as any).create({
        data: {
          settlementId: id,
          iouId: settlement.iouId,
          userId: session.userId,
          action,
          reason: trimmedReason || null,
          previousData: {
            status: prevStatus,
            totalExpenseAmount: Number(settlement.totalExpenseAmount),
          },
          newData: {
            status: nextStatus,
            totalExpenseAmount: totalDec.toNumber(),
            notes: trimmedNotes || null,
          },
        },
      });

      // Automatic Employee Reimbursement generation (strictly after final APPROVED / PARTIALLY_APPROVED settlement)
      if (
        (nextStatus === "APPROVED" || nextStatus === "PARTIALLY_APPROVED") &&
        caps.hasEmployeeReimbursements
      ) {
        await syncAutoEmployeeReimbursementsOnSettlementApprovalTx(tx, {
          settlementId: id,
          actorUserId: session.userId,
          approvalDate: now,
        });
      } else if (nextStatus === "REJECTED") {
        await rejectPendingAdditionalApprovalsForSettlementTx(tx, {
          settlementId: id,
          actorUserId: session.userId,
          reason: trimmedReason,
          decidedAt: now,
        });
      }

      // Authoritatively recalculate IOU balances/status AND Job P&L
      await recalculateIouFinancesTx(settlement.iouId, tx);

      if (action === "SUBMIT") {
        await syncSettlementAdditionalApprovalsTx(tx, {
          settlementId: id,
          actorUserId: session.userId,
        });
      }

      let payableNum = 0;
      if (caps.hasSettlementExt) {
        const refreshedAmounts = await (tx.iouSettlement as any).findUnique({
          where: { id },
          select: { employeeReimbursementPayable: true },
        });
        payableNum = Number(refreshedAmounts?.employeeReimbursementPayable || 0);
      }

      if (
        (nextStatus === "APPROVED" || nextStatus === "PARTIALLY_APPROVED") &&
        payableNum > 0
      ) {
        const financeUserIds = await getFinanceReimbursementUserIdsTx(tx);
        await dispatchEmployeeReimbursementNotificationsTx(tx, {
          userIds: [...financeUserIds, settlement.employeeId],
          type: "EMPLOYEE_REIMBURSEMENT_APPROVED",
          title: `Reimbursement Payable Approved — ${settlement.settlementNumber}`,
          message: `Settlement ${settlement.settlementNumber} is ${nextStatus.replace(
            "_",
            " "
          )} with LKR ${payableNum.toFixed(2)} reimbursement payable to ${
            settlement.employee?.name || "Employee"
          }.`,
          linkUrl: `/admin/employee-reimbursements`,
          dedupKeyPrefix: `ermb:approved:${id}:${payableNum.toFixed(2)}`,
          metadata: { settlementId: id, settlementNumber: settlement.settlementNumber, amountPayable: payableNum },
        });
      }

      const dynWf = await (tx.approvalWorkflow as any).findFirst({
        where: {
          moduleKey: "iouSettlements",
          operationKey: "IOU_SETTLEMENT_APPROVAL",
          recordId: id,
        },
        orderBy: { cycleNumber: "desc" },
        include: WORKFLOW_DETAIL_INCLUDE,
      });

      const finalSettlement = await (tx.iouSettlement as any).findUnique({
        where: { id },
        select: buildFullIouSettlementDetailSelect(caps),
      });
      return { finalSettlement, dynWf };
    });

    await logAuditEvent({
      userId: session.userId,
      action: `IOU_SETTLEMENT_${action}`,
      resource: "iouSettlements",
      resourceId: id,
      details: {
        settlementNumber: updatedSettlement.finalSettlement.settlementNumber,
        iouNumber: updatedSettlement.finalSettlement.iou?.iouNumber,
        status: updatedSettlement.finalSettlement.status,
        totalExpenseAmount: Number(updatedSettlement.finalSettlement.totalExpenseAmount),
        reason: trimmedReason || undefined,
      },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `Settlement ${updatedSettlement.finalSettlement.settlementNumber} transitioned to ${updatedSettlement.finalSettlement.status}.`,
      data: {
        ...serializeIouSettlement(updatedSettlement.finalSettlement),
        dynamicApprovalWorkflow: updatedSettlement.dynWf
          ? serializeApprovalWorkflow(updatedSettlement.dynWf)
          : null,
      },
    });
  } catch (err: any) {
    const statusCode = err?.status || 500;
    if (statusCode >= 500) {
      console.error(`POST /api/iou-settlements/${id}/workflow error:`, err);
    }
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to process settlement workflow." },
      { status: statusCode }
    );
  }
}
