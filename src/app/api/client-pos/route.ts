import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { checkSessionPermission } from "@/lib/permissions";
import { logAuditEvent } from "@/lib/audit";
import { roundFinancial, Decimal } from "@/lib/financial";
import { getFileExtension, validateAttachmentBuffer } from "@/lib/file-validation";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import {
  CLIENT_POS_BUCKET,
  cleanupOrphanedStorageFiles,
  uploadClientPoDocument,
} from "@/lib/supabase";
import { clientPoCreateSchema } from "@/lib/validations/client-po";
import {
  buildClientPoVisibilityWhere,
  computeClientPoEffectiveStatus,
  isJobEligibleForClientPo,
  serializeClientPo,
} from "@/lib/client-po-helpers";

// GET /api/client-pos
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canView = await checkSessionPermission(session, "clientPos", "view");
  if (!canView) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to view Client POs." },
      { status: 403 }
    );
  }

  try {
    const db = getPrisma();
    const sp = req.nextUrl.searchParams;
    const search = (sp.get("search") || "").trim();
    const statusFilter = (sp.get("status") || "").trim().toUpperCase();
    const jobIdFilter = (sp.get("jobId") || "").trim();
    const clientFilter = (sp.get("clientName") || "").trim();
    const expiryFrom = (sp.get("expiryFrom") || "").trim();
    const expiryTo = (sp.get("expiryTo") || "").trim();
    const page = Math.max(1, parseInt(sp.get("page") || "1", 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(sp.get("limit") || "20", 10) || 20));

    const { where: scopeWhere, scope } = await buildClientPoVisibilityWhere(session);
    const andClauses: Record<string, any>[] = [{ deletedAt: null }, scopeWhere];

    if (jobIdFilter) andClauses.push({ jobId: jobIdFilter });
    if (clientFilter) {
      andClauses.push({
        OR: [
          { clientName: { contains: clientFilter, mode: "insensitive" } },
          { job: { clientName: { contains: clientFilter, mode: "insensitive" } } },
        ],
      });
    }
    if (expiryFrom) {
      const d = parseDateKeyToUtcMidnight(toDateKey(expiryFrom));
      if (d) andClauses.push({ expiryDate: { gte: d } });
    }
    if (expiryTo) {
      const d = parseDateKeyToUtcMidnight(toDateKey(expiryTo));
      if (d) andClauses.push({ expiryDate: { lte: d } });
    }
    if (search) {
      andClauses.push({
        OR: [
          { poNumber: { contains: search, mode: "insensitive" } },
          { clientName: { contains: search, mode: "insensitive" } },
          { description: { contains: search, mode: "insensitive" } },
          { fileName: { contains: search, mode: "insensitive" } },
          { job: { jobCode: { contains: search, mode: "insensitive" } } },
          { job: { name: { contains: search, mode: "insensitive" } } },
          { job: { clientName: { contains: search, mode: "insensitive" } } },
        ],
      });
    }

    const where = { AND: andClauses };

    const [rows, allVisible] = await Promise.all([
      db.clientPo.findMany({
        where,
        orderBy: [{ expiryDate: "asc" }, { createdAt: "desc" }],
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
          createdBy: { select: { id: true, name: true, email: true } },
          updatedBy: { select: { id: true, name: true } },
          cancelledBy: { select: { id: true, name: true } },
        },
      }),
      db.clientPo.findMany({
        where: { AND: [{ deletedAt: null }, scopeWhere] },
        select: { status: true, expiryDate: true, poValue: true },
      }),
    ]);

    const now = new Date();
    const serializedAll = rows.map((r) => serializeClientPo(r, now));
    const filteredByEffectiveStatus =
      statusFilter && statusFilter !== "ALL"
        ? serializedAll.filter((r) => r.status === statusFilter)
        : serializedAll;

    const totalItems = filteredByEffectiveStatus.length;
    const paged = filteredByEffectiveStatus.slice((page - 1) * limit, page * limit);

    let activeCount = 0;
    let expiringSoonCount = 0;
    let expiredCount = 0;
    let cancelledCount = 0;
    let activeTotalValue = new Decimal(0);

    for (const r of allVisible) {
      const eff = computeClientPoEffectiveStatus(r.status, r.expiryDate, now).status;
      if (eff === "CANCELLED") {
        cancelledCount++;
      } else {
        if (eff === "ACTIVE") activeCount++;
        if (eff === "EXPIRING_SOON") expiringSoonCount++;
        if (eff === "EXPIRED") expiredCount++;
        if (eff === "ACTIVE" || eff === "EXPIRING_SOON") {
          activeTotalValue = activeTotalValue.plus(roundFinancial(r.poValue, 2));
        }
      }
    }

    return NextResponse.json({
      success: true,
      data: paged,
      pagination: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
      summary: {
        totalCount: allVisible.length,
        activeCount,
        expiringSoonCount,
        expiredCount,
        cancelledCount,
        activeTotalValue: roundFinancial(activeTotalValue, 2).toNumber(),
      },
      meta: { scope },
    });
  } catch (err: any) {
    console.error("GET /api/client-pos error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to fetch Client POs." },
      { status: 500 }
    );
  }
}

