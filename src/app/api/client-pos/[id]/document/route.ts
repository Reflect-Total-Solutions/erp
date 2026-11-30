import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import {
  CLIENT_POS_BUCKET,
  createAttachmentSignedUrl,
  downloadAttachmentFromStorage,
} from "@/lib/supabase";
import { canUserAccessClientPoRecord } from "@/lib/client-po-helpers";

// GET /api/client-pos/[id]/document
// Protected download / signed-URL endpoint for private Client PO documents
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canDownload =
    (await checkSessionPermission(session, "clientPos", "downloadAttachment")) ||
    (await checkSessionPermission(session, "clientPos", "view"));
  if (!canDownload) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You lack permission to download Client PO documents." },
      { status: 403 }
    );
  }

  const { id } = await params;
  const action = req.nextUrl.searchParams.get("action") || "download";

  try {
    const db = getPrisma();
    const po = await db.clientPo.findFirst({
      where: { id, deletedAt: null },
      include: {
        job: { select: { id: true, submittedById: true } },
      },
    });

    if (!po) {
      return NextResponse.json({ success: false, error: "Client PO not found." }, { status: 404 });
    }

    const canAccess = await canUserAccessClientPoRecord(session, po);
    if (!canAccess) {
      return NextResponse.json(
        { success: false, error: "Forbidden: Client PO is outside your visibility scope." },
        { status: 403 }
      );
    }

    const bucket = po.bucketName || CLIENT_POS_BUCKET;

    if (action === "signed-url") {
      const signedUrl = await createAttachmentSignedUrl(po.storagePath, 3600, bucket);
      if (!signedUrl) {
        return NextResponse.json(
          { success: false, error: "Failed to generate signed URL." },
          { status: 500 }
        );
      }
      return NextResponse.json({
        success: true,
        signedUrl,
        fileName: po.originalFileName || po.fileName,
        mimeType: po.mimeType || "application/octet-stream",
        fileSize: po.fileSize,
      });
    }

    if (action === "download") {
      const dl = await downloadAttachmentFromStorage(po.storagePath, bucket);
      if (dl.success && dl.data) {
        const buf = await dl.data.arrayBuffer();
        await logAuditEvent({
          userId: session.userId,
          action: "DOWNLOAD_CLIENT_PO_DOCUMENT",
          resource: "clientPos",
          resourceId: po.id,
          details: { poNumber: po.poNumber, fileName: po.originalFileName },
          req,
        });
        const headers = new Headers();
        headers.set(
          "Content-Disposition",
          `attachment; filename="${encodeURIComponent(po.originalFileName || po.fileName)}"`
        );
        headers.set("Content-Type", po.mimeType || "application/octet-stream");
        headers.set("Content-Length", String(buf.byteLength));
        return new NextResponse(buf, { status: 200, headers });
      }
    }

    const signedUrl = await createAttachmentSignedUrl(po.storagePath, 3600, bucket);
    if (!signedUrl) {
      return NextResponse.json(
        { success: false, error: "Unable to access stored Client PO document." },
        { status: 500 }
      );
    }
    return NextResponse.redirect(signedUrl);
  } catch (err: any) {
    console.error(`GET /api/client-pos/${id}/document error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to retrieve Client PO document." },
      { status: 500 }
    );
  }
}
