import { createClient, SupabaseClient } from "@supabase/supabase-js";

const getSupabaseUrl = () =>
  (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
const getSupabaseAnonKey = () =>
  (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
const getSupabaseServiceKey = () =>
  (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

export const DEFAULT_STORAGE_BUCKET =
  process.env.SUPABASE_STORAGE_BUCKET || "erp-documents";

export const SUPPLIER_INVOICES_BUCKET = "supplier-invoices";
export const PURCHASE_ORDERS_BUCKET = "purchase-orders";
export const SUPPLIER_PAYMENTS_BUCKET = "supplier-payments";
export const JOB_ADDITIONAL_EXPENSES_BUCKET = "job-additional-expenses";
export const IOU_SETTLEMENTS_BUCKET = "iou-settlements";
export const CLIENT_POS_BUCKET = "client-pos";

let adminClientInstance: SupabaseClient | null = null;
let cachedAdminSignature = "";
let publicClientInstance: SupabaseClient | null = null;
let cachedPublicSignature = "";
const verifiedBuckets = new Set<string>();

function getBucketCacheKey(bucketName: string): string {
  return `${getSupabaseUrl()}|${bucketName}`;
}

function isBucketNotFoundError(err: { message?: string; statusCode?: string | number; status?: number; code?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const statusCode = String(err.statusCode || err.status || "");
  const msg = String(err.message || "");
  return (
    code === "NoSuchBucket" ||
    statusCode === "404" ||
    /bucket not found/i.test(msg) ||
    /nosuchbucket/i.test(msg)
  );
}

function isBucketAlreadyExistsError(err: { message?: string; statusCode?: string | number; status?: number; code?: string } | null | undefined): boolean {
  if (!err) return false;
  const statusCode = String(err.statusCode || err.status || "");
  const msg = String(err.message || "");
  return statusCode === "409" || /already exists/i.test(msg) || /duplicate/i.test(msg);
}

function formatStorageErrorMessage(rawMessage?: string): string {
  const msg = String(rawMessage || "Unknown storage error");
  if (
    /invalid compact jws/i.test(msg) ||
    /unregistered api key/i.test(msg) ||
    /invalid jwt/i.test(msg)
  ) {
    return `Supabase Storage authentication failed (${msg}). Please update SUPABASE_SERVICE_ROLE_KEY in .env (and your hosting environment variables) with a valid Secret key ("sb_secret_...") or Legacy service_role JWT ("eyJ...") from Supabase Dashboard -> Project Settings -> API Keys, then restart/redeploy.`;
  }
  if (/bucket not found|nosuchbucket/i.test(msg)) {
    return `Supabase Storage bucket not found (${msg}). Ensure the required private bucket exists in Supabase Storage and that SUPABASE_SERVICE_ROLE_KEY has permission to access or create storage buckets.`;
  }
  return msg;
}

/**
 * Returns a Supabase client with admin/service-role privileges for server operations.
 */
export function getSupabaseAdmin(): SupabaseClient {
  const url = getSupabaseUrl();
  const key = getSupabaseServiceKey();
  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment variables."
    );
  }
  const sig = `${url}|${key}`;
  if (!adminClientInstance || cachedAdminSignature !== sig) {
    adminClientInstance = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
    cachedAdminSignature = sig;
  }
  return adminClientInstance;
}

/**
 * Returns a standard Supabase client for client-side or anon usage.
 */
export function getSupabaseClient(): SupabaseClient {
  const url = getSupabaseUrl();
  const key = getSupabaseAnonKey();
  const sig = `${url}|${key}`;
  if (!publicClientInstance || cachedPublicSignature !== sig) {
    publicClientInstance = createClient(url, key);
    cachedPublicSignature = sig;
  }
  return publicClientInstance;
}

async function ensureStorageBucketWithReason(
  bucketName = SUPPLIER_INVOICES_BUCKET,
  isPublic = false
): Promise<{ ok: boolean; error?: string }> {
  const cacheKey = getBucketCacheKey(bucketName);
  if (verifiedBuckets.has(cacheKey)) {
    return { ok: true };
  }

  const admin = getSupabaseAdmin();
  try {
    const { data: existingBucket, error: getErr } = await admin.storage.getBucket(bucketName);
    if (existingBucket && !getErr) {
      verifiedBuckets.add(cacheKey);
      return { ok: true };
    }

    if (getErr && !isBucketNotFoundError(getErr)) {
      const { data: buckets, error: listErr } = await admin.storage.listBuckets();
      if (!listErr && buckets?.some((b) => b.name === bucketName)) {
        verifiedBuckets.add(cacheKey);
        return { ok: true };
      }
      if (listErr) {
        console.warn("Supabase listBuckets warning:", listErr.message);
      }
    }

    const { error: createErr } = await admin.storage.createBucket(bucketName, {
      public: isPublic,
    });
    if (!createErr || isBucketAlreadyExistsError(createErr)) {
      verifiedBuckets.add(cacheKey);
      return { ok: true };
    }

    console.error(`Failed to create Supabase bucket "${bucketName}":`, createErr.message);
    return { ok: false, error: formatStorageErrorMessage(createErr.message) };
  } catch (err: any) {
    console.error("ensureStorageBucket exception:", err);
    return {
      ok: false,
      error: formatStorageErrorMessage(err?.message || `Failed to verify bucket "${bucketName}"`),
    };
  }
}

/**
 * Ensures a storage bucket exists.
 */
export async function ensureStorageBucket(
  bucketName = SUPPLIER_INVOICES_BUCKET,
  isPublic = false
): Promise<boolean> {
  const res = await ensureStorageBucketWithReason(bucketName, isPublic);
  return res.ok;
}

async function uploadBufferWithBucketEnsure({
  bucket,
  isPublic = false,
  storagePath,
  buffer,
  contentType,
  upsert,
  logLabel,
}: {
  bucket: string;
  isPublic?: boolean;
  storagePath: string;
  buffer: Buffer | Uint8Array | ArrayBuffer;
  contentType: string;
  upsert: boolean;
  logLabel: string;
}): Promise<{ error: { message?: string } | null }> {
  const ensured = await ensureStorageBucketWithReason(bucket, isPublic);
  if (!ensured.ok) {
    return {
      error: {
        message:
          ensured.error ||
          `Supabase Storage bucket "${bucket}" does not exist and could not be created.`,
      },
    };
  }

  const admin = getSupabaseAdmin();
  const options = {
    contentType: contentType || "application/octet-stream",
    upsert,
  };

  let { error: uploadError } = await admin.storage.from(bucket).upload(storagePath, buffer, options);

  if (uploadError && isBucketNotFoundError(uploadError)) {
    verifiedBuckets.delete(getBucketCacheKey(bucket));
    const reEnsured = await ensureStorageBucketWithReason(bucket, isPublic);
    if (reEnsured.ok) {
      ({ error: uploadError } = await admin.storage.from(bucket).upload(storagePath, buffer, options));
    } else {
      console.error(`${logLabel}:`, uploadError);
      return {
        error: {
          message: reEnsured.error || uploadError.message,
        },
      };
    }
  }

  if (uploadError) {
    console.error(`${logLabel}:`, uploadError);
  }
  return { error: uploadError };
}

export interface UploadResult {
  success: boolean;
  fileUrl: string;
  signedUrl?: string;
  storagePath: string;
  bucketName: string;
  fileName: string;
  storedFileName: string;
  originalFileName: string;
  fileSize: string;
  mimeType: string;
  error?: string;
}

/**
 * Uploads a supplier invoice attachment to Supabase Storage using the structured folder hierarchy:
 * supplier-invoices / [JOB-CODE] / [INV-NUMBER] / item-[ROW-OR-ID] / [TIMESTAMP-RANDOM_FILENAME]
 */
export async function uploadSupplierInvoiceAttachment({
  buffer,
  originalName,
  jobCode,
  invoiceNumber,
  rowNumberOrItemId,
  contentType,
  bucket = SUPPLIER_INVOICES_BUCKET,
}: {
  buffer: Buffer | Uint8Array | ArrayBuffer;
  originalName: string;
  jobCode: string;
  invoiceNumber: string;
  rowNumberOrItemId: string | number;
  contentType: string;
  bucket?: string;
}): Promise<UploadResult> {
  try {
    const admin = getSupabaseAdmin();

    // Sanitize folder path segments
    const cleanJobCode = (jobCode || "JOB").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanInvNumber = (invoiceNumber || "INV").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanItemSegment = `item-${String(rowNumberOrItemId).replace(/[^a-zA-Z0-9_-]/g, "_")}`;

    // Sanitize file name and create unique stored name
    const cleanOriginalName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const uniquePrefix = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const storedFileName = `${uniquePrefix}_${cleanOriginalName}`;

    // Hierarchical path: JOB-2026-001 / INV-2026-001 / item-001 / storedFileName
    const storagePath = `${cleanJobCode}/${cleanInvNumber}/${cleanItemSegment}/${storedFileName}`;

    const byteLength = buffer instanceof Buffer ? buffer.length : (buffer as ArrayBuffer).byteLength;
    const sizeKB = Math.round(byteLength / 1024);
    const formattedSize =
      sizeKB > 1024 ? `${(sizeKB / 1024).toFixed(1)} MB` : `${sizeKB || 1} KB`;

    const { error: uploadError } = await uploadBufferWithBucketEnsure({
      bucket,
      isPublic: false,
      storagePath,
      buffer,
      contentType,
      upsert: true,
      logLabel: "Supabase Storage upload error",
    });

    if (uploadError) {
      return {
        success: false,
        fileUrl: "",
        storagePath: "",
        bucketName: bucket,
        fileName: cleanOriginalName,
        storedFileName: "",
        originalFileName: cleanOriginalName,
        fileSize: formattedSize,
        mimeType: contentType,
        error: formatStorageErrorMessage(uploadError.message),
      };
    }

    // Generate signed URL with 1-hour expiry (3600 seconds)
    const { data: signedData } = await admin.storage
      .from(bucket)
      .createSignedUrl(storagePath, 3600);

    const signedUrl = signedData?.signedUrl || "";

    return {
      success: true,
      fileUrl: signedUrl, // Provides immediate direct access URL
      signedUrl,
      storagePath,
      bucketName: bucket,
      fileName: cleanOriginalName,
      storedFileName,
      originalFileName: cleanOriginalName,
      fileSize: formattedSize,
      mimeType: contentType,
    };
  } catch (err: any) {
    console.error("uploadSupplierInvoiceAttachment exception:", err);
    return {
      success: false,
      fileUrl: "",
      storagePath: "",
      bucketName: bucket,
      fileName: originalName,
      storedFileName: "",
      originalFileName: originalName,
      fileSize: "0 KB",
      mimeType: contentType,
      error: err?.message || "Unknown error during attachment upload",
    };
  }
}

/**
 * Uploads a Purchase Order attachment to Supabase Storage:
 * purchase-orders / [JOB-CODE] / [PO-NUMBER] / [CATEGORY] / [TIMESTAMP-RAND_FILENAME]
 */
export async function uploadPurchaseOrderAttachment({
  buffer,
  originalName,
  jobCode,
  poNumber,
  category = "PO_DOCUMENT",
  contentType,
  bucket = PURCHASE_ORDERS_BUCKET,
}: {
  buffer: Buffer | Uint8Array | ArrayBuffer;
  originalName: string;
  jobCode: string;
  poNumber: string;
  category?: string;
  contentType: string;
  bucket?: string;
}): Promise<UploadResult> {
  try {
    const admin = getSupabaseAdmin();

    const cleanJobCode = (jobCode || "JOB").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanPoNumber = (poNumber || "PO").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanCategory = (category || "PO_DOCUMENT").replace(/[^a-zA-Z0-9_-]/g, "_");

    const cleanOriginalName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const uniquePrefix = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const storedFileName = `${uniquePrefix}_${cleanOriginalName}`;

    const storagePath = `${cleanJobCode}/${cleanPoNumber}/${cleanCategory}/${storedFileName}`;

    const byteLength = buffer instanceof Buffer ? buffer.length : (buffer as ArrayBuffer).byteLength;
    const sizeKB = Math.round(byteLength / 1024);
    const formattedSize =
      sizeKB > 1024 ? `${(sizeKB / 1024).toFixed(1)} MB` : `${sizeKB || 1} KB`;

    const { error: uploadError } = await uploadBufferWithBucketEnsure({
      bucket,
      isPublic: false,
      storagePath,
      buffer,
      contentType,
      upsert: true,
      logLabel: "Supabase PO Storage upload error",
    });

    if (uploadError) {
      return {
        success: false,
        fileUrl: "",
        storagePath: "",
        bucketName: bucket,
        fileName: cleanOriginalName,
        storedFileName: "",
        originalFileName: cleanOriginalName,
        fileSize: formattedSize,
        mimeType: contentType,
        error: formatStorageErrorMessage(uploadError.message),
      };
    }

    const { data: signedData } = await admin.storage
      .from(bucket)
      .createSignedUrl(storagePath, 3600);

    const signedUrl = signedData?.signedUrl || "";

    return {
      success: true,
      fileUrl: signedUrl,
      signedUrl,
      storagePath,
      bucketName: bucket,
      fileName: cleanOriginalName,
      storedFileName,
      originalFileName: cleanOriginalName,
      fileSize: formattedSize,
      mimeType: contentType,
    };
  } catch (err: any) {
    console.error("uploadPurchaseOrderAttachment exception:", err);
    return {
      success: false,
      fileUrl: "",
      storagePath: "",
      bucketName: bucket,
      fileName: originalName,
      storedFileName: "",
      originalFileName: originalName,
      fileSize: "0 KB",
      mimeType: contentType,
      error: err?.message || "Unknown error during PO attachment upload",
    };
  }
}

/**
 * Creates a signed URL for a private attachment in Supabase Storage.
 */
export async function createAttachmentSignedUrl(
  storagePath: string,
  expiresIn = 3600,
  bucket = SUPPLIER_INVOICES_BUCKET
): Promise<string | null> {
  try {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.storage
      .from(bucket)
      .createSignedUrl(storagePath, expiresIn);

    if (error || !data?.signedUrl) {
      console.warn("createAttachmentSignedUrl warning:", error?.message);
      return null;
    }
    return data.signedUrl;
  } catch (err) {
    console.error("createAttachmentSignedUrl exception:", err);
    return null;
  }
}

/**
 * Downloads a file buffer from Supabase Storage (used for server-side ZIP generation).
 */
export async function downloadAttachmentFromStorage(
  storagePath: string,
  bucket = SUPPLIER_INVOICES_BUCKET
): Promise<{ success: boolean; data?: Blob; error?: string }> {
  try {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.storage.from(bucket).download(storagePath);
    if (error || !data) {
      return { success: false, error: error?.message || "Download failed" };
    }
    return { success: true, data };
  } catch (err: any) {
    return { success: false, error: err?.message || "Exception downloading file" };
  }
}

/**
 * Deletes a single file from Supabase Storage.
 */
export async function deleteFromSupabaseStorage(
  storagePath: string,
  bucket = SUPPLIER_INVOICES_BUCKET
): Promise<boolean> {
  try {
    const admin = getSupabaseAdmin();
    const { error } = await admin.storage.from(bucket).remove([storagePath]);
    if (error) {
      console.warn("Supabase remove warning:", error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error("deleteFromSupabaseStorage exception:", err);
    return false;
  }
}

/**
 * Cleans up multiple newly uploaded files from Supabase Storage if the database transaction fails.
 */
export async function cleanupOrphanedStorageFiles(
  storagePaths: string[],
  bucket = SUPPLIER_INVOICES_BUCKET
): Promise<void> {
  if (!storagePaths || storagePaths.length === 0) return;
  try {
    const admin = getSupabaseAdmin();
    await admin.storage.from(bucket).remove(storagePaths);
    console.log(`Cleaned up ${storagePaths.length} orphaned files from Supabase Storage.`);
  } catch (err) {
    console.warn("Failed to cleanup orphaned storage files:", err);
  }
}

/**
 * Generic upload function to Supabase Storage for general files (e.g. Job Documents, Excel uploads).
 */
export async function uploadToSupabaseStorage({
  buffer,
  originalName,
  folder = "uploads",
  contentType = "application/octet-stream",
  bucket = DEFAULT_STORAGE_BUCKET,
}: {
  buffer: Buffer | Uint8Array | ArrayBuffer;
  originalName: string;
  folder?: string;
  contentType?: string;
  bucket?: string;
}): Promise<UploadResult> {
  try {
    const admin = getSupabaseAdmin();

    const cleanFolder = (folder || "uploads").replace(/^\/+|\/+$/g, "");
    const cleanOriginalName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const uniquePrefix = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const storedFileName = `${uniquePrefix}_${cleanOriginalName}`;
    const storagePath = `${cleanFolder}/${storedFileName}`;

    const byteLength = buffer instanceof Buffer ? buffer.length : (buffer as ArrayBuffer).byteLength;
    const sizeKB = Math.round(byteLength / 1024);
    const formattedSize =
      sizeKB > 1024 ? `${(sizeKB / 1024).toFixed(1)} MB` : `${sizeKB || 1} KB`;

    const { error: uploadError } = await uploadBufferWithBucketEnsure({
      bucket,
      isPublic: false,
      storagePath,
      buffer,
      contentType,
      upsert: true,
      logLabel: "Supabase Storage upload error",
    });

    if (uploadError) {
      return {
        success: false,
        fileUrl: "",
        storagePath: "",
        bucketName: bucket,
        fileName: cleanOriginalName,
        storedFileName: "",
        originalFileName: cleanOriginalName,
        fileSize: formattedSize,
        mimeType: contentType,
        error: formatStorageErrorMessage(uploadError.message),
      };
    }

    const { data: signedData } = await admin.storage
      .from(bucket)
      .createSignedUrl(storagePath, 86400 * 7);

    const signedUrl = signedData?.signedUrl || "";

    return {
      success: true,
      fileUrl: signedUrl,
      signedUrl,
      storagePath,
      bucketName: bucket,
      fileName: cleanOriginalName,
      storedFileName,
      originalFileName: cleanOriginalName,
      fileSize: formattedSize,
      mimeType: contentType,
    };
  } catch (err: any) {
    console.error("uploadToSupabaseStorage exception:", err);
    return {
      success: false,
      fileUrl: "",
      storagePath: "",
      bucketName: bucket,
      fileName: originalName,
      storedFileName: "",
      originalFileName: originalName,
      fileSize: "0 KB",
      mimeType: contentType,
      error: err?.message || "Unknown error during upload",
    };
  }
}

/**
 * Uploads a Supplier Payment receipt attachment to private Supabase Storage:
 * supplier-payments / [SUPPLIER-CODE] / [INV-NUMBER] / [PAY-NUMBER] / [TIMESTAMP-RAND_FILENAME]
 */
export async function uploadSupplierPaymentReceipt({
  buffer,
  originalName,
  supplierCode,
  invoiceNumber,
  paymentNumber,
  contentType,
  bucket = SUPPLIER_PAYMENTS_BUCKET,
}: {
  buffer: Buffer | Uint8Array | ArrayBuffer;
  originalName: string;
  supplierCode: string;
  invoiceNumber: string;
  paymentNumber: string;
  contentType: string;
  bucket?: string;
}): Promise<UploadResult> {
  try {
    const admin = getSupabaseAdmin();

    const cleanSupCode = (supplierCode || "SUP").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanInvNumber = (invoiceNumber || "INV").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanPayNumber = (paymentNumber || "PAY").replace(/[^a-zA-Z0-9_-]/g, "_");

    const cleanOriginalName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const uniquePrefix = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const storedFileName = `${uniquePrefix}_${cleanOriginalName}`;

    const storagePath = `${cleanSupCode}/${cleanInvNumber}/${cleanPayNumber}/${storedFileName}`;

    const byteLength =
      buffer instanceof Buffer ? buffer.length : (buffer as ArrayBuffer).byteLength;
    const sizeKB = Math.round(byteLength / 1024);
    const formattedSize =
      sizeKB > 1024 ? `${(sizeKB / 1024).toFixed(1)} MB` : `${sizeKB || 1} KB`;

    const { error: uploadError } = await uploadBufferWithBucketEnsure({
      bucket,
      isPublic: false,
      storagePath,
      buffer,
      contentType,
      upsert: true,
      logLabel: "Supabase Payment Receipt upload error",
    });

    if (uploadError) {
      return {
        success: false,
        fileUrl: "",
        storagePath: "",
        bucketName: bucket,
        fileName: cleanOriginalName,
        storedFileName: "",
        originalFileName: cleanOriginalName,
        fileSize: formattedSize,
        mimeType: contentType,
        error: formatStorageErrorMessage(uploadError.message),
      };
    }

    const { data: signedData } = await admin.storage
      .from(bucket)
      .createSignedUrl(storagePath, 3600);

    const signedUrl = signedData?.signedUrl || "";

    return {
      success: true,
      fileUrl: signedUrl,
      signedUrl,
      storagePath,
      bucketName: bucket,
      fileName: cleanOriginalName,
      storedFileName,
      originalFileName: cleanOriginalName,
      fileSize: formattedSize,
      mimeType: contentType,
    };
  } catch (err: any) {
    console.error("uploadSupplierPaymentReceipt exception:", err);
    return {
      success: false,
      fileUrl: "",
      storagePath: "",
      bucketName: bucket,
      fileName: originalName,
      storedFileName: "",
      originalFileName: originalName,
      fileSize: "0 KB",
      mimeType: contentType,
      error: err?.message || "Unknown error during payment receipt upload",
    };
  }
}

/**
 * Uploads an Additional Job Expense receipt attachment to private Supabase Storage:
 * job-additional-expenses / [JOB-CODE] / [TIMESTAMP-RAND_FILENAME]
 */
export async function uploadJobAdditionalExpenseReceipt({
  buffer,
  originalName,
  jobCode,
  contentType,
  bucket = JOB_ADDITIONAL_EXPENSES_BUCKET,
}: {
  buffer: Buffer | Uint8Array | ArrayBuffer;
  originalName: string;
  jobCode: string;
  contentType: string;
  bucket?: string;
}): Promise<UploadResult> {
  try {
    const admin = getSupabaseAdmin();

    const cleanJobCode = (jobCode || "JOB").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanOriginalName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const uniquePrefix = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const storedFileName = `${uniquePrefix}_${cleanOriginalName}`;
    const storagePath = `${cleanJobCode}/${storedFileName}`;

    const byteLength =
      buffer instanceof Buffer ? buffer.length : (buffer as ArrayBuffer).byteLength;
    const sizeKB = Math.round(byteLength / 1024);
    const formattedSize =
      sizeKB > 1024 ? `${(sizeKB / 1024).toFixed(1)} MB` : `${sizeKB || 1} KB`;

    const { error: uploadError } = await uploadBufferWithBucketEnsure({
      bucket,
      isPublic: false,
      storagePath,
      buffer,
      contentType,
      upsert: true,
      logLabel: "Supabase Additional Expense Receipt upload error",
    });

    if (uploadError) {
      return {
        success: false,
        fileUrl: "",
        storagePath: "",
        bucketName: bucket,
        fileName: cleanOriginalName,
        storedFileName: "",
        originalFileName: cleanOriginalName,
        fileSize: formattedSize,
        mimeType: contentType,
        error: formatStorageErrorMessage(uploadError.message),
      };
    }

    const { data: signedData } = await admin.storage
      .from(bucket)
      .createSignedUrl(storagePath, 3600);

    const signedUrl = signedData?.signedUrl || "";

    return {
      success: true,
      fileUrl: signedUrl,
      signedUrl,
      storagePath,
      bucketName: bucket,
      fileName: cleanOriginalName,
      storedFileName,
      originalFileName: cleanOriginalName,
      fileSize: formattedSize,
      mimeType: contentType,
    };
  } catch (err: any) {
    console.error("uploadJobAdditionalExpenseReceipt exception:", err);
    return {
      success: false,
      fileUrl: "",
      storagePath: "",
      bucketName: bucket,
      fileName: originalName,
      storedFileName: "",
      originalFileName: originalName,
      fileSize: "0 KB",
      mimeType: contentType,
      error: err?.message || "Unknown error during additional expense receipt upload",
    };
  }
}

/**
 * Uploads an IOU Settlement bill/receipt or settlement-level document to private Supabase Storage:
 * iou-settlements / [JOB-CODE] / [IOU-NUMBER] / [SETTLEMENT-NUMBER] / [SEGMENT] / [TIMESTAMP-RAND_FILENAME]
 */
export async function uploadIouSettlementAttachment({
  buffer,
  originalName,
  jobCode,
  iouNumber,
  settlementNumber,
  segment = "settlement",
  contentType,
  bucket = IOU_SETTLEMENTS_BUCKET,
}: {
  buffer: Buffer | Uint8Array | ArrayBuffer;
  originalName: string;
  jobCode: string;
  iouNumber: string;
  settlementNumber: string;
  segment?: string;
  contentType: string;
  bucket?: string;
}): Promise<UploadResult> {
  try {
    const admin = getSupabaseAdmin();

    const cleanJobCode = (jobCode || "JOB").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanIouNumber = (iouNumber || "IOU").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanSettlementNumber = (settlementNumber || "SET").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanSegment = (segment || "settlement").replace(/[^a-zA-Z0-9_-]/g, "_");

    const cleanOriginalName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const uniquePrefix = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const storedFileName = `${uniquePrefix}_${cleanOriginalName}`;

    const storagePath = `${cleanJobCode}/${cleanIouNumber}/${cleanSettlementNumber}/${cleanSegment}/${storedFileName}`;

    const byteLength =
      buffer instanceof Buffer ? buffer.length : (buffer as ArrayBuffer).byteLength;
    const sizeKB = Math.round(byteLength / 1024);
    const formattedSize =
      sizeKB > 1024 ? `${(sizeKB / 1024).toFixed(1)} MB` : `${sizeKB || 1} KB`;

    const { error: uploadError } = await uploadBufferWithBucketEnsure({
      bucket,
      isPublic: false,
      storagePath,
      buffer,
      contentType,
      upsert: false,
      logLabel: "Supabase IOU Settlement attachment upload error",
    });

    if (uploadError) {
      return {
        success: false,
        fileUrl: "",
        storagePath: "",
        bucketName: bucket,
        fileName: cleanOriginalName,
        storedFileName: "",
        originalFileName: cleanOriginalName,
        fileSize: formattedSize,
        mimeType: contentType,
        error: formatStorageErrorMessage(uploadError.message),
      };
    }

    const { data: signedData } = await admin.storage
      .from(bucket)
      .createSignedUrl(storagePath, 3600);

    const signedUrl = signedData?.signedUrl || "";

    return {
      success: true,
      fileUrl: signedUrl,
      signedUrl,
      storagePath,
      bucketName: bucket,
      fileName: cleanOriginalName,
      storedFileName,
      originalFileName: cleanOriginalName,
      fileSize: formattedSize,
      mimeType: contentType,
    };
  } catch (err: any) {
    console.error("uploadIouSettlementAttachment exception:", err);
    return {
      success: false,
      fileUrl: "",
      storagePath: "",
      bucketName: bucket,
      fileName: originalName,
      storedFileName: "",
      originalFileName: originalName,
      fileSize: "0 KB",
      mimeType: contentType,
      error: formatStorageErrorMessage(
        err?.message || "Unknown error during IOU settlement attachment upload"
      ),
    };
  }
}

/**
 * Uploads an IOU Reimbursement payment proof to private Supabase Storage:
 * iou-settlements / [JOB-CODE] / [IOU-NUMBER] / reimbursements / [RMB-NUMBER] / [TIMESTAMP-RAND_FILENAME]
 */
export async function uploadIouReimbursementReceipt({
  buffer,
  originalName,
  jobCode,
  iouNumber,
  reimbursementNumber,
  contentType,
  bucket = IOU_SETTLEMENTS_BUCKET,
}: {
  buffer: Buffer | Uint8Array | ArrayBuffer;
  originalName: string;
  jobCode: string;
  iouNumber: string;
  reimbursementNumber: string;
  contentType: string;
  bucket?: string;
}): Promise<UploadResult> {
  return uploadIouSettlementAttachment({
    buffer,
    originalName,
    jobCode,
    iouNumber,
    settlementNumber: "reimbursements",
    segment: reimbursementNumber || "rmb",
    contentType,
    bucket,
  });
}

/**
 * Uploads an original Client PO document to private Supabase Storage:
 * client-pos / [JOB-CODE] / [CLEAN-PO-NUMBER] / [TIMESTAMP-RAND_FILENAME]
 */
export async function uploadClientPoDocument({
  buffer,
  originalName,
  jobCode,
  poNumber,
  contentType,
  bucket = CLIENT_POS_BUCKET,
}: {
  buffer: Buffer | Uint8Array | ArrayBuffer;
  originalName: string;
  jobCode: string;
  poNumber: string;
  contentType: string;
  bucket?: string;
}): Promise<UploadResult> {
  try {
    const admin = getSupabaseAdmin();

    const cleanJobCode = (jobCode || "JOB").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanPoNumber = (poNumber || "CLIENT_PO").replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanOriginalName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const uniquePrefix = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const storedFileName = `${uniquePrefix}_${cleanOriginalName}`;

    const storagePath = `${cleanJobCode}/${cleanPoNumber}/${storedFileName}`;

    const byteLength =
      buffer instanceof Buffer ? buffer.length : (buffer as ArrayBuffer).byteLength;
    const sizeKB = Math.round(byteLength / 1024);
    const formattedSize =
      sizeKB > 1024 ? `${(sizeKB / 1024).toFixed(1)} MB` : `${sizeKB || 1} KB`;

    const { error: uploadError } = await uploadBufferWithBucketEnsure({
      bucket,
      isPublic: false,
      storagePath,
      buffer,
      contentType,
      upsert: false,
      logLabel: "Supabase Client PO upload error",
    });

    if (uploadError) {
      return {
        success: false,
        fileUrl: "",
        storagePath: "",
        bucketName: bucket,
        fileName: cleanOriginalName,
        storedFileName: "",
        originalFileName: cleanOriginalName,
        fileSize: formattedSize,
        mimeType: contentType,
        error: formatStorageErrorMessage(uploadError.message),
      };
    }

    const { data: signedData } = await admin.storage
      .from(bucket)
      .createSignedUrl(storagePath, 3600);

    const signedUrl = signedData?.signedUrl || "";

    return {
      success: true,
      fileUrl: signedUrl,
      signedUrl,
      storagePath,
      bucketName: bucket,
      fileName: cleanOriginalName,
      storedFileName,
      originalFileName: cleanOriginalName,
      fileSize: formattedSize,
      mimeType: contentType,
    };
  } catch (err: any) {
    console.error("uploadClientPoDocument exception:", err);
    return {
      success: false,
      fileUrl: "",
      storagePath: "",
      bucketName: bucket,
      fileName: originalName,
      storedFileName: "",
      originalFileName: originalName,
      fileSize: "0 KB",
      mimeType: contentType,
      error: formatStorageErrorMessage(
        err?.message || "Unknown error during Client PO document upload"
      ),
    };
  }
}

