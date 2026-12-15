import { NextRequest, NextResponse } from "next/server";
import { getPrisma, supportsIouRequestedComponents } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { roundFinancial } from "@/lib/financial";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import { iouUpdateSchema } from "@/lib/validations/iou";
import { isJobEligibleForIou, validateSelectedJobComponentIds } from "@/lib/iou-calculations";
import {
  buildIouEmployeeReimbursementPaymentsRelation,
  canUserAccessIouRecord,
  getJobCostItemsWithSettlementStatus,
  hydrateIouRequestedComponentsFallback,
  serializeIou,
  syncIouRequestedComponentsTx,
} from "@/lib/iou-helpers";
import { WORKFLOW_DETAIL_INCLUDE, serializeApprovalWorkflow } from "@/lib/approval-engine";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
  sanitizeIouWriteData,
} from "@/lib/db-schema-compat";

// GET /api/ious/[id]
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const { id } = await params;
  const db = getPrisma();
  const supportsReqComponents = supportsIouRequestedComponents(db);

  try {
    const caps = await getDbSchemaCapabilities(db);
    const iou = await (db.iou as any).findFirst({
      where: { id, deletedAt: null },
      select: buildIouSelect(caps, {
        job: {
          select: {
            id: true,
            jobCode: true,
            name: true,
            clientName: true,
            status: true,
            date: true,
            grandTotal: true,
            totalCost: true,
          },
        },
        requestedBy: { select: { id: true, name: true, email: true, department: true, jobTitle: true } },
        createdBy: { select: { id: true, name: true, email: true } },
        updatedBy: { select: { id: true, name: true, email: true } },
        submittedBy: { select: { id: true, name: true, email: true } },
        approvedBy: { select: { id: true, name: true, email: true } },
        rejectedBy: { select: { id: true, name: true, email: true } },
        issuedBy: { select: { id: true, name: true, email: true } },
        cancelledBy: { select: { id: true, name: true, email: true } },
        ...(supportsReqComponents
          ? {
              requestedComponents: {
                orderBy: [{ itemNumber: "asc" }, { createdAt: "asc" }],
                include: {
                  jobCostCategory: { select: { id: true, name: true } },
                  jobCostItem: {
                    select: {
                      id: true,
                      itemNumber: true,
                      description: true,
                      rcNrc: true,
                      quantity: true,
                      rate: true,
                      totalCost: true,
                    },
                  },
                },
              },
            }
          : {}),
        settlements: {
          where: { deletedAt: null },
          orderBy: { createdAt: "desc" },
          select: buildIouSettlementSelect(caps, {
            employee: { select: { id: true, name: true, email: true } },
            approvedBy: { select: { id: true, name: true } },
            submittedBy: { select: { id: true, name: true } },
            items: {
              orderBy: { rowNumber: "asc" },
              select: buildIouSettlementItemSelect(caps, {
                attachments: { where: { deletedAt: null } },
              }),
            },
            attachments: { where: { deletedAt: null } },
          }),
        },
        returns: {
          orderBy: { createdAt: "desc" },
          include: {
            receivedBy: { select: { id: true, name: true } },
            returnedBy: { select: { id: true, name: true } },
            cancelledBy: { select: { id: true, name: true } },
          },
        },
        reimbursements: {
          orderBy: { createdAt: "desc" },
          include: {
            settlement: { select: { id: true, settlementNumber: true } },
            employee: { select: { id: true, name: true } },
            authorizedBy: { select: { id: true, name: true } },
            paidBy: { select: { id: true, name: true } },
            cancelledBy: { select: { id: true, name: true } },
          },
        },
        ...buildIouEmployeeReimbursementPaymentsRelation(caps),
        approvalHistory: {
          orderBy: { createdAt: "desc" },
          include: { user: { select: { id: true, name: true, email: true } } },
        },
        auditLogs: {
          orderBy: { createdAt: "desc" },
          include: { user: { select: { id: true, name: true, email: true } } },
        },
      }),
    });

    if (!iou) {
      return NextResponse.json({ success: false, error: "IOU not found." }, { status: 404 });
    }

    const accessCheck = await canUserAccessIouRecord(session, iou, "view");
    if (!accessCheck.allowed) {
      return NextResponse.json(
        { success: false, error: accessCheck.reason || "Forbidden." },
        { status: 403 }
      );
    }

    const hydratedIou = supportsReqComponents
      ? iou
      : (await hydrateIouRequestedComponentsFallback(db, [iou]))[0];

    const jobComponents = await getJobCostItemsWithSettlementStatus(iou.jobId, null, db);

    const dynWf = await db.approvalWorkflow.findFirst({
      where: {
        moduleKey: "ious",
        operationKey: "IOU_APPROVAL",
        recordId: iou.id,
      },
      orderBy: { cycleNumber: "desc" },
      include: WORKFLOW_DETAIL_INCLUDE,
    });

    return NextResponse.json({
      success: true,
      data: {
        ...serializeIou(hydratedIou),
        dynamicApprovalWorkflow: dynWf ? serializeApprovalWorkflow(dynWf) : null,
      },
      jobComponents: jobComponents
        ? { job: jobComponents.job, categories: jobComponents.categories }
        : null,
    });
  } catch (err: any) {
    console.error(`GET /api/ious/${id} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to load IOU details." },
      { status: 500 }
    );
  }
}

// PATCH /api/ious/[id]
export async function PATCH(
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

  const parsed = iouUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Validation failed.", issues: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }

  try {
    const db = getPrisma();
    const supportsReqComponents = supportsIouRequestedComponents(db);
    const caps = await getDbSchemaCapabilities(db);
    const existing = await (db.iou as any).findFirst({
      where: { id, deletedAt: null },
      select: buildIouSelect(caps, {
        job: { select: { id: true, jobCode: true, name: true } },
        requestedBy: { select: { id: true, name: true } },
        ...(supportsReqComponents
          ? { requestedComponents: { select: { jobCostItemId: true } } }
          : {}),
      }),
    });

    if (!existing) {
      return NextResponse.json({ success: false, error: "IOU not found." }, { status: 404 });
    }

    const accessCheck = await canUserAccessIouRecord(session, existing, "edit");
    if (!accessCheck.allowed) {
      return NextResponse.json(
        { success: false, error: accessCheck.reason || "Forbidden." },
        { status: 403 }
      );
    }

    if (!["DRAFT", "REJECTED"].includes(String(existing.status).toUpperCase())) {
      return NextResponse.json(
        {
          success: false,
          error: `Only DRAFT or REJECTED IOUs can be edited (current status: ${existing.status}).`,
        },
        { status: 422 }
      );
    }

    const nextJobId = parsed.data.jobId || existing.jobId;
    const nextRequestedById = parsed.data.requestedById || existing.requestedById;
    const nextPurpose = parsed.data.purpose ?? existing.purpose;
    const nextNotes = parsed.data.notes !== undefined ? parsed.data.notes : existing.notes;
    const nextAmtDec =
      parsed.data.componentAllocations && parsed.data.componentAllocations.length > 0
        ? roundFinancial(
            parsed.data.componentAllocations.reduce(
              (acc, c) => acc + Number(c.requestedAmount || 0),
              0
            ),
            2
          )
        : parsed.data.amountRequested !== undefined
        ? roundFinancial(parsed.data.amountRequested, 2)
        : roundFinancial(existing.amountRequested, 2);

    let nextDateObj = existing.iouDate;
    if (parsed.data.iouDate) {
      const dk = toDateKey(parsed.data.iouDate);
      const parsedDate = parseDateKeyToUtcMidnight(dk);
      if (!parsedDate) {
        return NextResponse.json(
          { success: false, error: "Valid IOU Date (YYYY-MM-DD) is required." },
          { status: 422 }
        );
      }
      nextDateObj = parsedDate;
    }

    const nextJob = await db.job.findUnique({
      where: { id: nextJobId },
      select: {
        id: true,
        status: true,
        deletedAt: true,
        costItems: {
          orderBy: { sortOrder: "asc" },
          include: {
            category: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (nextJobId !== existing.jobId) {
      if (!nextJob || !isJobEligibleForIou(nextJob.status, nextJob.deletedAt)) {
        return NextResponse.json(
          { success: false, error: "Selected Job is invalid or not Approved." },
          { status: 422 }
        );
      }
    }

    const shouldUpdateComponents =
      parsed.data.componentAllocations !== undefined ||
      parsed.data.selectedCostItemIds !== undefined ||
      nextJobId !== existing.jobId;
    let nextSelectedComponents: any[] | null = null;
    const requestedAllocMap = new Map<string, number>();
    if (shouldUpdateComponents) {
      const effectiveIds =
        parsed.data.componentAllocations && parsed.data.componentAllocations.length > 0
          ? Array.from(new Set(parsed.data.componentAllocations.map((a) => a.jobCostItemId)))
          : parsed.data.selectedCostItemIds ?? [];
      const compValidation = validateSelectedJobComponentIds({
        selectedCostItemIds: effectiveIds,
        jobCostItems: nextJob?.costItems || [],
      });
      if (!compValidation.valid) {
        return NextResponse.json(
          { success: false, error: compValidation.error },
          { status: 422 }
        );
      }
      if (parsed.data.componentAllocations && parsed.data.componentAllocations.length > 0) {
        const isAdmin = session.roles?.some((r) => r.toLowerCase() === "admin");
        const canAdjustRequested =
          Boolean(isAdmin) || (await checkSessionPermission(session, "ious", "overrideAdvanceAmount"));
        const origMap = new Map<string, number>();
        for (const c of compValidation.items) {
          origMap.set(c.id, roundFinancial(c.totalCost || 0, 2).toNumber());
        }
        for (const a of parsed.data.componentAllocations) {
          if (Number(a.requestedAmount || 0) <= 0) {
            return NextResponse.json(
              {
                success: false,
                error: "Each selected component must have a requested IOU amount greater than 0.00.",
              },
              { status: 422 }
            );
          }
          const amtNum = roundFinancial(a.requestedAmount, 2).toNumber();
          const expectedOrig = origMap.get(a.jobCostItemId) ?? 0;
          if (Math.abs(amtNum - expectedOrig) > 0.01 && !canAdjustRequested) {
            return NextResponse.json(
              {
                success: false,
                error: `Requested amount must match Job Cost Component original amount (LKR ${expectedOrig.toFixed(
                  2
                )}) unless authorized for advance adjustment.`,
              },
              { status: 403 }
            );
          }
          requestedAllocMap.set(a.jobCostItemId, amtNum);
        }
      } else if (compValidation.items.length > 0) {
        for (const c of compValidation.items) {
          const compOrig = roundFinancial(c.totalCost || 0, 2).toNumber();
          if (compOrig > 0) requestedAllocMap.set(c.id, compOrig);
        }
      }
      nextSelectedComponents = compValidation.items;
    }

    if (nextRequestedById !== existing.requestedById) {
      const usr = await db.user.findUnique({
        where: { id: nextRequestedById },
        select: { id: true, isActive: true, deletedAt: true },
      });
      if (!usr || usr.deletedAt || !usr.isActive) {
        return NextResponse.json(
          { success: false, error: "Selected employee account is invalid or inactive." },
          { status: 422 }
        );
      }
    }

    const hydratedExisting = supportsReqComponents
      ? existing
      : (await hydrateIouRequestedComponentsFallback(db, [existing]))[0];

    const previousSnapshot = {
      jobId: existing.jobId,
      requestedById: existing.requestedById,
      iouDate: toDateKey(existing.iouDate),
      amountRequested: Number(existing.amountRequested),
      purpose: existing.purpose,
      notes: existing.notes,
      status: existing.status,
      selectedCostItemIds: (hydratedExisting.requestedComponents || []).map(
        (c: any) => c.jobCostItemId
      ),
    };

    const updated = await db.$transaction(async (tx) => {
      if (nextSelectedComponents !== null) {
        await syncIouRequestedComponentsTx(tx, {
          iouId: id,
          jobId: nextJobId,
          components: nextSelectedComponents,
          requestedAmountsByItemId: requestedAllocMap.size > 0 ? requestedAllocMap : undefined,
          replaceExisting: true,
          useOrm: supportsReqComponents,
        });
      }

      const res = await (tx.iou as any).update({
        where: { id },
        data: sanitizeIouWriteData(
          {
            jobId: nextJobId,
            requestedById: nextRequestedById,
            iouDate: nextDateObj,
            amountRequested: nextAmtDec.toFixed(2),
            purpose: nextPurpose,
            notes: nextNotes,
            updatedById: session.userId,
          },
          caps
        ),
        select: buildIouSelect(caps, {
          job: { select: { id: true, jobCode: true, name: true, clientName: true, status: true } },
          requestedBy: { select: { id: true, name: true, email: true } },
          createdBy: { select: { id: true, name: true, email: true } },
        }),
      });

      await (tx.iouAuditLog as any).create({
        data: {
          iouId: id,
          userId: session.userId,
          action: "EDIT",
          previousData: previousSnapshot,
          newData: {
            jobId: nextJobId,
            requestedById: nextRequestedById,
            iouDate: toDateKey(nextDateObj),
            amountRequested: nextAmtDec.toNumber(),
            purpose: nextPurpose,
            notes: nextNotes,
            status: res.status,
            selectedCostItemIds:
              nextSelectedComponents !== null
                ? nextSelectedComponents.map((c: any) => c.id)
                : previousSnapshot.selectedCostItemIds,
          },
        },
      });

      return res;
    });

    const [hydratedUpdated] = await hydrateIouRequestedComponentsFallback(db, [updated]);

    await logAuditEvent({
      userId: session.userId,
      action: "EDIT_IOU",
      resource: "ious",
      resourceId: id,
      details: { iouNumber: existing.iouNumber, amountRequested: nextAmtDec.toNumber() },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `IOU ${updated.iouNumber} updated.`,
      data: serializeIou(hydratedUpdated),
    });
  } catch (err: any) {
    console.error(`PATCH /api/ious/${id} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to update IOU." },
      { status: 500 }
    );
  }
}