// POST /api/client-pos (multipart/form-data: payload + document file)
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized access." }, { status: 401 });
  }

  const canCreate = await checkSessionPermission(session, "clientPos", "create");
  if (!canCreate) {
    return NextResponse.json(
      { success: false, error: "Forbidden: You do not have permission to create Client POs." },
      { status: 403 }
    );
  }

  const uploadedPaths: string[] = [];

  try {
    const contentType = req.headers.get("content-type") || "";
    if (!contentType.includes("multipart/form-data")) {
      return NextResponse.json(
        {
          success: false,
          error: "Client PO submission must be multipart/form-data containing both payload and PO Document.",
        },
        { status: 400 }
      );
    }

    const formData = await req.formData();
    const rawPayload = formData.get("payload");
    const docEntry = formData.get("document");

    if (typeof rawPayload !== "string") {
      return NextResponse.json(
        { success: false, error: "Missing JSON payload field." },
        { status: 400 }
      );
    }

    if (!(docEntry instanceof File) || docEntry.size === 0) {
      return NextResponse.json(
        { success: false, error: "Original Client PO Document file is required." },
        { status: 422 }
      );
    }

    let bodyObj: unknown;
    try {
      bodyObj = JSON.parse(rawPayload);
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid JSON inside payload field." },
        { status: 400 }
      );
    }

    const parsed = clientPoCreateSchema.safeParse(bodyObj);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "Validation failed.",
          issues: parsed.error.flatten().fieldErrors,
        },
        { status: 422 }
      );
    }

    const { poNumber, jobId, poDate, expiryDate, poValue, currency, description } = parsed.data;

    const expiryKey = toDateKey(expiryDate);
    const expiryDateObj = parseDateKeyToUtcMidnight(expiryKey);
    if (!expiryDateObj) {
      return NextResponse.json(
        { success: false, error: "Valid PO Expiry Date (YYYY-MM-DD) is required." },
        { status: 422 }
      );
    }

    let poDateObj: Date | null = null;
    if (poDate && poDate.trim()) {
      const dk = toDateKey(poDate);
      poDateObj = parseDateKeyToUtcMidnight(dk);
      if (!poDateObj) {
        return NextResponse.json(
          { success: false, error: "Invalid PO Date format." },
          { status: 422 }
        );
      }
    }

    const fileBuf = Buffer.from(await docEntry.arrayBuffer());
    const validatedFile = validateAttachmentBuffer(fileBuf, docEntry.name);
    if (!validatedFile.isValid) {
      return NextResponse.json(
        { success: false, error: validatedFile.error || "Invalid Client PO document file." },
        { status: 422 }
      );
    }
    const fileExtension = getFileExtension(validatedFile.sanitizedName) || "file";
    const fileHash = crypto.createHash("sha256").update(fileBuf).digest("hex");

    const db = getPrisma();
    const job = await db.job.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        jobCode: true,
        name: true,
        clientName: true,
        status: true,
        deletedAt: true,
      },
    });

    if (!job || job.deletedAt) {
      return NextResponse.json(
        { success: false, error: "Selected Job not found." },
        { status: 404 }
      );
    }
    if (!isJobEligibleForClientPo(job.status, job.deletedAt)) {
      return NextResponse.json(
        {
          success: false,
          error: `Client POs can only be linked to Approved or Active Jobs (current status: ${job.status}).`,
        },
        { status: 422 }
      );
    }

    // Check duplicate active Client PO number for same job (case-insensitive)
    const existingDuplicate = await db.clientPo.findFirst({
      where: {
        jobId: job.id,
        deletedAt: null,
        status: { not: "CANCELLED" },
        poNumber: { equals: poNumber, mode: "insensitive" },
      },
      select: { id: true, poNumber: true },
    });
    if (existingDuplicate) {
      return NextResponse.json(
        {
          success: false,
          error: `Client PO Number "${poNumber}" is already registered for Job ${job.jobCode}.`,
        },
        { status: 409 }
      );
    }

    const uploadRes = await uploadClientPoDocument({
      buffer: fileBuf,
      originalName: validatedFile.sanitizedName,
      jobCode: job.jobCode,
      poNumber,
      contentType: validatedFile.mimeType,
    });
    if (!uploadRes.success) {
      return NextResponse.json(
        {
          success: false,
          error: uploadRes.error || "Failed to upload Client PO document to private storage.",
        },
        { status: 500 }
      );
    }
    uploadedPaths.push(uploadRes.storagePath);

    const poValueFixed = roundFinancial(poValue, 2).toFixed(2);
    const initialEffStatus = computeClientPoEffectiveStatus("ACTIVE", expiryDateObj).status;

    const created = await db.$transaction(async (tx) => {
      const po = await tx.clientPo.create({
        data: {
          poNumber,
          jobId: job.id,
          clientName: job.clientName || null,
          poDate: poDateObj,
          expiryDate: expiryDateObj,
          poValue: poValueFixed,
          currency: currency || "LKR",
          status: initialEffStatus,
          description: description || null,
          fileName: uploadRes.fileName,
          originalFileName: uploadRes.originalFileName,
          storedFileName: uploadRes.storedFileName,
          bucketName: uploadRes.bucketName,
          storagePath: uploadRes.storagePath,
          fileSize: uploadRes.fileSize,
          fileType: fileExtension,
          mimeType: validatedFile.mimeType,
          fileUrl: "",
          fileHash,
          createdById: session.userId,
          updatedById: session.userId,
        },
      });

      await tx.clientPo.update({
        where: { id: po.id },
        data: { fileUrl: `/api/client-pos/${po.id}/document` },
      });

      await tx.clientPoAuditLog.create({
        data: {
          clientPoId: po.id,
          userId: session.userId,
          action: "CREATE",
          newData: {
            poNumber,
            jobId: job.id,
            jobCode: job.jobCode,
            expiryDate: expiryKey,
            poValue: Number(poValueFixed),
            originalFileName: uploadRes.originalFileName,
            fileSize: uploadRes.fileSize,
          },
        },
      });

      return tx.clientPo.findUnique({
        where: { id: po.id },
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
          createdBy: { select: { id: true, name: true, email: true } },
        },
      });
    });

    await logAuditEvent({
      userId: session.userId,
      action: "CREATE_CLIENT_PO",
      resource: "clientPos",
      resourceId: created!.id,
      details: {
        poNumber: created!.poNumber,
        jobCode: job.jobCode,
        poValue: Number(poValueFixed),
        expiryDate: expiryKey,
        fileName: created!.originalFileName,
      },
      req,
    });

    return NextResponse.json(
      {
        success: true,
        message: `Client PO "${created!.poNumber}" registered for Job ${job.jobCode}.`,
        data: serializeClientPo(created),
      },
      { status: 201 }
    );
  } catch (err: any) {
    if (uploadedPaths.length > 0) {
      await cleanupOrphanedStorageFiles(uploadedPaths, CLIENT_POS_BUCKET).catch(() => {});
    }
    console.error("POST /api/client-pos error:", err);
    return NextResponse.json(
      { success: false, error: err?.message || "Failed to register Client PO." },
      { status: 500 }
    );
  }
}
