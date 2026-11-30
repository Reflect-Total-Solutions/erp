import { Prisma } from "@prisma/client";

type TxOrClient = Prisma.TransactionClient | any;

interface WorkflowNotificationPayload {
  userIds: string[];
  approvalWorkflowId: string;
  type:
    | "APPROVAL_STAGE_PENDING"
    | "APPROVAL_STAGE_APPROVED"
    | "APPROVAL_WORKFLOW_COMPLETED"
    | "APPROVAL_WORKFLOW_REJECTED";
  title: string;
  message: string;
  linkUrl: string;
  dedupKeyPrefix: string;
  metadata?: Record<string, any>;
}

/**
 * Safely creates idempotent deduplicated ERP notifications for approval workflow events.
 * Uses `dedupKey` unique constraint so concurrent triggers or retries never produce duplicates.
 */
export async function dispatchApprovalNotificationsTx(
  tx: TxOrClient,
  payload: WorkflowNotificationPayload
): Promise<void> {
  if (!tx?.notification || payload.userIds.length === 0) return;

  const uniqueUserIds = Array.from(new Set(payload.userIds.filter(Boolean)));
  for (const uid of uniqueUserIds) {
    const dedupKey = `${payload.dedupKeyPrefix}:${uid}`;
    try {
      await tx.notification.upsert({
        where: { dedupKey },
        update: {},
        create: {
          userId: uid,
          category: "APPROVAL_WORKFLOW",
          type: payload.type,
          title: payload.title,
          message: payload.message,
          linkUrl: payload.linkUrl,
          approvalWorkflowId: payload.approvalWorkflowId,
          dedupKey,
          metadata: payload.metadata ?? undefined,
          isRead: false,
        },
      });
    } catch (err) {
      // Non-fatal fallback if notification fails on a stale or restricted user
      console.warn("Approval notification upsert warning:", err);
    }
  }
}

/**
 * Returns active Admin user IDs so administrators can be notified when workflows complete or block.
 */
export async function getActiveAdminUserIdsTx(tx: TxOrClient): Promise<string[]> {
  try {
    const admins = await tx.user.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        roles: {
          some: {
            role: {
              name: { equals: "Admin", mode: "insensitive" },
            },
          },
        },
      },
      select: { id: true },
    });
    return admins.map((a: any) => a.id);
  } catch {
    return [];
  }
}