// DELETE /api/ious/[id]
export async function DELETE(
  req: NextRequest,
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
    const existing = await (db.iou as any).findFirst({
      where: { id, deletedAt: null },
      select: buildIouSelect(caps, {
        settlements: { where: { deletedAt: null }, select: { id: true } },
        returns: { where: { status: "RECORDED" }, select: { id: true } },
        reimbursements: { where: { status: { not: "CANCELLED" } }, select: { id: true } },
      }),
    });

    if (!existing) {
      return NextResponse.json({ success: false, error: "IOU not found." }, { status: 404 });
    }

    const canDelete = await checkSessionPermission(session, "ious", "delete");
    if (!canDelete) {
      return NextResponse.json(
        { success: false, error: "Forbidden: You do not have permission to delete IOUs." },
        { status: 403 }
      );
    }

    const vis = await canUserAccessIouRecord(session, existing, "delete");
    if (!vis.allowed) {
      return NextResponse.json({ success: false, error: vis.reason || "Forbidden." }, { status: 403 });
    }

    if (!["DRAFT", "CANCELLED", "REJECTED"].includes(String(existing.status).toUpperCase())) {
      return NextResponse.json(
        {
          success: false,
          error: `Issued, Approved, or Settled IOUs cannot be deleted (current status: ${existing.status}). Cancel first if eligible.`,
        },
        { status: 422 }
      );
    }

    if (
      existing.settlements.length > 0 ||
      existing.returns.length > 0 ||
      existing.reimbursements.length > 0
    ) {
      return NextResponse.json(
        {
          success: false,
          error: "Cannot delete an IOU that has linked settlements, returns, or reimbursements.",
        },
        { status: 422 }
      );
    }

    await db.$transaction(async (tx) => {
      await (tx.iou as any).update({
        where: { id },
        data: { deletedAt: new Date(), updatedById: session.userId },
        select: { id: true },
      });
      await (tx.iouAuditLog as any).create({
        data: {
          iouId: id,
          userId: session.userId,
          action: "SOFT_DELETE",
          previousData: { status: existing.status },
          newData: { deletedAt: new Date().toISOString() },
        },
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action: "DELETE_IOU",
      resource: "ious",
      resourceId: id,
      details: { iouNumber: existing.iouNumber },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `IOU ${existing.iouNumber} deleted.`,
    });
  } catch (err: any) {
    console.error(`DELETE /api/ious/${id} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to delete IOU." },
      { status: 500 }
    );
  }
}
