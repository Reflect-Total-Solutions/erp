import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { validateAttachmentBuffer } from "@/lib/file-validation";
import {
  IOU_SETTLEMENTS_BUCKET,
  cleanupOrphanedStorageFiles,
  uploadIouSettlementAttachment,
} from "@/lib/supabase";
import { canUserAccessSettlementRecord } from "@/lib/iou-helpers";
import { buildIouSettlementSelect, getDbSchemaCapabilities } from "@/lib/db-schema-compat";

// POST /api/iou-settlements/[id]/attachments
// Uploads settlement-level or expense-line-level bills/receipts to private Supabase Storage.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const uploadedPaths: string[] = [];

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canUpload = await checkSessionPermission(session, "iouSettlements", "uploadAttachment");
  if (!canUpload) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to upload attachments." },
      { status: 403 }
    );
  }

  const { id } = await params;

  try {
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);
    const settlement = await (db.iouSettlement as any).findFirst({
      where: { id, deletedAt: null },
      select: buildIouSettlementSelect(caps, {
        iou: { select: { id: true, iouNumber: true, requestedById: true } },
        job: { select: { id: true, jobCode: true } },
        items: { select: { id: true, rowNumber: true } },
      }),
    });

    if (!settlement) {
      return NextResponse.json({ success: false, error: "Settlement not found." }, { status: 404 });
    }

    const vis = await canUserAccessSettlementRecord(session, settlement, "edit");
    if (!vis.allowed) {
      return NextResponse.json({ success: false, error: vis.reason || "Forbidden." }, { status: 403 });
    }

    if (String(settlement.status).toUpperCase() === "CANCELLED") {
      return NextResponse.json(
        { success: false, error: "Cannot upload attachments to a cancelled settlement." },
        { status: 422 }
      );
    }

    const formData = await req.formData();
    const expenseItemIdRaw = String(formData.get("expenseItemId") || "").trim();
    const expenseItemId = expenseItemIdRaw || null;
    const scope = expenseItemId ? "LINE_RECEIPT" : "SETTLEMENT_DOCUMENT";

    let matchedItem: any = null;
    if (expenseItemId) {
      matchedItem = (settlement.items || []).find((it: any) => it.id === expenseItemId);
      if (!matchedItem) {
        return NextResponse.json(
          { success: false, error: "Specified expense line does not belong to this settlement." },
          { status: 422 }
        );
      }
    }

    const files: File[] = [];
    for (const val of formData.values()) {
      if (val instanceof File && val.size > 0) {
        files.push(val);
      }
    }

    if (files.length === 0) {
      return NextResponse.json(
        { success: false, error: "Please select at least one valid file to upload." },
        { status: 422 }
      );
    }

    const validatedFiles: Array<{
      buffer: Buffer;
      sanitizedName: string;
      mimeType: string;
      fileHash: string;
    }> = [];

    for (const file of files) {
      const buf = Buffer.from(await file.arrayBuffer());
      const check = validateAttachmentBuffer(buf, file.name);
      if (!check.isValid) {
        return NextResponse.json(
          { success: false, error: check.error || `Invalid file "${file.name}".` },
          { status: 422 }
        );
      }
      validatedFiles.push({
        buffer: buf,
        sanitizedName: check.sanitizedName,
        mimeType: check.mimeType,
        fileHash: crypto.createHash("sha256").update(buf).digest("hex"),
      });
    }

    const uploadMetas: any[] = [];
    for (const vf of validatedFiles) {
      const up = await uploadIouSettlementAttachment({
        buffer: vf.buffer,
        originalName: vf.sanitizedName,
        jobCode: settlement.job?.jobCode || settlement.jobId,
        iouNumber: settlement.iou?.iouNumber || settlement.iouId,
        settlementNumber: settlement.settlementNumber,
        segment: matchedItem ? `line-${matchedItem.rowNumber}` : "settlement",
        contentType: vf.mimeType,
      });
      if (!up.success) {
        throw new Error(up.error || `Upload failed for "${vf.sanitizedName}".`);
      }
      uploadedPaths.push(up.storagePath);
      uploadMetas.push({ ...up, fileHash: vf.fileHash });
    }

    const createdRecords = await db.$transaction(async (tx) => {
      const records: any[] = [];
      for (const meta of uploadMetas) {
        const rec = await (tx.iouSettlementAttachment as any).create({
          data: {
            settlementId: id,
            expenseItemId,
            iouId: settlement.iouId,
            jobId: settlement.jobId,
            scope,
            fileName: meta.fileName,
            originalFileName: meta.originalFileName,
            storedFileName: meta.storedFileName,
            bucketName: meta.bucketName,
            storagePath: meta.storagePath,
            fileSize: meta.fileSize,
            fileType: meta.mimeType,
            mimeType: meta.mimeType,
            fileUrl: "",
            fileHash: meta.fileHash,
            uploadedById: session.userId,
          },
        });
        const updatedRec = await (tx.iouSettlementAttachment as any).update({
          where: { id: rec.id },
          data: { fileUrl: `/api/iou-settlements/attachments/${rec.id}` },
        });
        records.push(updatedRec);
      }

      await (tx.iouSettlementAuditLog as any).create({
        data: {
          settlementId: id,
          iouId: settlement.iouId,
          userId: session.userId,
          action: "ATTACHMENT_UPLOAD",
          newData: {
            scope,
            expenseItemId,
            files: records.map((r) => r.fileName),
          },
        },
      });

      return records;
    });

    await logAuditEvent({
      userId: session.userId,
      action: "UPLOAD_IOU_SETTLEMENT_ATTACHMENT",
      resource: "iouSettlements",
      resourceId: id,
      details: {
        settlementNumber: settlement.settlementNumber,
        count: createdRecords.length,
        files: createdRecords.map((r) => r.fileName),
      },
      req,
    });

    return NextResponse.json(
      {
        success: true,
        message: `${createdRecords.length} bill/receipt attachment(s) uploaded securely.`,
        data: createdRecords,
      },
      { status: 201 }
    );
  } catch (err: any) {
    if (uploadedPaths.length > 0) {
      await cleanupOrphanedStorageFiles(uploadedPaths, IOU_SETTLEMENTS_BUCKET);
    }
    console.error(`POST /api/iou-settlements/${id}/attachments error:`, err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to upload attachments." },
      { status: 500 }
    );
  }
}
