import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import {
  IOU_SETTLEMENTS_BUCKET,
  createAttachmentSignedUrl,
  downloadAttachmentFromStorage,
} from "@/lib/supabase";
import { iouReimbursementActionSchema } from "@/lib/validations/iou";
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

// GET /api/ious/[id]/reimbursements/[reimbursementId]
// Protected access for reimbursement payment proof attachment
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; reimbursementId: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const { id, reimbursementId } = await params;
  const { searchParams } = new URL(req.url);
  const action = searchParams.get("action") || "preview";

  try {
    const db = getPrisma();
    const rmb = await (db.iouReimbursement as any).findUnique({
      where: { id: reimbursementId },
      include: { iou: true },
    });

    if (!rmb || rmb.iouId !== id || rmb.iou?.deletedAt) {
      return NextResponse.json(
        { success: false, error: "Reimbursement record not found." },
        { status: 404 }
      );
    }

    const vis = await canUserAccessIouRecord(session, rmb.iou, "view");
    if (!vis.allowed) {
      return NextResponse.json(
        { success: false, error: vis.reason || "Forbidden." },
        { status: 403 }
      );
    }

    if (!rmb.attachmentStoragePath) {
      return NextResponse.json(
        { success: false, error: "No attachment uploaded for this reimbursement." },
        { status: 404 }
      );
    }

    const bucket = rmb.attachmentBucket || IOU_SETTLEMENTS_BUCKET;

    if (action === "signed-url") {
      const signedUrl = await createAttachmentSignedUrl(rmb.attachmentStoragePath, 3600, bucket);
      if (!signedUrl) {
        return NextResponse.json(
          { success: false, error: "Failed to generate signed URL." },
          { status: 500 }
        );
      }
      return NextResponse.json({
        success: true,
        signedUrl,
        fileName: rmb.attachmentName || "reimbursement-proof",
        mimeType: rmb.attachmentMimeType || "application/octet-stream",
        fileSize: rmb.attachmentSize || "—",
      });
    }

    if (action === "download") {
      const dl = await downloadAttachmentFromStorage(rmb.attachmentStoragePath, bucket);
      if (dl.success && dl.data) {
        const buf = await dl.data.arrayBuffer();
        const headers = new Headers();
        headers.set(
          "Content-Disposition",
          `attachment; filename="${encodeURIComponent(rmb.attachmentName || "reimbursement-proof")}"`
        );
        headers.set("Content-Type", rmb.attachmentMimeType || "application/octet-stream");
        headers.set("Content-Length", String(buf.byteLength));
        return new NextResponse(buf, { status: 200, headers });
      }
    }

    const signedUrl = await createAttachmentSignedUrl(rmb.attachmentStoragePath, 3600, bucket);
    if (!signedUrl) {
      return NextResponse.json(
        { success: false, error: "Failed to generate signed URL." },
        { status: 500 }
      );
    }
    return NextResponse.redirect(signedUrl);
  } catch (err: any) {
    console.error("GET reimbursement attachment error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to retrieve attachment." },
      { status: 500 }
    );
  }
}

// PATCH /api/ious/[id]/reimbursements/[reimbursementId]
// Actions: APPROVE | MARK_PAID | CANCEL
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; reimbursementId: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canManage = await checkSessionPermission(session, "ious", "recordReimbursement");
  if (!canManage) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to manage reimbursements." },
      { status: 403 }
    );
  }

  const { id, reimbursementId } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = iouReimbursementActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "Validation failed.", issues: parsed.error.flatten().fieldErrors },
      { status: 422 }
    );
  }

  const { action, paymentDate, paymentMethod, referenceNumber, reason, notes } = parsed.data;
  if (action === "CANCEL" && (!reason || reason.trim().length < 3)) {
    return NextResponse.json(
      { success: false, error: "Cancellation reason is mandatory (min 3 characters)." },
      { status: 422 }
    );
  }

  try {
    const db = getPrisma();
    const updatedIou = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ious" WHERE id = ${id} FOR UPDATE`;

      const rmb = await (tx.iouReimbursement as any).findUnique({
        where: { id: reimbursementId },
        include: { iou: true },
      });

      if (!rmb || rmb.iouId !== id || rmb.iou?.deletedAt) {
        throw Object.assign(new Error("Reimbursement record not found."), { status: 404 });
      }

      const accessCheck = await canUserAccessIouRecord(session, rmb.iou, "recordReimbursement");
      if (!accessCheck.allowed) {
        throw Object.assign(new Error(accessCheck.reason || "Forbidden."), { status: 403 });
      }

      const now = new Date();
      const prevStatus = String(rmb.status).toUpperCase();
      const updateData: Record<string, any> = {};

      if (action === "APPROVE") {
        if (prevStatus !== "PENDING") {
          throw Object.assign(new Error(`Only PENDING reimbursements can be approved (current: ${prevStatus}).`), { status: 422 });
        }
        updateData.status = "APPROVED";
        updateData.authorizedById = session.userId;
        updateData.authorizedAt = now;
        if (notes !== undefined) updateData.notes = notes;
      } else if (action === "MARK_PAID") {
        if (!["PENDING", "APPROVED"].includes(prevStatus)) {
          throw Object.assign(new Error(`Cannot mark reimbursement in status "${prevStatus}" as paid.`), { status: 422 });
        }
        const dk = toDateKey(paymentDate || new Date());
        const payDateObj = parseDateKeyToUtcMidnight(dk);
        if (!payDateObj) {
          throw Object.assign(new Error("Valid payment date is required."), { status: 422 });
        }
        updateData.status = "PAID";
        updateData.paymentDate = payDateObj;
        updateData.paymentMethod = paymentMethod || rmb.paymentMethod || "Bank Transfer";
        updateData.referenceNumber = referenceNumber ?? rmb.referenceNumber;
        updateData.paidById = session.userId;
        updateData.paidAt = now;
        if (!rmb.authorizedById) {
          updateData.authorizedById = session.userId;
          updateData.authorizedAt = now;
        }
        if (notes !== undefined) updateData.notes = notes;
      } else if (action === "CANCEL") {
        if (prevStatus === "CANCELLED") {
          throw Object.assign(new Error("Reimbursement is already cancelled."), { status: 400 });
        }
        updateData.status = "CANCELLED";
        updateData.cancelledById = session.userId;
        updateData.cancelledAt = now;
        updateData.cancellationReason = reason!.trim();
      }

      await (tx.iouReimbursement as any).update({
        where: { id: reimbursementId },
        data: updateData,
      });

      const { iou: recalculated } = await recalculateIouFinancesTx(id, tx);

      await (tx.iouAuditLog as any).create({
        data: {
          iouId: id,
          userId: session.userId,
          action: `REIMBURSEMENT_${action}`,
          reason: reason?.trim() || null,
          previousData: { reimbursementNumber: rmb.reimbursementNumber, status: prevStatus },
          newData: {
            reimbursementNumber: rmb.reimbursementNumber,
            status: updateData.status,
            iouStatus: recalculated.status,
            reimbursementDue: Number(recalculated.reimbursementDue),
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
        }),
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action: `IOU_REIMBURSEMENT_${action}`,
      resource: "ious",
      resourceId: id,
      details: { reimbursementId, action, reason: reason || undefined },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `Reimbursement ${action.toLowerCase().replace("_", " ")} completed.`,
      data: serializeIou(updatedIou),
    });
  } catch (err: any) {
    const statusCode = err?.status || 500;
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to update reimbursement." },
      { status: statusCode }
    );
  }
}
