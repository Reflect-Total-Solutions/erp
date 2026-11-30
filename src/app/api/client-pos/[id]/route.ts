import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { roundFinancial } from "@/lib/financial";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import { clientPoUpdateSchema } from "@/lib/validations/client-po";
import {
  canUserAccessClientPoRecord,
  computeClientPoEffectiveStatus,
  serializeClientPo,
} from "@/lib/client-po-helpers";

// GET /api/client-pos/[id]
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canView = await checkSessionPermission(session, "clientPos", "view");
  if (!canView) {
    return NextResponse.json({ success: false, error: "Forbidden." }, { status: 403 });
  }

  const { id } = await params;

  try {
    const db = getPrisma();
    const po = await db.clientPo.findFirst({
      where: { id, deletedAt: null },
      include: {
        job: {
          select: {
            id: true,
            jobCode: true,
            name: true,
            clientName: true,
            status: true,
            grandTotal: true,
            submittedById: true,
          },
        },
        createdBy: { select: { id: true, name: true, email: true } },
        updatedBy: { select: { id: true, name: true, email: true } },
        cancelledBy: { select: { id: true, name: true, email: true } },
        auditLogs: {
          orderBy: { createdAt: "desc" },
          include: { user: { select: { id: true, name: true } } },
        },
      },
    });

    if (!po) {
      return NextResponse.json({ success: false, error: "Client PO not found." }, { status: 404 });
    }

    const canAccess = await canUserAccessClientPoRecord(session, po);
    if (!canAccess) {
      return NextResponse.json(
        { success: false, error: "Forbidden: This Client PO is outside your visibility scope." },
        { status: 403 }
      );
    }

    return NextResponse.json({
      success: true,
      data: serializeClientPo(po),
    });
  } catch (err: any) {
    console.error(`GET /api/client-pos/${id} error:`, err);
    return NextResponse.json({ success: false, error: "Failed to load Client PO." }, { status: 500 });
  }
}

