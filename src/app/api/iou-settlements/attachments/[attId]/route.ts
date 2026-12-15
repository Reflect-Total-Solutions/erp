import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import {
  IOU_SETTLEMENTS_BUCKET,
  createAttachmentSignedUrl,
  deleteFromSupabaseStorage,
  downloadAttachmentFromStorage,
} from "@/lib/supabase";
import { canUserAccessSettlementRecord } from "@/lib/iou-helpers";

// GET /api/iou-settlements/attachments/[attId]
// Protected download / signed-URL endpoint (never exposes public bucket URLs)
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ attId: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const { attId } = await params;
  const { searchParams } = new URL(req.url);
  const action = searchParams.get("action") || "preview";

  try {
    const db = getPrisma();
    const att = await (db.iouSettlementAttachment as any).findUnique({
      where: { id: attId },
      include: {
        settlement: {
          include: {
            iou: { select: { requestedById: true } },
          },
        },
      },
    });

    if (!att || att.deletedAt || !att.settlement || att.settlement.deletedAt) {
      return NextResponse.json(
        { success: false, error: "Attachment not found." },
        { status: 404 }
      );
    }

    const vis = await canUserAccessSettlementRecord(
      session,
      att.settlement,
      "downloadAttachment"
    );
    if (!vis.allowed) {
      return NextResponse.json(
        { success: false, error: vis.reason || "Forbidden: Cannot access this attachment." },
        { status: 403 }
      );
    }

    const bucket = att.bucketName || IOU_SETTLEMENTS_BUCKET;

    if (action === "signed-url") {
      const signedUrl = await createAttachmentSignedUrl(att.storagePath, 3600, bucket);
      if (!signedUrl) {
        return NextResponse.json(
          { success: false, error: "Failed to generate signed URL." },
          { status: 500 }
        );
      }
      return NextResponse.json({
        success: true,
        signedUrl,
        fileName: att.fileName,
        mimeType: att.mimeType || "application/octet-stream",
        fileSize: att.fileSize,
      });
    }

    if (action === "download") {
      const dl = await downloadAttachmentFromStorage(att.storagePath, bucket);
      if (dl.success && dl.data) {
        const buf = await dl.data.arrayBuffer();
        const headers = new Headers();
        headers.set(
          "Content-Disposition",
          `attachment; filename="${encodeURIComponent(att.originalFileName || att.fileName)}"`
        );
        headers.set("Content-Type", att.mimeType || "application/octet-stream");
        headers.set("Content-Length", String(buf.byteLength));
        return new NextResponse(buf, { status: 200, headers });
      }
    }

    const signedUrl = await createAttachmentSignedUrl(att.storagePath, 3600, bucket);
    if (!signedUrl) {
      return NextResponse.json(
        { success: false, error: "Failed to generate preview URL." },
        { status: 500 }
      );
    }
    return NextResponse.redirect(signedUrl);
  } catch (err: any) {
    console.error(`GET /api/iou-settlements/attachments/${attId} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to access attachment." },
      { status: 500 }
    );
  }
}

// DELETE /api/iou-settlements/attachments/[attId]
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ attId: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canDel = await checkSessionPermission(session, "iouSettlements", "deleteAttachment");
  if (!canDel) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to delete attachments." },
      { status: 403 }
    );
  }

  const { attId } = await params;

  try {
    const db = getPrisma();
    const att = await (db.iouSettlementAttachment as any).findUnique({
      where: { id: attId },
      include: {
        settlement: {
          include: { iou: { select: { requestedById: true } } },
        },
      },
    });

    if (!att || att.deletedAt || !att.settlement || att.settlement.deletedAt) {
      return NextResponse.json({ success: false, error: "Attachment not found." }, { status: 404 });
    }

    const vis = await canUserAccessSettlementRecord(
      session,
      att.settlement,
      "deleteAttachment"
    );
    if (!vis.allowed) {
      return NextResponse.json({ success: false, error: vis.reason || "Forbidden." }, { status: 403 });
    }

    const attSt = String(att.settlement.status).toUpperCase();
    if (attSt === "APPROVED" || attSt === "PARTIALLY_APPROVED") {
      return NextResponse.json(
        {
          success: false,
          error:
            "Cannot delete supporting bills from an Approved settlement. Edit the settlement for re-approval or cancel it first.",
        },
        { status: 422 }
      );
    }

    await db.$transaction(async (tx) => {
      await (tx.iouSettlementAttachment as any).update({
        where: { id: attId },
        data: { deletedAt: new Date() },
      });

      await (tx.iouSettlementAuditLog as any).create({
        data: {
          settlementId: att.settlementId,
          iouId: att.settlement.iouId,
          userId: session.userId,
          action: "ATTACHMENT_DELETE",
          previousData: {
            attachmentId: att.id,
            fileName: att.fileName,
            scope: att.scope,
          },
        },
      });
    });

    // Controlled storage object cleanup after DB soft-delete succeeds
    await deleteFromSupabaseStorage(
      att.storagePath,
      att.bucketName || IOU_SETTLEMENTS_BUCKET
    ).catch((e) => console.warn("Failed to remove storage object on attachment delete:", e));

    await logAuditEvent({
      userId: session.userId,
      action: "DELETE_IOU_SETTLEMENT_ATTACHMENT",
      resource: "iouSettlements",
      resourceId: att.settlementId,
      details: { attachmentId: attId, fileName: att.fileName },
      req,
    });

    return NextResponse.json({
      success: true,
      message: `Attachment "${att.fileName}" deleted.`,
    });
  } catch (err: any) {
    console.error(`DELETE /api/iou-settlements/attachments/${attId} error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to delete attachment." },
      { status: 500 }
    );
  }
}
