import { NextRequest, NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { roundFinancial } from "@/lib/financial";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import { validateAttachmentBuffer } from "@/lib/file-validation";
import {
  IOU_SETTLEMENTS_BUCKET,
  cleanupOrphanedStorageFiles,
  uploadIouReimbursementReceipt,
} from "@/lib/supabase";
import { iouReimbursementCreateSchema } from "@/lib/validations/iou";
import {
  buildIouEmployeeReimbursementPaymentsRelation,
  canUserAccessIouRecord,
  generateNextReimbursementNumberTx,
  recalculateIouFinancesTx,
  serializeIou,
} from "@/lib/iou-helpers";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
} from "@/lib/db-schema-compat";

// POST /api/ious/[id]/reimbursements
// Records authorization and/or payment of employee reimbursement for excess expenses.
// NOTE: Reimbursement is a cash settlement of excess out-of-pocket expenses, NEVER a second Job expense.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  let uploadedStoragePath: string | null = null;

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canRecord = await checkSessionPermission(session, "ious", "recordReimbursement");
  if (!canRecord) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to record IOU reimbursements." },
      { status: 403 }
    );
  }

  const { id } = await params;

  try {
    let rawPayload: Record<string, any> = {};
    let proofFile: File | null = null;

    const contentType = req.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      rawPayload = {
        settlementId: String(formData.get("settlementId") || "").trim() || null,
        amount: formData.get("amount"),
        paymentDate: String(formData.get("paymentDate") || "").trim() || null,
        paymentMethod: String(formData.get("paymentMethod") || "").trim() || null,
        referenceNumber: String(formData.get("referenceNumber") || "").trim() || null,
        notes: String(formData.get("notes") || "").trim() || null,
        markAsPaid: formData.get("markAsPaid") !== "false",
      };
      const maybeFile = formData.get("attachment") || formData.get("receipt");
      if (maybeFile && maybeFile instanceof File && maybeFile.size > 0) {
        proofFile = maybeFile;
      }
    } else {
      rawPayload = await req.json();
    }

    const parsed = iouReimbursementCreateSchema.safeParse(rawPayload);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "Validation failed.", issues: parsed.error.flatten().fieldErrors },
        { status: 422 }
      );
    }

    const { settlementId, amount, paymentDate, paymentMethod, referenceNumber, notes, markAsPaid } =
      parsed.data;

    let payDateObj: Date | null = null;
    if (markAsPaid) {
      const dk = toDateKey(paymentDate || new Date());
      payDateObj = parseDateKeyToUtcMidnight(dk);
      if (!payDateObj) {
        return NextResponse.json(
          { success: false, error: "Valid payment date is required when marking reimbursement paid." },
          { status: 422 }
        );
      }
      if (!paymentMethod || paymentMethod.trim().length < 2) {
        return NextResponse.json(
          { success: false, error: "Payment method is required when recording paid reimbursement." },
          { status: 422 }
        );
      }
    }

    const rmbAmtDec = roundFinancial(amount, 2);
    const db = getPrisma();
    const caps = await getDbSchemaCapabilities(db);

    // Pre-fetch IOU for file upload path and validation
    const iouPre = await (db.iou as any).findFirst({
      where: { id, deletedAt: null },
      select: buildIouSelect(caps, { job: { select: { id: true, jobCode: true } } }),
    });
    if (!iouPre) {
      return NextResponse.json({ success: false, error: "IOU not found." }, { status: 404 });
    }

    const accessCheck = await canUserAccessIouRecord(session, iouPre, "recordReimbursement");
    if (!accessCheck.allowed) {
      return NextResponse.json(
        { success: false, error: accessCheck.reason || "Forbidden." },
        { status: 403 }
      );
    }

    let attachmentMeta: Record<string, string | null> = {};
    if (proofFile) {
      const buffer = Buffer.from(await proofFile.arrayBuffer());
      const validation = validateAttachmentBuffer(buffer, proofFile.name);
      if (!validation.isValid) {
        return NextResponse.json(
          { success: false, error: validation.error || "Invalid payment proof file." },
          { status: 422 }
        );
      }

      const uploadRes = await uploadIouReimbursementReceipt({
        buffer,
        originalName: validation.sanitizedName,
        jobCode: iouPre.job?.jobCode || iouPre.jobId,
        iouNumber: iouPre.iouNumber,
        reimbursementNumber: `RMB-${Date.now()}`,
        contentType: validation.mimeType,
      });

      if (!uploadRes.success) {
        return NextResponse.json(
          { success: false, error: uploadRes.error || "Failed to upload payment proof." },
          { status: 500 }
        );
      }

      uploadedStoragePath = uploadRes.storagePath;
      attachmentMeta = {
        attachmentName: uploadRes.fileName,
        attachmentOriginalName: uploadRes.originalFileName,
        attachmentBucket: uploadRes.bucketName,
        attachmentStoragePath: uploadRes.storagePath,
        attachmentSize: uploadRes.fileSize,
        attachmentMimeType: uploadRes.mimeType,
      };
    }

    const result = await db.$transaction(async (tx) => {
      const { iou: preIou, summary: preSummary } = await recalculateIouFinancesTx(id, tx);
      const dueDec = roundFinancial(preSummary.reimbursementDue, 2);

      if (dueDec.lte(0)) {
        throw Object.assign(
          new Error("Reimbursement has already been paid in full. Duplicate payment is not allowed."),
          { status: 422 }
        );
      }
      if (rmbAmtDec.gt(dueDec)) {
        throw Object.assign(
          new Error(
            `Reimbursement amount (${rmbAmtDec.toFixed(2)}) exceeds reimbursement due (${dueDec.toFixed(2)}).`
          ),
          { status: 422 }
        );
      }

      const rmbNumber = await generateNextReimbursementNumberTx(tx);
      const now = new Date();
      const createdRmb = await (tx.iouReimbursement as any).create({
        data: {
          reimbursementNumber: rmbNumber,
          iouId: id,
          settlementId: settlementId || null,
          jobId: preIou.jobId,
          employeeId: preIou.requestedById,
          amount: rmbAmtDec.toFixed(2),
          status: markAsPaid ? "PAID" : "APPROVED",
          paymentDate: payDateObj,
          paymentMethod: paymentMethod || null,
          referenceNumber: referenceNumber || null,
          notes: notes || null,
          authorizedById: session.userId,
          authorizedAt: now,
          paidById: markAsPaid ? session.userId : null,
          paidAt: markAsPaid ? now : null,
          createdById: session.userId,
          ...attachmentMeta,
        },
      });

      const { iou: updatedIou } = await recalculateIouFinancesTx(id, tx);

      await (tx.iouAuditLog as any).create({
        data: {
          iouId: id,
          userId: session.userId,
          action: "REIMBURSEMENT_RECORDED",
          previousData: {
            reimbursementDue: preSummary.reimbursementDue,
            status: preIou.status,
          },
          newData: {
            reimbursementNumber: rmbNumber,
            amount: rmbAmtDec.toNumber(),
            status: createdRmb.status,
            paymentMethod: paymentMethod || null,
            referenceNumber: referenceNumber || null,
            remainingReimbursementDue: Number(updatedIou.reimbursementDue),
            iouStatus: updatedIou.status,
          },
        },
      });

      const fullIou = await (tx.iou as any).findUnique({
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
            },
          },
          ...buildIouEmployeeReimbursementPaymentsRelation(caps),
        }),
      });

      return { createdRmb, fullIou };
    });

    await logAuditEvent({
      userId: session.userId,
      action: "RECORD_IOU_REIMBURSEMENT",
      resource: "ious",
      resourceId: id,
      details: {
        reimbursementNumber: result.createdRmb.reimbursementNumber,
        amount: rmbAmtDec.toNumber(),
        status: result.createdRmb.status,
      },
      req,
    });

    return NextResponse.json(
      {
        success: true,
        message: `Reimbursement ${result.createdRmb.reimbursementNumber} (LKR ${rmbAmtDec.toFixed(2)}) recorded.`,
        data: serializeIou(result.fullIou),
      },
      { status: 201 }
    );
  } catch (err: any) {
    if (uploadedStoragePath) {
      await cleanupOrphanedStorageFiles([uploadedStoragePath], IOU_SETTLEMENTS_BUCKET);
    }
    const statusCode = err?.status || 500;
    if (statusCode >= 500) {
      console.error(`POST /api/ious/${id}/reimbursements error:`, err);
    }
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to record reimbursement." },
      { status: statusCode }
    );
  }
}