// PATCH /api/client-pos/[id]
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

  const parsed = clientPoUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Validation failed.", issues: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }

  const { action, poNumber, poDate, expiryDate, poValue, description, reason } = parsed.data;
  const requiredPerm = action === "CANCEL" ? "cancel" : "edit";
  const hasPerm = await checkSessionPermission(session, "clientPos", requiredPerm);
  if (!hasPerm) {
    return NextResponse.json(
      { success: false, error: `Forbidden: You lack permission to ${requiredPerm} Client POs.` },
      { status: 403 }
    );
  }

  if (action === "CANCEL" && (!reason || reason.trim().length < 3)) {
    return NextResponse.json(
      { success: false, error: "A cancellation reason (minimum 3 characters) is required." },
      { status: 422 }
    );
  }

  try {
    const db = getPrisma();
    const existing = await db.clientPo.findFirst({
      where: { id, deletedAt: null },
      include: { job: { select: { id: true, jobCode: true, submittedById: true } } },
    });

    if (!existing) {
      return NextResponse.json({ success: false, error: "Client PO not found." }, { status: 404 });
    }

    const canAccess = await canUserAccessClientPoRecord(session, existing);
    if (!canAccess) {
      return NextResponse.json({ success: false, error: "Forbidden." }, { status: 403 });
    }

    const now = new Date();
    let updateData: Record<string, any> = { updatedById: session.userId };
    let auditAction = "EDIT";

    if (action === "CANCEL") {
      updateData = {
        ...updateData,
        status: "CANCELLED",
        cancelledById: session.userId,
        cancelledAt: now,
        cancellationReason: reason?.trim(),
      };
      auditAction = "CANCEL";
    } else if (action === "RESTORE") {
      const nextStatus = computeClientPoEffectiveStatus("ACTIVE", existing.expiryDate).status;
      updateData = {
        ...updateData,
        status: nextStatus,
        cancelledById: null,
        cancelledAt: null,
        cancellationReason: null,
      };
      auditAction = "RESTORE";
    } else {
      const nextPoNumber = poNumber?.trim() || existing.poNumber;
      if (nextPoNumber.toLowerCase() !== existing.poNumber.toLowerCase()) {
        const dup = await db.clientPo.findFirst({
          where: {
            id: { not: id },
            jobId: existing.jobId,
            deletedAt: null,
            status: { not: "CANCELLED" },
            poNumber: { equals: nextPoNumber, mode: "insensitive" },
          },
          select: { id: true },
        });
        if (dup) {
          return NextResponse.json(
            {
              success: false,
              error: `Client PO Number "${nextPoNumber}" already exists on this Job.`,
            },
            { status: 409 }
          );
        }
      }

      let nextExpiryDate = existing.expiryDate;
      if (expiryDate) {
        const d = parseDateKeyToUtcMidnight(toDateKey(expiryDate));
        if (!d) {
          return NextResponse.json({ success: false, error: "Invalid Expiry Date." }, { status: 422 });
        }
        nextExpiryDate = d;
      }

      let nextPoDate = existing.poDate;
      if (poDate !== undefined) {
        nextPoDate = poDate ? parseDateKeyToUtcMidnight(toDateKey(poDate)) : null;
      }

      const nextStatus = computeClientPoEffectiveStatus(existing.status, nextExpiryDate).status;

      updateData = {
        ...updateData,
        poNumber: nextPoNumber,
        poDate: nextPoDate,
        expiryDate: nextExpiryDate,
        poValue:
          poValue !== undefined ? roundFinancial(poValue, 2).toFixed(2) : existing.poValue,
        description: description !== undefined ? description : existing.description,
        status: existing.status === "CANCELLED" ? "CANCELLED" : nextStatus,
      };
    }

    const updated = await db.$transaction(async (tx) => {
      await tx.clientPo.update({ where: { id }, data: updateData });
      await tx.clientPoAuditLog.create({
        data: {
          clientPoId: id,
          userId: session.userId,
          action: auditAction,
          reason: reason?.trim() || null,
          previousData: {
            poNumber: existing.poNumber,
            expiryDate: toDateKey(existing.expiryDate),
            poValue: Number(existing.poValue),
            status: existing.status,
          },
          newData: {
            poNumber: updateData.poNumber ?? existing.poNumber,
            expiryDate: toDateKey(updateData.expiryDate ?? existing.expiryDate),
            poValue: Number(updateData.poValue ?? existing.poValue),
            status: updateData.status ?? existing.status,
          },
        },
      });
      return tx.clientPo.findUnique({
        where: { id },
        include: {
          job: {
            select: {
              id: true,
              jobCode: true,
              name: true,
              clientName: true,
              status: true,
              grandTotal: true,
            },
          },
          createdBy: { select: { id: true, name: true } },
          updatedBy: { select: { id: true, name: true } },
          cancelledBy: { select: { id: true, name: true } },
          auditLogs: {
            orderBy: { createdAt: "desc" },
            include: { user: { select: { id: true, name: true } } },
          },
        },
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action: `CLIENT_PO_${auditAction}`,
      resource: "clientPos",
      resourceId: id,
      details: { poNumber: updated!.poNumber, status: updated!.status, reason: reason || null },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `Client PO "${updated!.poNumber}" updated successfully.`,
      data: serializeClientPo(updated),
    });
  } catch (err: any) {
    console.error(`PATCH /api/client-pos/${id} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to update Client PO." },
      { status: 500 }
    );
  }
}

// DELETE /api/client-pos/[id] (soft delete)
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canDelete = await checkSessionPermission(session, "clientPos", "delete");
  if (!canDelete) {
    return NextResponse.json({ success: false, error: "Forbidden." }, { status: 403 });
  }

  const { id } = await params;

  try {
    const db = getPrisma();
    const existing = await db.clientPo.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, poNumber: true },
    });
    if (!existing) {
      return NextResponse.json({ success: false, error: "Client PO not found." }, { status: 404 });
    }

    await db.clientPo.update({
      where: { id },
      data: { deletedAt: new Date(), updatedById: session.userId },
    });

    await logAuditEvent({
      userId: session.userId,
      action: "DELETE_CLIENT_PO",
      resource: "clientPos",
      resourceId: id,
      details: { poNumber: existing.poNumber },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `Client PO "${existing.poNumber}" moved to trash.`,
    });
  } catch (err: any) {
    console.error(`DELETE /api/client-pos/${id} error:`, err);
    return NextResponse.json({ success: false, error: "Failed to delete Client PO." }, { status: 500 });
  }
}
