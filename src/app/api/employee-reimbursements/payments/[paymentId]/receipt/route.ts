import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import {
  IOU_SETTLEMENTS_BUCKET,
  createAttachmentSignedUrl,
  downloadAttachmentFromStorage,
} from "@/lib/supabase";
import { canUserAccessSettlementRecord } from "@/lib/iou-helpers";
import { getDbSchemaCapabilities } from "@/lib/db-schema-compat";

// GET /api/employee-reimbursements/payments/[paymentId]/receipt
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ paymentId: string }> }
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const { paymentId } = await params;
  const { searchParams } = new URL(req.url);
  const action = searchParams.get("action") || "preview";

  try {
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);
    if (!caps.hasEmployeeReimbursementPayments) {
      return NextResponse.json(
        { success: false, error: "Employee reimbursement payments require the latest database migration." },
        { status: 503 }
      );
    }
    const payment = await (db.employeeReimbursementPayment as any).findUnique({
      where: { id: paymentId },
      include: {
        settlement: {
          include: {
            iou: { select: { requestedById: true } },
          },
        },
      },
    });

    if (!payment || !payment.settlement || payment.settlement.deletedAt) {
      return NextResponse.json(
        { success: false, error: "Reimbursement payment record not found." },
        { status: 404 }
      );
    }

    const vis = await canUserAccessSettlementRecord(session, payment.settlement, "view");
    if (!vis.allowed) {
      return NextResponse.json(
        { success: false, error: vis.reason || "Forbidden." },
        { status: 403 }
      );
    }

    if (!payment.attachmentStoragePath) {
      return NextResponse.json(
        { success: false, error: "No receipt uploaded for this payment." },
        { status: 404 }
      );
    }

    const bucket = payment.attachmentBucket || IOU_SETTLEMENTS_BUCKET;

    if (action === "signed-url") {
      const signedUrl = await createAttachmentSignedUrl(payment.attachmentStoragePath, 3600, bucket);
      if (!signedUrl) {
        return NextResponse.json(
          { success: false, error: "Failed to generate signed URL." },
          { status: 500 }
        );
      }
      return NextResponse.json({
        success: true,
        signedUrl,
        fileName: payment.attachmentOriginalName || payment.attachmentName || "receipt",
        mimeType: payment.attachmentMimeType || "application/octet-stream",
        fileSize: payment.attachmentSize || "—",
      });
    }

    if (action === "download") {
      const dl = await downloadAttachmentFromStorage(payment.attachmentStoragePath, bucket);
      if (dl.success && dl.data) {
        const buf = await dl.data.arrayBuffer();
        const headers = new Headers();
        headers.set(
          "Content-Disposition",
          `attachment; filename="${encodeURIComponent(
            payment.attachmentOriginalName || payment.attachmentName || "receipt"
          )}"`
        );
        headers.set("Content-Type", payment.attachmentMimeType || "application/octet-stream");
        headers.set("Content-Length", String(buf.byteLength));
        return new NextResponse(buf, { status: 200, headers });
      }
    }

    const signedUrl = await createAttachmentSignedUrl(payment.attachmentStoragePath, 3600, bucket);
    if (!signedUrl) {
      return NextResponse.json(
        { success: false, error: "Failed to generate signed URL." },
        { status: 500 }
      );
    }
    return NextResponse.redirect(signedUrl);
  } catch (err: any) {
    console.error(`GET /api/employee-reimbursements/payments/${paymentId}/receipt error:`, err);
    return NextResponse.json(
      { success: false, error: "Failed to retrieve reimbursement payment receipt." },
      { status: 500 }
    );
  }
}
