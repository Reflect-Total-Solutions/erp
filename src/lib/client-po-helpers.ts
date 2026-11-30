import { ClientPoStatus } from "@prisma/client";
import { parseDateKeyToUtcMidnight, toDateKey } from "@/lib/supplier-payment-date";
import {
  getAuthorizedUserIdsForScope,
  getModuleVisibilityScope,
  VisibilityScope,
} from "@/lib/data-visibility";

export const CLIENT_PO_EXPIRING_SOON_DAYS = 14;

/**
 * Returns today's calendar date key ("YYYY-MM-DD") in Asia/Colombo timezone.
 */
export function getColomboTodayDateKey(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Colombo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * Dynamically derives Client PO status from stored status + expiryDate in Asia/Colombo:
 * - CANCELLED remains CANCELLED
 * - expiryDate < today -> EXPIRED
 * - 0 <= daysUntilExpiry <= 14 -> EXPIRING_SOON
 * - otherwise -> ACTIVE
 */
export function computeClientPoEffectiveStatus(
  storedStatus: string | null | undefined,
  expiryDate: Date | string | null | undefined,
  now: Date = new Date()
): { status: ClientPoStatus; daysUntilExpiry: number | null } {
  if (storedStatus === "CANCELLED") {
    return { status: "CANCELLED", daysUntilExpiry: null };
  }
  const expiryKey = toDateKey(expiryDate);
  if (!expiryKey) {
    return { status: "ACTIVE", daysUntilExpiry: null };
  }

  const todayKey = getColomboTodayDateKey(now);
  const expMs = Date.parse(`${expiryKey}T00:00:00Z`);
  const todayMs = Date.parse(`${todayKey}T00:00:00Z`);
  const diffDays = Math.round((expMs - todayMs) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) {
    return { status: "EXPIRED", daysUntilExpiry: diffDays };
  }
  if (diffDays <= CLIENT_PO_EXPIRING_SOON_DAYS) {
    return { status: "EXPIRING_SOON", daysUntilExpiry: diffDays };
  }
  return { status: "ACTIVE", daysUntilExpiry: diffDays };
}

export function isJobEligibleForClientPo(
  status?: string | null,
  deletedAt?: Date | string | null
): boolean {
  if (deletedAt) return false;
  if (!status) return false;
  const upper = status.trim().toUpperCase();
  return (
    upper === "APPROVED" ||
    upper === "ACTIVE" ||
    upper === "INVOICE_GENERATED" ||
    upper === "INVOICED"
  );
}

export function serializeClientPo(po: any, now: Date = new Date()) {
  const { status, daysUntilExpiry } = computeClientPoEffectiveStatus(
    po.status,
    po.expiryDate,
    now
  );

  return {
    id: po.id,
    poNumber: po.poNumber,
    jobId: po.jobId,
    jobCode: po.job?.jobCode || undefined,
    jobName: po.job?.name || undefined,
    jobStatus: po.job?.status || undefined,
    jobGrandTotal: po.job?.grandTotal != null ? Number(po.job.grandTotal) : undefined,
    clientName: po.clientName ?? po.job?.clientName ?? null,
    poDate: toDateKey(po.poDate) || null,
    expiryDate: toDateKey(po.expiryDate) || "",
    poValue: Number(po.poValue || 0),
    currency: po.currency || "LKR",
    status,
    daysUntilExpiry,
    description: po.description || null,
    fileName: po.fileName,
    originalFileName: po.originalFileName || po.fileName,
    storedFileName: po.storedFileName,
    bucketName: po.bucketName || "client-pos",
    storagePath: po.storagePath,
    fileSize: po.fileSize || null,
    fileType: po.fileType,
    mimeType: po.mimeType || null,
    fileUrl: `/api/client-pos/${po.id}/document`,
    createdById: po.createdById || null,
    createdByName: po.createdBy?.name || null,
    updatedById: po.updatedById || null,
    updatedByName: po.updatedBy?.name || null,
    cancelledByName: po.cancelledBy?.name || null,
    cancelledAt: po.cancelledAt ? new Date(po.cancelledAt).toISOString() : null,
    cancellationReason: po.cancellationReason || null,
    auditLogs: (po.auditLogs || []).map((l: any) => ({
      id: l.id,
      clientPoId: l.clientPoId,
      userId: l.userId || null,
      userName: l.user?.name || "System",
      action: l.action,
      reason: l.reason || null,
      previousData: l.previousData,
      newData: l.newData,
      createdAt: l.createdAt ? new Date(l.createdAt).toISOString() : "",
    })),
    createdAt: po.createdAt ? new Date(po.createdAt).toISOString() : "",
    updatedAt: po.updatedAt ? new Date(po.updatedAt).toISOString() : "",
  };
}

export interface SessionLike {
  userId: string;
  roles: string[];
}

export async function buildClientPoVisibilityWhere(
  session: SessionLike
): Promise<{
  where: Record<string, any>;
  scope: VisibilityScope;
  authorizedIds: string[] | null;
}> {
  if (!session?.userId) {
    return { where: { id: "__UNAUTHORIZED__" }, scope: "own", authorizedIds: [] };
  }

  const scope = await getModuleVisibilityScope(session, "clientPos");
  if (scope === "all") {
    return { where: {}, scope, authorizedIds: null };
  }

  if (scope === "own") {
    return {
      where: {
        OR: [
          { createdById: session.userId },
          { job: { submittedById: session.userId } },
        ],
      },
      scope,
      authorizedIds: [session.userId],
    };
  }

  const authorizedIds = await getAuthorizedUserIdsForScope(session.userId, "team");
  const ids = authorizedIds && authorizedIds.length > 0 ? authorizedIds : [session.userId];
  return {
    where: {
      OR: [
        { createdById: { in: ids } },
        { job: { submittedById: { in: ids } } },
      ],
    },
    scope,
    authorizedIds: ids,
  };
}

export async function canUserAccessClientPoRecord(
  session: SessionLike,
  po: {
    createdById?: string | null;
    job?: { submittedById?: string | null } | null;
  }
): Promise<boolean> {
  if (!session?.userId) return false;
  const scope = await getModuleVisibilityScope(session, "clientPos");
  if (scope === "all") return true;

  const ownerIds = [po.createdById, po.job?.submittedById].filter(Boolean) as string[];
  if (scope === "own") {
    return ownerIds.includes(session.userId);
  }

  const authorizedIds = await getAuthorizedUserIdsForScope(session.userId, "team");
  const ids = new Set(authorizedIds && authorizedIds.length > 0 ? authorizedIds : [session.userId]);
  return ownerIds.some((id) => ids.has(id));
}

export { parseDateKeyToUtcMidnight };
