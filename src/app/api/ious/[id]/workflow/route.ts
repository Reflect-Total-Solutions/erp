import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission, ERPAction } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { roundFinancial, Decimal } from "@/lib/financial";
import { parseDateKeyToUtcMidnight } from "@/lib/supplier-payment-date";
import { iouWorkflowSchema } from "@/lib/validations/iou";
import { canTransitionIouStatus, isJobEligibleForIou } from "@/lib/iou-calculations";
import {
  buildIouEmployeeReimbursementPaymentsRelation,
  canUserAccessIouRecord,
  serializeIou,
} from "@/lib/iou-helpers";
import {
  WORKFLOW_DETAIL_INCLUDE,
  executeApprovalWorkflowActionTx,
  serializeApprovalWorkflow,
  startApprovalWorkflowTx,
} from "@/lib/approval-engine";
import {
  buildIouSelect,
  getDbSchemaCapabilities,
  sanitizeIouWriteData,
} from "@/lib/db-schema-compat";

// POST /api/ious/[id]/workflow
// Actions: SUBMIT | APPROVE | REJECT | ISSUE | CANCEL | RETURN_TO_DRAFT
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

  const parsed = iouWorkflowSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Invalid workflow request.", issues: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }

  const {
    action,
    amountApproved,
    componentApprovedAmounts,
    amountIssued,
    componentIssuedAmounts,
    issueMethod,
    issueReference,
    issueDate,
    advanceOverrideReason,
    reason,
    notes,
  } = parsed.data;
  const trimmedReason = (reason || "").trim();
  const trimmedOverrideReason = (advanceOverrideReason || trimmedReason || "").trim();
  const trimmedNotes = (notes || "").trim();

  const permMap: Record<string, ERPAction> = {
    SUBMIT: "submit",
    APPROVE: "approve",
    REJECT: "reject",
    ISSUE: "issue",
    CANCEL: "cancel",
    RETURN_TO_DRAFT: "edit",
  };
  const requiredPerm = permMap[action];
  const hasPerm =
    (await checkSessionPermission(session, "ious", requiredPerm)) ||
    (action === "APPROVE" &&
      (await checkSessionPermission(session, "approvalStages", "approveAssignedStage"))) ||
    (action === "REJECT" &&
      (await checkSessionPermission(session, "approvalStages", "rejectAssignedStage")));
  if (!hasPerm) {
    return NextResponse.json(
      { success: false, error: `Forbidden: You lack "${requiredPerm}" permission on IOUs.` },
      { status: 403 }
    );
  }

  if ((action === "REJECT" || action === "CANCEL") && trimmedReason.length < 3) {
    return NextResponse.json(
      { success: false, error: `A mandatory reason (min 3 characters) is required to ${action.toLowerCase()} an IOU.` },
      { status: 422 }
    );
  }

  try {
    const db = getPrisma();
    const isAdmin = session.roles?.some((r) => r.toLowerCase() === "admin");
    const canOverrideAdvanceAmount =
      isAdmin || (await checkSessionPermission(session, "ious", "overrideAdvanceAmount"));

    const updatedIou = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ious" WHERE id = ${id} FOR UPDATE`;
      const caps = await getDbSchemaCapabilities(tx);

      const iou = await (tx.iou as any).findFirst({
        where: { id, deletedAt: null },
        select: buildIouSelect(caps, {
          job: { select: { id: true, jobCode: true, name: true, status: true, deletedAt: true } },
          requestedBy: { select: { id: true, name: true, email: true } },
          settlements: {
            where: { deletedAt: null },
            select: { id: true, settlementNumber: true, status: true },
          },
          returns: { where: { status: "RECORDED" }, select: { id: true } },
          reimbursements: { where: { status: { not: "CANCELLED" } }, select: { id: true } },
        }),
      });

      if (!iou) {
        throw Object.assign(new Error("IOU not found."), { status: 404 });
      }

      const scopeCheck = await canUserAccessIouRecord(
        session,
        iou,
        action === "SUBMIT" || action === "RETURN_TO_DRAFT"
          ? "submit"
          : action === "CANCEL"
          ? "cancel"
          : "view"
      );
      if (!scopeCheck.allowed) {
        throw Object.assign(new Error(scopeCheck.reason || "Forbidden."), { status: 403 });
      }

      const prevStatus = String(iou.status).toUpperCase();
      let nextStatus = prevStatus;
      const now = new Date();
      const extraData: Record<string, any> = {};

      if (action === "SUBMIT") {
        if (!canTransitionIouStatus(prevStatus, "SUBMITTED")) {
          throw Object.assign(
            new Error(`Only DRAFT or REJECTED IOUs can be submitted (current: ${prevStatus}).`),
            { status: 422 }
          );
        }
        if (!isJobEligibleForIou(iou.job?.status, iou.job?.deletedAt)) {
          throw Object.assign(
            new Error(`Cannot submit IOU because linked Job is not Approved/Active (status: ${iou.job?.status || "unknown"}).`),
            { status: 422 }
          );
        }
        nextStatus = "SUBMITTED";
        extraData.submittedById = session.userId;
        extraData.submittedAt = now;
      } else if (action === "APPROVE") {
        if (!canTransitionIouStatus(prevStatus, "APPROVED")) {
          throw Object.assign(
            new Error(`Only SUBMITTED IOUs can be approved (current: ${prevStatus}).`),
            { status: 422 }
          );
        }
        if (!isAdmin && (iou.createdById === session.userId || iou.requestedById === session.userId)) {
          throw Object.assign(
            new Error("Segregation of Duties: Non-admin users cannot approve an IOU they created or requested."),
            { status: 403 }
          );
        }
        const existingComponents: any[] = await (tx.iouRequestedComponent as any).findMany({
          where: { iouId: id },
          orderBy: [{ itemNumber: "asc" }, { createdAt: "asc" }],
        });

        let approvedDec: Decimal;
        const explicitMap = new Map<string, Decimal>();
        if (componentApprovedAmounts && componentApprovedAmounts.length > 0) {
          let sumDec = new Decimal(0);
          for (const ca of componentApprovedAmounts) {
            const val = roundFinancial(ca.approvedAmount || 0, 2);
            explicitMap.set(ca.jobCostItemId, val);
            sumDec = sumDec.plus(val);
          }
          approvedDec = roundFinancial(
            amountApproved !== undefined ? amountApproved : sumDec,
            2
          );
        } else {
          approvedDec =
            amountApproved !== undefined
              ? roundFinancial(amountApproved, 2)
              : roundFinancial(iou.amountRequested, 2);
        }

        if (approvedDec.lte(0)) {
          throw Object.assign(new Error("Approved amount must be greater than 0.00."), {
            status: 422,
          });
        }
        if (approvedDec.gt(roundFinancial(iou.amountRequested, 2))) {
          if (!canOverrideAdvanceAmount) {
            throw Object.assign(
              new Error(
                "Forbidden: You do not have 'Override Advance Amount' permission to approve more than the requested amount."
              ),
              { status: 403 }
            );
          }
          if (trimmedOverrideReason.length < 3) {
            throw Object.assign(
              new Error("Provide a mandatory explanation when approving an amount higher than requested."),
              { status: 422 }
            );
          }
          extraData.advanceOverrideReason = trimmedOverrideReason;
        }

        // Persist component-level approvedAmount baseline for Additional Cost overrun detection
        if (existingComponents.length > 0) {
          const totalReqCompsDec = existingComponents.reduce(
            (sum: Decimal, rc: any) => sum.plus(roundFinancial(rc.requestedAmount || 0, 2)),
            new Decimal(0)
          );
          let allocatedRunning = new Decimal(0);
          for (let idx = 0; idx < existingComponents.length; idx++) {
            const rc = existingComponents[idx];
            let compApprovedDec: Decimal;
            if (explicitMap.has(rc.jobCostItemId)) {
              compApprovedDec = explicitMap.get(rc.jobCostItemId)!;
            } else if (totalReqCompsDec.gt(0)) {
              if (idx === existingComponents.length - 1) {
                compApprovedDec = roundFinancial(
                  Decimal.max(0, approvedDec.minus(allocatedRunning)),
                  2
                );
              } else {
                const ratio = roundFinancial(rc.requestedAmount || 0, 2).div(totalReqCompsDec);
                compApprovedDec = roundFinancial(approvedDec.mul(ratio), 2);
                allocatedRunning = allocatedRunning.plus(compApprovedDec);
              }
            } else if (existingComponents.length === 1) {
              compApprovedDec = approvedDec;
            } else {
              // Equal split fallback if legacy components lacked individual requestedAmount
              if (idx === existingComponents.length - 1) {
                compApprovedDec = roundFinancial(
                  Decimal.max(0, approvedDec.minus(allocatedRunning)),
                  2
                );
              } else {
                compApprovedDec = roundFinancial(approvedDec.div(existingComponents.length), 2);
                allocatedRunning = allocatedRunning.plus(compApprovedDec);
              }
            }

            await (tx.iouRequestedComponent as any).update({
              where: { id: rc.id },
              data: { approvedAmount: compApprovedDec.toFixed(2) },
            });
          }
        }

        nextStatus = "APPROVED";
        extraData.amountApproved = approvedDec.toFixed(2);
        extraData.approvedById = session.userId;
        extraData.approvedAt = now;
      } else if (action === "REJECT") {
        if (!canTransitionIouStatus(prevStatus, "REJECTED")) {
          throw Object.assign(
            new Error(`Only SUBMITTED IOUs can be rejected (current: ${prevStatus}).`),
            { status: 422 }
          );
        }
        if (!isAdmin && (iou.createdById === session.userId || iou.requestedById === session.userId)) {
          throw Object.assign(
            new Error("Segregation of Duties: Non-admin users cannot reject their own IOU."),
            { status: 403 }
          );
        }
        nextStatus = "REJECTED";
        extraData.rejectedById = session.userId;
        extraData.rejectedAt = now;
        extraData.rejectionReason = trimmedReason;
      } else if (action === "ISSUE") {
        if (!canTransitionIouStatus(prevStatus, "ISSUED")) {
          throw Object.assign(
            new Error(`Only APPROVED IOUs can be issued (current: ${prevStatus}).`),
            { status: 422 }
          );
        }
        const approvedDec = roundFinancial(iou.amountApproved, 2);
        const requestedDec = roundFinancial(iou.amountRequested, 2);
        const explicitIssuedMap = new Map<string, Decimal>();
        let explicitIssuedSum = new Decimal(0);
        if (componentIssuedAmounts && componentIssuedAmounts.length > 0) {
          for (const ci of componentIssuedAmounts) {
            const v = roundFinancial(ci.issuedAmount || 0, 2);
            explicitIssuedMap.set(ci.jobCostItemId, v);
            explicitIssuedSum = explicitIssuedSum.plus(v);
          }
        }
        const issuedDec =
          amountIssued !== undefined
            ? roundFinancial(amountIssued, 2)
            : explicitIssuedMap.size > 0 && explicitIssuedSum.gt(0)
            ? roundFinancial(explicitIssuedSum, 2)
            : approvedDec;
        if (issuedDec.lte(0)) {
          throw Object.assign(new Error("Issued amount must be greater than 0.00."), {
            status: 422,
          });
        }
        if (issuedDec.gt(approvedDec) || issuedDec.gt(requestedDec)) {
          if (!canOverrideAdvanceAmount) {
            throw Object.assign(
              new Error(
                `Issued amount (${issuedDec.toFixed(2)}) exceeds authorized/requested advance (${Decimal.min(approvedDec, requestedDec).toFixed(2)}) and requires "Override Advance Amount" permission.`
              ),
              { status: 403 }
            );
          }
          if (trimmedOverrideReason.length < 3) {
            throw Object.assign(
              new Error(
                `Mandatory explanation required when actual advance issued (${issuedDec.toFixed(2)}) exceeds approved/requested amount (${requestedDec.toFixed(2)}).`
              ),
              { status: 422 }
            );
          }
          extraData.advanceOverrideReason = trimmedOverrideReason;
        }
        let issuedAtDate = now;
        if (issueDate) {
          const parsedDate = parseDateKeyToUtcMidnight(issueDate);
          if (!parsedDate) {
            throw Object.assign(new Error("Invalid issue date."), { status: 422 });
          }
          issuedAtDate = parsedDate;
        }

        // Persist component-level Fund Issued allocation cleanly on each IouRequestedComponent
        if (caps.hasCompIssuedAmount) {
          const existingComponents: any[] = await (tx.iouRequestedComponent as any).findMany({
            where: { iouId: id },
            orderBy: [{ itemNumber: "asc" }, { createdAt: "asc" }],
          });
          if (existingComponents.length > 0) {
            const weightSum = existingComponents.reduce(
              (s: Decimal, rc: any) =>
                s.plus(
                  roundFinancial(
                    Number(rc.approvedAmount || 0) > 0
                      ? rc.approvedAmount
                      : Number(rc.requestedAmount || 0) > 0
                      ? rc.requestedAmount
                      : 0,
                    2
                  )
                ),
              new Decimal(0)
            );
            let runningIssued = new Decimal(0);
            for (let idx = 0; idx < existingComponents.length; idx++) {
              const rc = existingComponents[idx];
              let compIssuedDec: Decimal;
              if (explicitIssuedMap.has(rc.jobCostItemId)) {
                compIssuedDec = explicitIssuedMap.get(rc.jobCostItemId)!;
              } else if (existingComponents.length === 1) {
                compIssuedDec = issuedDec;
              } else if (weightSum.gt(0)) {
                if (idx === existingComponents.length - 1) {
                  compIssuedDec = roundFinancial(Decimal.max(0, issuedDec.minus(runningIssued)), 2);
                } else {
                  const w = roundFinancial(
                    Number(rc.approvedAmount || 0) > 0 ? rc.approvedAmount : rc.requestedAmount || 0,
                    2
                  );
                  compIssuedDec = roundFinancial(issuedDec.mul(w.div(weightSum)), 2);
                  runningIssued = runningIssued.plus(compIssuedDec);
                }
              } else {
                if (idx === existingComponents.length - 1) {
                  compIssuedDec = roundFinancial(Decimal.max(0, issuedDec.minus(runningIssued)), 2);
                } else {
                  compIssuedDec = roundFinancial(issuedDec.div(existingComponents.length), 2);
                  runningIssued = runningIssued.plus(compIssuedDec);
                }
              }

              await (tx.iouRequestedComponent as any).update({
                where: { id: rc.id },
                data: { issuedAmount: compIssuedDec.toFixed(2) },
              });
            }
          }
        }

        nextStatus = "ISSUED";
        extraData.amountIssued = issuedDec.toFixed(2);
        extraData.remainingBalance = issuedDec.toFixed(2);
        extraData.issueMethod = (issueMethod || "Cash").trim();
        extraData.issueReference = issueReference ? issueReference.trim() : null;
        extraData.issuedById = session.userId;
        extraData.issuedAt = issuedAtDate;
      } else if (action === "RETURN_TO_DRAFT") {
        if (!["SUBMITTED", "REJECTED"].includes(prevStatus)) {
          throw Object.assign(
            new Error(`Cannot return IOU in status "${prevStatus}" to Draft.`),
            { status: 422 }
          );
        }
        nextStatus = "DRAFT";
      } else if (action === "CANCEL") {
        if (prevStatus === "CANCELLED") {
          throw Object.assign(new Error("This IOU is already cancelled."), { status: 400 });
        }
        if (!["DRAFT", "SUBMITTED", "REJECTED", "APPROVED", "ISSUED"].includes(prevStatus)) {
          throw Object.assign(
            new Error(
              `Cannot cancel IOU in status "${prevStatus}" with active settlements or balances.`
            ),
            { status: 422 }
          );
        }
        const activeSettlements = (iou.settlements || []).filter(
          (s: any) => !["CANCELLED", "REJECTED"].includes(String(s.status).toUpperCase())
        );
        if (
          activeSettlements.length > 0 ||
          (iou.returns || []).length > 0 ||
          (iou.reimbursements || []).length > 0
        ) {
          throw Object.assign(
            new Error(
              "Cannot cancel this IOU because it has active/submitted/approved settlements, returns, or reimbursements. Cancel those records first."
            ),
            { status: 422 }
          );
        }
        nextStatus = "CANCELLED";
        extraData.amountIssued = "0.00";
        extraData.remainingBalance = "0.00";
        extraData.cancelledById = session.userId;
        extraData.cancelledAt = now;
        extraData.cancellationReason = trimmedReason;
      }

      const updated = await (tx.iou as any).update({
        where: { id },
        data: sanitizeIouWriteData(
          {
            status: nextStatus,
            ...extraData,
            updatedById: session.userId,
          },
          caps
        ),
        select: buildIouSelect(caps, {
          job: { select: { id: true, jobCode: true, name: true, clientName: true, status: true } },
          requestedBy: { select: { id: true, name: true, email: true } },
          createdBy: { select: { id: true, name: true, email: true } },
          approvedBy: { select: { id: true, name: true, email: true } },
          issuedBy: { select: { id: true, name: true, email: true } },
          rejectedBy: { select: { id: true, name: true, email: true } },
          cancelledBy: { select: { id: true, name: true, email: true } },
          reimbursements: { where: { status: "PAID" }, orderBy: { createdAt: "asc" } },
          ...buildIouEmployeeReimbursementPaymentsRelation(caps),
        }),
      });

      if (action === "SUBMIT") {
        await startApprovalWorkflowTx(tx, {
          moduleKey: "ious",
          operationKey: "IOU_APPROVAL",
          recordId: id,
          recordReference: iou.iouNumber,
          recordTitle: iou.purpose || iou.job?.name || iou.iouNumber,
          jobId: iou.jobId,
          submittedById: session.userId,
          comment: trimmedNotes || trimmedReason || null,
        });
      } else if (action === "APPROVE" || action === "REJECT") {
        const activeWf = await (tx.approvalWorkflow as any).findFirst({
          where: {
            moduleKey: "ious",
            operationKey: "IOU_APPROVAL",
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
            // Intermediate stage approved — revert IOU header status back to SUBMITTED until final stage passes
            await (tx.iou as any).update({
              where: { id },
              data: {
                status: "SUBMITTED",
                approvedById: null,
                approvedAt: null,
              },
              select: { id: true },
            });
            updated.status = "SUBMITTED";
            updated.approvedById = null;
            updated.approvedAt = null;
          }
        }
      } else if (action === "RETURN_TO_DRAFT" || action === "CANCEL") {
        const openWfs = await (tx.approvalWorkflow as any).findMany({
          where: {
            moduleKey: "ious",
            operationKey: "IOU_APPROVAL",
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

      const finalStatus = updated.status;

      await (tx.iouApprovalHistory as any).create({
        data: {
          iouId: id,
          userId: session.userId,
          action: finalStatus === "SUBMITTED" && action === "APPROVE" ? "STAGE_APPROVED" : action,
          previousStatus: prevStatus,
          newStatus: finalStatus,
          reason: trimmedReason || null,
          notes: trimmedNotes || null,
        },
      });

      const dynWf = await (tx.approvalWorkflow as any).findFirst({
        where: {
          moduleKey: "ious",
          operationKey: "IOU_APPROVAL",
          recordId: id,
        },
        orderBy: { cycleNumber: "desc" },
        include: WORKFLOW_DETAIL_INCLUDE,
      });
      updated._dynamicWorkflow = dynWf;

      await (tx.iouAuditLog as any).create({
        data: {
          iouId: id,
          userId: session.userId,
          action,
          reason: trimmedReason || null,
          previousData: {
            status: prevStatus,
            amountApproved: Number(iou.amountApproved),
            amountIssued: Number(iou.amountIssued),
          },
          newData: {
            status: nextStatus,
            amountApproved: Number(updated.amountApproved),
            amountIssued: Number(updated.amountIssued),
            issueMethod: updated.issueMethod,
            issueReference: updated.issueReference,
          },
        },
      });

      return updated;
    });

    await logAuditEvent({
      userId: session.userId,
      action: `IOU_${action}`,
      resource: "ious",
      resourceId: id,
      details: {
        iouNumber: updatedIou.iouNumber,
        status: updatedIou.status,
        amountApproved: Number(updatedIou.amountApproved),
        amountIssued: Number(updatedIou.amountIssued),
        reason: trimmedReason || undefined,
      },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `IOU ${updatedIou.iouNumber} transitioned to ${updatedIou.status}.`,
      data: {
        ...serializeIou(updatedIou),
        dynamicApprovalWorkflow: updatedIou._dynamicWorkflow
          ? serializeApprovalWorkflow(updatedIou._dynamicWorkflow)
          : null,
      },
    });
  } catch (err: any) {
    const statusCode = err?.status || 500;
    if (statusCode >= 500) {
      console.error(`POST /api/ious/${id}/workflow error:`, err);
    }
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to update IOU status." },
      { status: statusCode }
    );
  }
}
