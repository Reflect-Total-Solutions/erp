import { Prisma } from "@prisma/client";
import crypto from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  getDbSchemaCapabilities,
  sanitizeIouWriteData,
  sanitizeSettlementWriteData,
} from "@/lib/db-schema-compat";
import { Decimal, roundFinancial, toDecimal } from "@/lib/financial";
import {
  computeIouFinancialSummary,
  computeSettlementReimbursementSummary,
  IouFinancialSummary,
} from "@/lib/iou-calculations";
import { recalculateJobFinances } from "@/lib/financial-recalculation";
import {
  ERPAction,
  checkSessionPermission,
} from "@/lib/permissions";
import {
  getModuleVisibilityScope,
  getAuthorizedUserIdsForScope,
  VisibilityScope,
} from "@/lib/data-visibility";
import { toDateKey } from "@/lib/supplier-payment-date";
import type { JobCostItemSettlementInfo } from "@/types/admin";

type SessionLike = { userId?: string; roles?: string[]; email?: string } | null | undefined;

async function generateNextSequenceNumberTx(
  tx: Prisma.TransactionClient | any,
  prefix: string,
  modelName:
    | "iou"
    | "iouSettlement"
    | "iouReturn"
    | "iouReimbursement"
    | "employeeReimbursementPayment",
  fieldName: string
): Promise<string> {
  const year = new Date().getUTCFullYear();
  const seriesKey = `${prefix}-${year}`;

  let seqRow = await (tx.iouNumberSequence as any).upsert({
    where: { seriesKey },
    update: { lastSequence: { increment: 1 } },
    create: { seriesKey, lastSequence: 1 },
  });

  let seqNum = seqRow.lastSequence;
  let candidate = `${seriesKey}-${String(seqNum).padStart(4, "0")}`;

  let guard = 0;
  while (guard < 50) {
    const existing = await (tx[modelName] as any).findUnique({
      where: { [fieldName]: candidate },
      select: { id: true },
    });
    if (!existing) {
      return candidate;
    }
    seqRow = await (tx.iouNumberSequence as any).update({
      where: { seriesKey },
      data: { lastSequence: { increment: 1 } },
    });
    seqNum = seqRow.lastSequence;
    candidate = `${seriesKey}-${String(seqNum).padStart(4, "0")}`;
    guard++;
  }

  throw new Error(`Could not allocate a unique ${prefix} number.`);
}

export async function generateNextIouNumberTx(tx: Prisma.TransactionClient | any) {
  return generateNextSequenceNumberTx(tx, "IOU", "iou", "iouNumber");
}

export async function generateNextSettlementNumberTx(tx: Prisma.TransactionClient | any) {
  return generateNextSequenceNumberTx(tx, "SET", "iouSettlement", "settlementNumber");
}

export async function generateNextReturnNumberTx(tx: Prisma.TransactionClient | any) {
  return generateNextSequenceNumberTx(tx, "RET", "iouReturn", "returnNumber");
}

export async function generateNextReimbursementNumberTx(tx: Prisma.TransactionClient | any) {
  return generateNextSequenceNumberTx(tx, "RMB", "iouReimbursement", "reimbursementNumber");
}

export async function generateNextEmployeeReimbursementPaymentNumberTx(
  tx: Prisma.TransactionClient | any
) {
  return generateNextSequenceNumberTx(tx, "ERMB", "employeeReimbursementPayment", "paymentNumber");
}

export function resolveEmployeeCode(employee?: { id?: string | null; employeeCode?: string | null } | null): string {
  if (employee?.employeeCode && employee.employeeCode.trim()) {
    return employee.employeeCode.trim();
  }
  if (employee?.id) {
    return `EMP-${employee.id.slice(-6).toUpperCase()}`;
  }
  return "—";
}

/**
 * Finds active Admin/Finance users allowed to record employee reimbursement payments.
 */
export async function getFinanceReimbursementUserIdsTx(
  tx: Prisma.TransactionClient | any
): Promise<string[]> {
  try {
    const users = await tx.user.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        roles: {
          some: {
            role: {
              name: { in: ["admin", "Admin", "supervisor", "Supervisor"] },
            },
          },
        },
      },
      select: { id: true },
    });
    return Array.from(new Set(users.map((u: any) => String(u.id)).filter(Boolean)));
  } catch {
    return [];
  }
}

/**
 * Dispatches idempotent deduplicated ERP notifications for Employee Reimbursement events.
 */
export async function dispatchEmployeeReimbursementNotificationsTx(
  tx: Prisma.TransactionClient | any,
  params: {
    userIds: string[];
    type:
      | "EMPLOYEE_REIMBURSEMENT_CREATED"
      | "EMPLOYEE_REIMBURSEMENT_APPROVED"
      | "EMPLOYEE_REIMBURSEMENT_PARTIAL_PAYMENT"
      | "EMPLOYEE_REIMBURSEMENT_FULL_PAYMENT"
      | "EMPLOYEE_REIMBURSEMENT_PAYMENT_REVERSED"
      | "EMPLOYEE_REIMBURSEMENT_OUTSTANDING";
    title: string;
    message: string;
    linkUrl: string;
    dedupKeyPrefix: string;
    metadata?: Record<string, any>;
  }
): Promise<void> {
  if (!tx?.notification || !params.userIds.length) return;
  const uniqueIds = Array.from(new Set(params.userIds.filter(Boolean)));
  for (const uid of uniqueIds) {
    const dedupKey = `${params.dedupKeyPrefix}:${uid}`;
    try {
      await tx.notification.upsert({
        where: { dedupKey },
        update: {},
        create: {
          userId: uid,
          category: "IOU_REIMBURSEMENT",
          type: params.type,
          title: params.title,
          message: params.message,
          linkUrl: params.linkUrl,
          dedupKey,
          metadata: params.metadata ?? undefined,
          isRead: false,
        },
      });
    } catch (err) {
      console.warn("Reimbursement notification upsert warning:", err);
    }
  }
}

/**
 * Acquires a PostgreSQL row-level lock on the IOU inside an active transaction,
 * recalculates authoritative IOU totals AND settlement-level personal contribution /
 * reimbursement payables from approved settlements, recorded returns, paid
 * reimbursements, and active employee reimbursement payments, updates IOU status,
 * and recalculates Job P&L.
 */
export async function recalculateIouFinancesTx(
  iouId: string,
  tx: Prisma.TransactionClient | any
): Promise<{ iou: any; summary: IouFinancialSummary }> {
  // Row-level lock prevents concurrent settlement/return/reimbursement races
  await tx.$queryRaw`SELECT id FROM "ious" WHERE id = ${iouId} FOR UPDATE`;
  const caps = await getDbSchemaCapabilities(tx);

  const iou = await (tx.iou as any).findUnique({
    where: { id: iouId },
    select: buildIouSelect(caps, {
      settlements: {
        where: { deletedAt: null },
        select: buildIouSettlementSelect(caps, {
          items: {
            where: { status: "ACTIVE" },
            select: buildIouSettlementItemSelect(caps),
          },
          ...(caps.hasEmployeeReimbursementPayments
            ? {
                employeeReimbursementPayments: {
                  select: { id: true, status: true, amount: true },
                },
              }
            : {}),
        }),
      },
      returns: {
        where: { status: "RECORDED" },
        select: { id: true, status: true, amount: true },
      },
      reimbursements: {
        where: { status: "PAID" },
        select: { id: true, status: true, amount: true },
      },
      ...(caps.hasEmployeeReimbursementPayments
        ? {
            employeeReimbursementPayments: {
              where: { status: "ACTIVE" },
              select: { id: true, status: true, amount: true },
            },
          }
        : {}),
    }),
  });

  if (!iou) {
    throw new Error(`IOU "${iouId}" not found.`);
  }

  // Synchronize settlement-level personal money & reimbursement status fields inside tx
  for (const s of iou.settlements || []) {
    const sSummary = computeSettlementReimbursementSummary({
      iouAmountIssued: iou.amountIssued,
      items: s.items || [],
      employeeReimbursementPayments: s.employeeReimbursementPayments || [],
    });
    const isApprovedSettlement = String(s.status || "").toUpperCase() === "APPROVED";
    await (tx.iouSettlement as any).update({
      where: { id: s.id },
      data: sanitizeSettlementWriteData(
        {
          totalExpenseAmount: sSummary.totalExpenseAmount.toFixed(2),
          companyAdvanceUtilized: sSummary.companyAdvanceUtilized.toFixed(2),
          employeePersonalContribution: sSummary.employeePersonalContribution.toFixed(2),
          unusedCompanyAdvance: sSummary.unusedCompanyAdvance.toFixed(2),
          reimbursementPaidAmount: sSummary.reimbursementPaidAmount.toFixed(2),
          employeeReimbursementPayable: isApprovedSettlement
            ? sSummary.employeeReimbursementPayable.toFixed(2)
            : "0.00",
          reimbursementStatus: isApprovedSettlement ? sSummary.reimbursementStatus : "NONE",
        },
        caps
      ),
      select: { id: true },
    });
  }

  const summary = computeIouFinancialSummary({
    amountIssued: iou.amountIssued,
    settlements: iou.settlements || [],
    returns: iou.returns || [],
    reimbursements: iou.reimbursements || [],
    employeeReimbursementPayments: iou.employeeReimbursementPayments || [],
  });

  const nonIssuedStatuses = ["DRAFT", "SUBMITTED", "APPROVED", "REJECTED", "CANCELLED"];
  let nextStatus = iou.status;
  let settledAt = iou.settledAt;

  if (!nonIssuedStatuses.includes(String(iou.status).toUpperCase())) {
    nextStatus = summary.derivedStatus;
    if (nextStatus === "SETTLED" && !settledAt) {
      settledAt = new Date();
    } else if (nextStatus !== "SETTLED") {
      settledAt = null;
    }
  }

  const updated = await (tx.iou as any).update({
    where: { id: iouId },
    data: sanitizeIouWriteData(
      {
        totalSettledAmount: summary.totalSettledAmount.toFixed(2),
        companyAdvanceUtilized: summary.companyAdvanceUtilized.toFixed(2),
        employeePersonalContribution: summary.employeePersonalContribution.toFixed(2),
        totalReturnedAmount: summary.totalReturnedAmount.toFixed(2),
        totalReimbursedAmount: summary.totalReimbursedAmount.toFixed(2),
        remainingBalance: summary.remainingBalance.toFixed(2),
        reimbursementDue: summary.reimbursementDue.toFixed(2),
        status: nextStatus,
        settledAt,
      },
      caps
    ),
    select: buildIouSelect(caps),
  });

  await recalculateJobFinances(iou.jobId, tx);

  return { iou: updated, summary };
}

/**
 * Loads a Job's original saved cost categories & items together with BOTH:
 * - Active Supplier Invoice amounts linked to each JobCostItem
 * - Approved IOU Settlement amounts linked to each JobCostItem
 */
export async function getJobCostItemsWithSettlementStatus(
  jobId: string,
  excludeSettlementId?: string | null,
  client?: Prisma.TransactionClient | any
): Promise<{
  job: {
    id: string;
    jobCode: string;
    name: string;
    clientName: string | null;
    status: string;
    approvedJobValue: number;
  };
  categories: Array<{
    id: string;
    name: string;
    sortOrder: number;
    subtotal: number;
    items: JobCostItemSettlementInfo[];
  }>;
  itemsById: Map<string, JobCostItemSettlementInfo>;
} | null> {
  const db = client || getPrisma();

  const job = await (db.job as any).findUnique({
    where: { id: jobId },
    include: {
      costCategories: {
        orderBy: { sortOrder: "asc" },
        include: {
          items: { orderBy: { sortOrder: "asc" } },
        },
      },
      costItems: {
        orderBy: { sortOrder: "asc" },
      },
    },
  });

  if (!job || job.deletedAt) return null;

  const [invItems, iouItems] = await Promise.all([
    (db.supplierInvoiceItem as any).findMany({
      where: {
        jobCostItemId: { not: null },
        invoice: {
          jobId,
          deletedAt: null,
          status: { not: "CANCELLED" },
        },
      },
      select: {
        jobCostItemId: true,
        amount: true,
      },
    }),
    (db.iouSettlementExpenseItem as any).findMany({
      where: {
        jobId,
        jobCostItemId: { not: null },
        status: "ACTIVE",
        settlement: {
          deletedAt: null,
          status: "APPROVED",
          ...(excludeSettlementId ? { id: { not: excludeSettlementId } } : {}),
        },
      },
      select: {
        jobCostItemId: true,
        amount: true,
      },
    }),
  ]);

  const invoicedMap = new Map<string, Decimal>();
  for (const r of invItems) {
    if (!r.jobCostItemId) continue;
    invoicedMap.set(
      r.jobCostItemId,
      (invoicedMap.get(r.jobCostItemId) || new Decimal(0)).plus(toDecimal(r.amount))
    );
  }

  const iouSettledMap = new Map<string, Decimal>();
  for (const r of iouItems) {
    if (!r.jobCostItemId) continue;
    iouSettledMap.set(
      r.jobCostItemId,
      (iouSettledMap.get(r.jobCostItemId) || new Decimal(0)).plus(toDecimal(r.amount))
    );
  }

  const itemsById = new Map<string, JobCostItemSettlementInfo>();
  const categoryNameMap = new Map<string, string>();
  (job.costCategories || []).forEach((c: any) => categoryNameMap.set(c.id, c.name));

  const buildItem = (raw: any, catName: string): JobCostItemSettlementInfo => {
    const origDec = roundFinancial(raw.totalCost, 2);
    const invDec = roundFinancial(invoicedMap.get(raw.id) || 0, 2);
    const iouDec = roundFinancial(iouSettledMap.get(raw.id) || 0, 2);
    const totalRecordedDec = roundFinancial(invDec.plus(iouDec), 2);
    const remainingDec = roundFinancial(origDec.minus(totalRecordedDec), 2);

    const info: JobCostItemSettlementInfo = {
      id: raw.id,
      jobId: job.id,
      categoryId: raw.categoryId || null,
      categoryName: catName,
      itemNumber: raw.itemNumber ?? null,
      description: raw.description,
      rcNrc: raw.rcNrc ?? null,
      quantity: roundFinancial(raw.quantity || 1, 4).toNumber(),
      rate: roundFinancial(raw.rate || 0, 2).toNumber(),
      originalAmount: origDec.toNumber(),
      invoicedAmount: invDec.toNumber(),
      iouSettledAmount: iouDec.toNumber(),
      totalActualRecordedAmount: totalRecordedDec.toNumber(),
      remainingBudget: remainingDec.toNumber(),
    };
    itemsById.set(info.id, info);
    return info;
  };

  const categories = (job.costCategories || []).map((cat: any) => ({
    id: cat.id,
    name: cat.name,
    sortOrder: cat.sortOrder,
    subtotal: roundFinancial(cat.subtotal, 2).toNumber(),
    items: (cat.items || []).map((it: any) => buildItem(it, cat.name)),
  }));

  const uncategorized = (job.costItems || []).filter(
    (it: any) => !it.categoryId || !categoryNameMap.has(it.categoryId)
  );
  if (uncategorized.length > 0) {
    let sub = new Decimal(0);
    uncategorized.forEach((it: any) => {
      sub = sub.plus(toDecimal(it.totalCost));
    });
    categories.push({
      id: "uncategorized",
      name: "General Cost Items",
      sortOrder: 9999,
      subtotal: roundFinancial(sub, 2).toNumber(),
      items: uncategorized.map((it: any) => buildItem(it, "General Cost Items")),
    });
  }

  return {
    job: {
      id: job.id,
      jobCode: job.jobCode,
      name: job.name,
      clientName: job.clientName || null,
      status: job.status,
      approvedJobValue: roundFinancial(job.grandTotal || job.totalCost || 0, 2).toNumber(),
    },
    categories,
    itemsById,
  };
}

/**
 * Prevents double-counting across Supplier Invoices, Job Additional Expenses,
 * and other active IOU Settlements on the same Job.
 */
export async function checkIouExpenseDuplicateRisks({
  jobId,
  items,
  excludeSettlementId,
  confirmNotDuplicate = false,
  client,
}: {
  jobId: string;
  items: Array<{
    rowNumber: number;
    receiptNumber?: string | null;
    vendorName?: string | null;
    description: string;
    expenseDate: string;
    amount: number;
  }>;
  excludeSettlementId?: string | null;
  confirmNotDuplicate?: boolean;
  client?: Prisma.TransactionClient | any;
}): Promise<{
  blockedError?: string;
  requiresConfirmation?: boolean;
  warningMessage?: string;
}> {
  const db = client || getPrisma();

  const [activeInvoices, activeAddlExpenses, existingSettlementItems] = await Promise.all([
    (db.supplierInvoice as any).findMany({
      where: { jobId, deletedAt: null, status: { not: "CANCELLED" } },
      select: {
        id: true,
        invoiceNumber: true,
        totalAmount: true,
        supplier: { select: { name: true } },
      },
    }),
    (db.jobAdditionalExpense as any).findMany({
      where: { jobId, status: "ACTIVE", linkedSupplierInvoiceId: null },
      select: {
        id: true,
        paymentReference: true,
        description: true,
        amount: true,
        expenseDate: true,
        payeeName: true,
        supplier: { select: { name: true } },
      },
    }),
    (db.iouSettlementExpenseItem as any).findMany({
      where: {
        jobId,
        status: "ACTIVE",
        settlement: {
          deletedAt: null,
          status: { in: ["SUBMITTED", "APPROVED"] },
          ...(excludeSettlementId ? { id: { not: excludeSettlementId } } : {}),
        },
      },
      select: {
        id: true,
        receiptNumber: true,
        vendorName: true,
        description: true,
        amount: true,
        expenseDate: true,
        settlement: { select: { settlementNumber: true } },
      },
    }),
  ]);

  const seenReceiptsInPayload = new Set<string>();

  for (const item of items) {
    const amtDec = roundFinancial(item.amount, 2);
    const receiptNorm = (item.receiptNumber || "").trim().toLowerCase();
    const vendorNorm = (item.vendorName || "").trim().toLowerCase();
    const descNorm = item.description.trim().toLowerCase();

    if (receiptNorm) {
      if (seenReceiptsInPayload.has(`${vendorNorm}::${receiptNorm}`)) {
        return {
          blockedError: `Line #${item.rowNumber}: Duplicate receipt number "${item.receiptNumber}" appears more than once in this settlement.`,
        };
      }
      seenReceiptsInPayload.add(`${vendorNorm}::${receiptNorm}`);

      // Hard block if receipt matches an active Supplier Invoice Number on this Job
      const matchedInv = activeInvoices.find(
        (inv: any) => String(inv.invoiceNumber || "").trim().toLowerCase() === receiptNorm
      );
      if (matchedInv) {
        return {
          blockedError: `Double-Counting Blocked (Line #${item.rowNumber}): Receipt/Bill # "${item.receiptNumber}" matches active Supplier Invoice ${matchedInv.invoiceNumber} on this Job.`,
        };
      }

      // Hard block if receipt matches an active Additional Expense reference on this Job
      const matchedAddl = activeAddlExpenses.find(
        (exp: any) =>
          exp.paymentReference &&
          String(exp.paymentReference).trim().toLowerCase() === receiptNorm &&
          roundFinancial(exp.amount, 2).eq(amtDec)
      );
      if (matchedAddl) {
        return {
          blockedError: `Double-Counting Blocked (Line #${item.rowNumber}): Receipt # "${item.receiptNumber}" with amount ${amtDec.toFixed(
            2
          )} is already recorded as an Additional Job Expense.`,
        };
      }

      // Hard block if same receipt number + amount already exists in another submitted/approved settlement
      const matchedSetItem = existingSettlementItems.find(
        (si: any) =>
          si.receiptNumber &&
          String(si.receiptNumber).trim().toLowerCase() === receiptNorm &&
          roundFinancial(si.amount, 2).eq(amtDec)
      );
      if (matchedSetItem) {
        return {
          blockedError: `Double-Counting Blocked (Line #${item.rowNumber}): Receipt # "${item.receiptNumber}" (${amtDec.toFixed(
            2
          )}) is already recorded under settlement ${matchedSetItem.settlement?.settlementNumber || "another settlement"}.`,
        };
      }
    }

    if (!confirmNotDuplicate) {
      const potentialAddl = activeAddlExpenses.find(
        (exp: any) =>
          toDateKey(exp.expenseDate) === item.expenseDate &&
          roundFinancial(exp.amount, 2).eq(amtDec) &&
          String(exp.description || "").trim().toLowerCase() === descNorm
      );
      if (potentialAddl) {
        return {
          requiresConfirmation: true,
          warningMessage: `Line #${item.rowNumber} ("${item.description}", LKR ${amtDec.toFixed(
            2
          )} on ${item.expenseDate}) matches an existing Additional Job Expense. Confirm that this is a distinct expense before submitting.`,
        };
      }

      if (vendorNorm) {
        const potentialInv = activeInvoices.find(
          (inv: any) =>
            String(inv.supplier?.name || "").trim().toLowerCase() === vendorNorm &&
            roundFinancial(inv.totalAmount, 2).eq(amtDec)
        );
        if (potentialInv) {
          return {
            requiresConfirmation: true,
            warningMessage: `Line #${item.rowNumber} matches Supplier Invoice ${potentialInv.invoiceNumber} (${potentialInv.supplier?.name}, LKR ${amtDec.toFixed(
              2
            )}). Confirm this is not already billed under that Supplier Invoice.`,
          };
        }
      }
    }
  }

  return {};
}

// ─── Record Visibility Scoping (Own / Team / All) ────────────────────────────

export async function buildIouVisibilityWhere(
  session: SessionLike
): Promise<{
  where: Record<string, any>;
  scope: VisibilityScope;
  authorizedIds: string[] | null;
}> {
  if (!session?.userId) {
    return { where: { id: "__UNAUTHORIZED__" }, scope: "own", authorizedIds: [] };
  }

  const scope = await getModuleVisibilityScope(session, "ious");
  if (scope === "all") {
    return { where: {}, scope, authorizedIds: null };
  }

  if (scope === "own") {
    return {
      where: {
        OR: [{ createdById: session.userId }, { requestedById: session.userId }],
      },
      scope,
      authorizedIds: [session.userId],
    };
  }

  const authorizedIds = await getAuthorizedUserIdsForScope(session.userId, "team");
  const ids = authorizedIds && authorizedIds.length > 0 ? authorizedIds : [session.userId];
  return {
    where: {
      OR: [{ createdById: { in: ids } }, { requestedById: { in: ids } }],
    },
    scope,
    authorizedIds: ids,
  };
}

export async function canUserAccessIouRecord(
  session: SessionLike,
  iou: { createdById?: string | null; requestedById?: string | null },
  action: ERPAction = "view"
): Promise<{ allowed: boolean; reason?: string }> {
  if (!session?.userId) {
    return { allowed: false, reason: "Unauthorized access." };
  }

  const hasPerm = await checkSessionPermission(session, "ious", action);
  if (!hasPerm) {
    return {
      allowed: false,
      reason: `Forbidden: You do not have permission to perform "${action}" on IOUs.`,
    };
  }

  const isSuperAdmin =
    session.roles?.some((r) => r.toLowerCase() === "admin") &&
    session.email === (process.env.ADMIN_EMAIL || "admin@reflecterp.com");
  if (isSuperAdmin) return { allowed: true };

  const scope = await getModuleVisibilityScope(session, "ious");
  if (scope === "all") return { allowed: true };

  if (iou.createdById === session.userId || iou.requestedById === session.userId) {
    return { allowed: true };
  }

  if (scope === "team") {
    const authorizedIds = await getAuthorizedUserIdsForScope(session.userId, "team");
    if (
      authorizedIds &&
      ((iou.createdById && authorizedIds.includes(iou.createdById)) ||
        (iou.requestedById && authorizedIds.includes(iou.requestedById)))
    ) {
      return { allowed: true };
    }
  }

  return {
    allowed: false,
    reason: "Forbidden: You do not have access to this IOU record.",
  };
}

export async function buildSettlementVisibilityWhere(
  session: SessionLike
): Promise<{
  where: Record<string, any>;
  scope: VisibilityScope;
  authorizedIds: string[] | null;
}> {
  if (!session?.userId) {
    return { where: { id: "__UNAUTHORIZED__" }, scope: "own", authorizedIds: [] };
  }

  const scope = await getModuleVisibilityScope(session, "iouSettlements");
  if (scope === "all") {
    return { where: {}, scope, authorizedIds: null };
  }

  if (scope === "own") {
    return {
      where: {
        OR: [
          { createdById: session.userId },
          { employeeId: session.userId },
          { iou: { requestedById: session.userId } },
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
        { employeeId: { in: ids } },
        { iou: { requestedById: { in: ids } } },
      ],
    },
    scope,
    authorizedIds: ids,
  };
}

export async function canUserAccessSettlementRecord(
  session: SessionLike,
  settlement: {
    createdById?: string | null;
    employeeId?: string | null;
    iou?: { requestedById?: string | null } | null;
  },
  action: ERPAction = "view"
): Promise<{ allowed: boolean; reason?: string }> {
  if (!session?.userId) {
    return { allowed: false, reason: "Unauthorized access." };
  }

  const hasPerm = await checkSessionPermission(session, "iouSettlements", action);
  if (!hasPerm) {
    return {
      allowed: false,
      reason: `Forbidden: You do not have permission to perform "${action}" on IOU Settlements.`,
    };
  }

  const isSuperAdmin =
    session.roles?.some((r) => r.toLowerCase() === "admin") &&
    session.email === (process.env.ADMIN_EMAIL || "admin@reflecterp.com");
  if (isSuperAdmin) return { allowed: true };

  const scope = await getModuleVisibilityScope(session, "iouSettlements");
  if (scope === "all") return { allowed: true };

  if (
    settlement.createdById === session.userId ||
    settlement.employeeId === session.userId ||
    settlement.iou?.requestedById === session.userId
  ) {
    return { allowed: true };
  }

  if (scope === "team") {
    const authorizedIds = await getAuthorizedUserIdsForScope(session.userId, "team");
    if (
      authorizedIds &&
      ((settlement.createdById && authorizedIds.includes(settlement.createdById)) ||
        (settlement.employeeId && authorizedIds.includes(settlement.employeeId)) ||
        (settlement.iou?.requestedById &&
          authorizedIds.includes(settlement.iou.requestedById)))
    ) {
      return { allowed: true };
    }
  }

  return {
    allowed: false,
    reason: "Forbidden: You do not have access to this IOU Settlement record.",
  };
}

/**
 * Fallback hydration for IOU requested components when a long-lived dev server still caches an
 * older @prisma/client DMMF before `npx prisma generate` took effect on a restart.
 */
export async function hydrateIouRequestedComponentsFallback(
  client: any,
  ious: any[]
): Promise<any[]> {
  if (!Array.isArray(ious) || ious.length === 0) return ious;
  const ids = ious.map((i) => i?.id).filter(Boolean);
  if (ids.length === 0) return ious;

  try {
    const rows: any[] = await client.$queryRaw(
      Prisma.sql`
        SELECT
          rc.id,
          rc.iou_id AS "iouId",
          rc.job_id AS "jobId",
          rc.job_cost_category_id AS "jobCostCategoryId",
          rc.job_cost_item_id AS "jobCostItemId",
          COALESCE(cat.name, rc.category_name) AS "categoryName",
          COALESCE(ci.item_number, rc.item_number) AS "itemNumber",
          COALESCE(ci.description, rc.item_description) AS "itemDescription",
          COALESCE(ci.rc_nrc, rc.rc_nrc) AS "rcNrc",
          COALESCE(ci.quantity, rc.estimated_quantity) AS "estimatedQuantity",
          COALESCE(ci.rate, rc.estimated_rate) AS "estimatedRate",
          COALESCE(ci.total_cost, rc.estimated_total_cost) AS "estimatedTotalCost",
          COALESCE(rc.requested_amount, 0) AS "requestedAmount",
          COALESCE(rc.approved_amount, 0) AS "approvedAmount",
          rc.created_at AS "createdAt"
        FROM "iou_requested_components" rc
        LEFT JOIN "job_cost_categories" cat ON cat.id = rc.job_cost_category_id
        LEFT JOIN "job_cost_items" ci ON ci.id = rc.job_cost_item_id
        WHERE rc.iou_id IN (${Prisma.join(ids)})
        ORDER BY COALESCE(ci.item_number, rc.item_number) ASC NULLS LAST, rc.created_at ASC
      `
    );

    const byIouId = new Map<string, any[]>();
    for (const r of rows) {
      const list = byIouId.get(r.iouId) || [];
      list.push(r);
      byIouId.set(r.iouId, list);
    }

    return ious.map((i) => ({
      ...i,
      requestedComponents: byIouId.get(i.id) || [],
    }));
  } catch (err) {
    console.warn("hydrateIouRequestedComponentsFallback skipped:", err);
    return ious.map((i) => ({ ...i, requestedComponents: i.requestedComponents || [] }));
  }
}

export async function syncIouRequestedComponentsTx(
  tx: Prisma.TransactionClient | any,
  {
    iouId,
    jobId,
    components,
    requestedAmountsByItemId,
    approvedAmountsByItemId,
    replaceExisting = false,
    useOrm = true,
  }: {
    iouId: string;
    jobId: string;
    components: any[];
    requestedAmountsByItemId?: Map<string, number> | Record<string, number>;
    approvedAmountsByItemId?: Map<string, number> | Record<string, number>;
    replaceExisting?: boolean;
    useOrm?: boolean;
  }
): Promise<void> {
  const getAmt = (
    source: Map<string, number> | Record<string, number> | undefined,
    itemId: string
  ): number => {
    if (!source) return 0;
    const raw =
      source instanceof Map ? source.get(itemId) : (source as Record<string, number>)[itemId];
    return roundFinancial(raw ?? 0, 2).toNumber();
  };

  if (useOrm) {
    if (replaceExisting) {
      await (tx.iouRequestedComponent as any).deleteMany({ where: { iouId } });
    }
    if (components.length > 0) {
      await (tx.iouRequestedComponent as any).createMany({
        data: components.map((comp) => ({
          iouId,
          jobId,
          jobCostCategoryId: comp.categoryId || null,
          jobCostItemId: comp.id,
          categoryName: comp.category?.name || "General Cost Items",
          itemNumber: comp.itemNumber ?? null,
          itemDescription: comp.description,
          rcNrc: comp.rcNrc || null,
          estimatedQuantity: roundFinancial(comp.quantity || 1, 4).toFixed(4),
          estimatedRate: roundFinancial(comp.rate || 0, 2).toFixed(2),
          estimatedTotalCost: roundFinancial(comp.totalCost || 0, 2).toFixed(2),
          requestedAmount: roundFinancial(
            getAmt(requestedAmountsByItemId, comp.id),
            2
          ).toFixed(2),
          approvedAmount: roundFinancial(
            getAmt(approvedAmountsByItemId, comp.id),
            2
          ).toFixed(2),
        })),
      });
    }
    return;
  }

  if (replaceExisting) {
    await tx.$executeRaw(
      Prisma.sql`DELETE FROM "iou_requested_components" WHERE "iou_id" = ${iouId}`
    );
  }

  for (const comp of components) {
    const newId = `irc_${crypto.randomUUID().replace(/-/g, "")}`;
    const reqAmtStr = roundFinancial(
      getAmt(requestedAmountsByItemId, comp.id),
      2
    ).toFixed(2);
    const appAmtStr = roundFinancial(
      getAmt(approvedAmountsByItemId, comp.id),
      2
    ).toFixed(2);
    await tx.$executeRaw(
      Prisma.sql`
        INSERT INTO "iou_requested_components" (
          "id",
          "iou_id",
          "job_id",
          "job_cost_category_id",
          "job_cost_item_id",
          "category_name",
          "item_number",
          "item_description",
          "rc_nrc",
          "estimated_quantity",
          "estimated_rate",
          "estimated_total_cost",
          "requested_amount",
          "approved_amount",
          "created_at",
          "updated_at"
        ) VALUES (
          ${newId},
          ${iouId},
          ${jobId},
          ${comp.categoryId || null},
          ${comp.id},
          ${comp.category?.name || "General Cost Items"},
          ${comp.itemNumber ?? null},
          ${comp.description},
          ${comp.rcNrc || null},
          ${roundFinancial(comp.quantity || 1, 4).toFixed(4)}::decimal,
          ${roundFinancial(comp.rate || 0, 2).toFixed(2)}::decimal,
          ${roundFinancial(comp.totalCost || 0, 2).toFixed(2)}::decimal,
          ${reqAmtStr}::decimal,
          ${appAmtStr}::decimal,
          NOW(),
          NOW()
        )
      `
    );
  }
}

// ─── Serializers ──────────────────────────────────────────────────────────────

export function serializeIouSettlement(s: any) {
  const items = (s.items || []).map((it: any) => ({
    id: it.id,
    settlementId: it.settlementId,
    jobId: it.jobId,
    rowNumber: it.rowNumber,
    expenseDate: toDateKey(it.expenseDate) || "",
    isUnbudgeted: Boolean(it.isUnbudgeted),
    jobCostCategoryId: it.jobCostCategoryId || null,
    jobCostCategoryName: it.jobCostCategoryName || null,
    jobCostItemId: it.jobCostItemId || null,
    componentName: it.componentName,
    expenseClassification: it.expenseClassification || null,
    description: it.description,
    vendorName: it.vendorName || null,
    receiptNumber: it.receiptNumber || null,
    quantity: it.quantity != null ? Number(it.quantity) : null,
    unit: it.unit || null,
    unitPrice: it.unitPrice != null ? Number(it.unitPrice) : null,
    amount: Number(it.amount || 0),
    paymentSource: it.paymentSource || "COMPANY_ADVANCE",
    companyAdvanceAmount: Number(it.companyAdvanceAmount ?? it.amount ?? 0),
    personalMoneyAmount: Number(it.personalMoneyAmount ?? 0),
    notes: it.notes || null,
    status: it.status,
    cancellationReason: it.cancellationReason || null,
    attachments: (it.attachments || [])
      .filter((a: any) => !a.deletedAt)
      .map((a: any) => ({
        id: a.id,
        settlementId: a.settlementId,
        expenseItemId: a.expenseItemId || null,
        iouId: a.iouId || null,
        jobId: a.jobId || null,
        scope: a.scope,
        fileName: a.fileName,
        originalFileName: a.originalFileName || a.fileName,
        storedFileName: a.storedFileName || null,
        bucketName: a.bucketName,
        storagePath: a.storagePath,
        fileSize: a.fileSize,
        fileType: a.fileType || null,
        mimeType: a.mimeType,
        fileUrl: `/api/iou-settlements/attachments/${a.id}`,
        uploadedById: a.uploadedById || null,
        uploadedByName: a.uploadedBy?.name || null,
        createdAt: a.createdAt ? new Date(a.createdAt).toISOString() : "",
      })),
    createdAt: it.createdAt ? new Date(it.createdAt).toISOString() : "",
  }));

  const attachments = (s.attachments || [])
    .filter((a: any) => !a.deletedAt)
    .map((a: any) => ({
      id: a.id,
      settlementId: a.settlementId,
      expenseItemId: a.expenseItemId || null,
      iouId: a.iouId || null,
      jobId: a.jobId || null,
      scope: a.scope,
      fileName: a.fileName,
      originalFileName: a.originalFileName || a.fileName,
      storedFileName: a.storedFileName || null,
      bucketName: a.bucketName,
      storagePath: a.storagePath,
      fileSize: a.fileSize,
      fileType: a.fileType || null,
      mimeType: a.mimeType,
      fileUrl: `/api/iou-settlements/attachments/${a.id}`,
      uploadedById: a.uploadedById || null,
      uploadedByName: a.uploadedBy?.name || null,
      createdAt: a.createdAt ? new Date(a.createdAt).toISOString() : "",
    }));

  const empPayments = (s.employeeReimbursementPayments || []).map((p: any) => ({
    id: p.id,
    paymentNumber: p.paymentNumber,
    settlementId: p.settlementId,
    settlementNumber: s.settlementNumber,
    iouId: p.iouId,
    iouNumber: s.iou?.iouNumber || null,
    jobId: p.jobId,
    jobCode: s.job?.jobCode || null,
    jobName: s.job?.name || null,
    employeeId: p.employeeId,
    employeeCode: resolveEmployeeCode(p.employee || s.employee),
    employeeName: p.employee?.name || s.employee?.name || null,
    employeeEmail: p.employee?.email || s.employee?.email || null,
    paymentDate: toDateKey(p.paymentDate) || "",
    amount: Number(p.amount || 0),
    paymentMethod: p.paymentMethod,
    referenceNumber: p.referenceNumber || null,
    notes: p.notes || null,
    hasAttachment: Boolean(p.attachmentStoragePath),
    attachmentName: p.attachmentOriginalName || p.attachmentName || null,
    attachmentUrl: p.attachmentStoragePath
      ? `/api/employee-reimbursements/payments/${p.id}/receipt`
      : null,
    attachmentSize: p.attachmentSize || null,
    attachmentMimeType: p.attachmentMimeType || null,
    status: p.status,
    reversedAt: p.reversedAt ? new Date(p.reversedAt).toISOString() : null,
    reversedByName: p.reversedBy?.name || null,
    reversalReason: p.reversalReason || null,
    createdByName: p.createdBy?.name || null,
    createdAt: p.createdAt ? new Date(p.createdAt).toISOString() : "",
  }));

  const isApprovedSettlement = String(s.status || "").toUpperCase() === "APPROVED";
  const sSummary = computeSettlementReimbursementSummary({
    iouAmountIssued: s.iou?.amountIssued ?? 0,
    items: s.items || [],
    employeeReimbursementPayments: s.employeeReimbursementPayments || [],
  });

  return {
    id: s.id,
    settlementNumber: s.settlementNumber,
    iouId: s.iouId,
    iouNumber: s.iou?.iouNumber || "",
    iouRequestedAmount: s.iou ? Number(s.iou.amountRequested || 0) : 0,
    iouApprovedAmount: s.iou ? Number(s.iou.amountApproved || 0) : 0,
    iouAmountIssued: s.iou ? Number(s.iou.amountIssued || 0) : 0,
    iouRemainingBalance: s.iou ? Number(s.iou.remainingBalance || 0) : 0,
    amountReturnedOnIou: s.iou ? Number(s.iou.totalReturnedAmount || 0) : 0,
    reimbursementDueOnIou: s.iou ? Number(s.iou.reimbursementDue || 0) : 0,
    jobId: s.jobId,
    jobCode: s.job?.jobCode || "NO-CODE",
    jobName: s.job?.name || "",
    clientName: s.job?.clientName || null,
    employeeId: s.employeeId,
    employeeCode: resolveEmployeeCode(s.employee),
    employeeName: s.employee?.name || "Employee",
    employeeEmail: s.employee?.email || null,
    settlementDate: toDateKey(s.settlementDate) || "",
    status: s.status,
    totalExpenseAmount: s.items ? sSummary.totalExpenseAmount : Number(s.totalExpenseAmount || 0),
    companyAdvanceUtilized: s.items
      ? sSummary.companyAdvanceUtilized
      : Number(s.companyAdvanceUtilized || 0),
    employeePersonalContribution: s.items
      ? sSummary.employeePersonalContribution
      : Number(s.employeePersonalContribution || 0),
    unusedCompanyAdvance: s.items
      ? sSummary.unusedCompanyAdvance
      : Number(s.unusedCompanyAdvance || 0),
    reimbursementPaidAmount: s.employeeReimbursementPayments
      ? sSummary.reimbursementPaidAmount
      : Number(s.reimbursementPaidAmount || 0),
    employeeReimbursementPayable: !isApprovedSettlement
      ? 0
      : s.items && s.employeeReimbursementPayments
      ? sSummary.employeeReimbursementPayable
      : Number(s.employeeReimbursementPayable || 0),
    reimbursementStatus: !isApprovedSettlement
      ? "NONE"
      : s.items && s.employeeReimbursementPayments
      ? sSummary.reimbursementStatus
      : s.reimbursementStatus || "NONE",
    employeeReimbursementPayments: empPayments,
    notes: s.notes || null,
    requiresReapproval: Boolean(s.requiresReapproval),
    reapprovalReason: s.reapprovalReason || null,
    submittedById: s.submittedById || null,
    submittedByName: s.submittedBy?.name || null,
    submittedAt: s.submittedAt ? new Date(s.submittedAt).toISOString() : null,
    approvedById: s.approvedById || null,
    approvedByName: s.approvedBy?.name || null,
    approvedAt: s.approvedAt ? new Date(s.approvedAt).toISOString() : null,
    rejectedById: s.rejectedById || null,
    rejectedByName: s.rejectedBy?.name || null,
    rejectedAt: s.rejectedAt ? new Date(s.rejectedAt).toISOString() : null,
    rejectionReason: s.rejectionReason || null,
    cancelledById: s.cancelledById || null,
    cancelledByName: s.cancelledBy?.name || null,
    cancelledAt: s.cancelledAt ? new Date(s.cancelledAt).toISOString() : null,
    cancellationReason: s.cancellationReason || null,
    createdById: s.createdById || null,
    createdByName: s.createdBy?.name || null,
    items,
    attachments,
    additionalApprovals: (s.additionalApprovals || []).map((a: any) => ({
      id: a.id,
      requestNumber: a.requestNumber,
      settlementExpenseItemId: a.settlementExpenseItemId,
      componentName: a.componentName,
      isUnbudgeted: Boolean(a.isUnbudgeted),
      approvedIouAmount: Number(a.approvedIouAmount || 0),
      actualExpenseAmount: Number(a.actualExpenseAmount || 0),
      additionalAmountRequested: Number(a.additionalAmountRequested || 0),
      approvedAdditionalAmount: Number(a.approvedAdditionalAmount || 0),
      rejectedAdditionalAmount: Number(a.rejectedAdditionalAmount || 0),
      status: a.status,
      decidedByName: a.decidedBy?.name || null,
      decidedAt: a.decidedAt ? new Date(a.decidedAt).toISOString() : null,
      rejectionReason: a.rejectionReason || null,
    })),
    auditLogs: (s.auditLogs || []).map((l: any) => ({
      id: l.id,
      settlementId: l.settlementId,
      iouId: l.iouId,
      userId: l.userId || null,
      userName: l.user?.name || "System",
      action: l.action,
      reason: l.reason || null,
      previousData: l.previousData,
      newData: l.newData,
      createdAt: l.createdAt ? new Date(l.createdAt).toISOString() : "",
    })),
    itemCount: s._count?.items ?? items.length,
    budgetedItemCount: items.filter((i: any) => !i.isUnbudgeted && i.status === "ACTIVE").length,
    unbudgetedItemCount: items.filter((i: any) => i.isUnbudgeted && i.status === "ACTIVE").length,
    createdAt: s.createdAt ? new Date(s.createdAt).toISOString() : "",
    updatedAt: s.updatedAt ? new Date(s.updatedAt).toISOString() : "",
  };
}

export function serializeIou(iou: any) {
  const summary = computeIouFinancialSummary({
    amountIssued: iou.amountIssued,
    settlements: iou.settlements || [],
    returns: iou.returns || [],
    reimbursements: iou.reimbursements || [],
    employeeReimbursementPayments: iou.employeeReimbursementPayments || [],
  });

  return {
    id: iou.id,
    iouNumber: iou.iouNumber,
    jobId: iou.jobId,
    jobCode: iou.job?.jobCode || "NO-CODE",
    jobName: iou.job?.name || "",
    clientName: iou.job?.clientName || null,
    jobStatus: iou.job?.status || undefined,
    requestedById: iou.requestedById,
    requestedByName: iou.requestedBy?.name || "Employee",
    requestedByEmail: iou.requestedBy?.email || null,
    requestedByEmployeeCode: resolveEmployeeCode(iou.requestedBy),
    iouDate: toDateKey(iou.iouDate) || "",
    purpose: iou.purpose,
    notes: iou.notes || null,
    currency: iou.currency || "LKR",
    amountRequested: Number(iou.amountRequested || 0),
    amountApproved: Number(iou.amountApproved || 0),
    amountIssued: Number(iou.amountIssued || 0),
    advanceOverrideReason: iou.advanceOverrideReason || null,
    totalSettledAmount:
      iou.settlements ? summary.totalSettledAmount : Number(iou.totalSettledAmount || 0),
    companyAdvanceUtilized:
      iou.settlements ? summary.companyAdvanceUtilized : Number(iou.companyAdvanceUtilized || 0),
    employeePersonalContribution:
      iou.settlements
        ? summary.employeePersonalContribution
        : Number(iou.employeePersonalContribution || 0),
    totalReturnedAmount:
      iou.returns ? summary.totalReturnedAmount : Number(iou.totalReturnedAmount || 0),
    totalReimbursedAmount:
      iou.reimbursements || iou.employeeReimbursementPayments
        ? summary.totalReimbursedAmount
        : Number(iou.totalReimbursedAmount || 0),
    remainingBalance:
      iou.settlements ? summary.remainingBalance : Number(iou.remainingBalance || 0),
    reimbursementDue:
      iou.settlements ? summary.reimbursementDue : Number(iou.reimbursementDue || 0),
    pendingSettlementAmount: summary.pendingSettlementAmount,
    hasUnresolvedSettlement: summary.hasUnresolvedSettlement,
    status: iou.status,
    issueMethod: iou.issueMethod || null,
    issueReference: iou.issueReference || null,
    submittedById: iou.submittedById || null,
    submittedByName: iou.submittedBy?.name || null,
    submittedAt: iou.submittedAt ? new Date(iou.submittedAt).toISOString() : null,
    approvedById: iou.approvedById || null,
    approvedByName: iou.approvedBy?.name || null,
    approvedAt: iou.approvedAt ? new Date(iou.approvedAt).toISOString() : null,
    rejectedById: iou.rejectedById || null,
    rejectedByName: iou.rejectedBy?.name || null,
    rejectedAt: iou.rejectedAt ? new Date(iou.rejectedAt).toISOString() : null,
    rejectionReason: iou.rejectionReason || null,
    issuedById: iou.issuedById || null,
    issuedByName: iou.issuedBy?.name || null,
    issuedAt: iou.issuedAt ? new Date(iou.issuedAt).toISOString() : null,
    cancelledById: iou.cancelledById || null,
    cancelledByName: iou.cancelledBy?.name || null,
    cancelledAt: iou.cancelledAt ? new Date(iou.cancelledAt).toISOString() : null,
    cancellationReason: iou.cancellationReason || null,
    settledAt: iou.settledAt ? new Date(iou.settledAt).toISOString() : null,
    createdById: iou.createdById || null,
    createdByName: iou.createdBy?.name || null,
    settlements: (iou.settlements || []).map(serializeIouSettlement),
    requestedComponents: (iou.requestedComponents || []).map((rc: any) => ({
      id: rc.id,
      iouId: rc.iouId,
      jobId: rc.jobId,
      jobCostCategoryId: rc.jobCostCategoryId || rc.jobCostItem?.categoryId || null,
      jobCostItemId: rc.jobCostItemId,
      categoryName: rc.jobCostCategory?.name || rc.categoryName || "General Cost Items",
      itemNumber: rc.itemNumber ?? rc.jobCostItem?.itemNumber ?? null,
      itemDescription: rc.jobCostItem?.description || rc.itemDescription || "",
      rcNrc: rc.rcNrc ?? rc.jobCostItem?.rcNrc ?? null,
      estimatedQuantity: Number(rc.jobCostItem?.quantity ?? rc.estimatedQuantity ?? 1),
      estimatedRate: Number(rc.jobCostItem?.rate ?? rc.estimatedRate ?? 0),
      estimatedTotalCost: Number(rc.jobCostItem?.totalCost ?? rc.estimatedTotalCost ?? 0),
      requestedAmount: Number(rc.requestedAmount ?? 0),
      approvedAmount: Number(rc.approvedAmount ?? 0),
      createdAt: rc.createdAt ? new Date(rc.createdAt).toISOString() : undefined,
    })),
    returns: (iou.returns || []).map((r: any) => ({
      id: r.id,
      returnNumber: r.returnNumber,
      iouId: r.iouId,
      jobId: r.jobId,
      returnDate: toDateKey(r.returnDate) || "",
      amount: Number(r.amount || 0),
      paymentMethod: r.paymentMethod,
      referenceNumber: r.referenceNumber || null,
      receivedById: r.receivedById || null,
      receivedByName: r.receivedBy?.name || null,
      returnedById: r.returnedById || null,
      returnedByName: r.returnedBy?.name || null,
      notes: r.notes || null,
      status: r.status,
      cancellationReason: r.cancellationReason || null,
      cancelledAt: r.cancelledAt ? new Date(r.cancelledAt).toISOString() : null,
      cancelledByName: r.cancelledBy?.name || null,
      createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : "",
    })),
    reimbursements: (iou.reimbursements || []).map((rmb: any) => ({
      id: rmb.id,
      reimbursementNumber: rmb.reimbursementNumber,
      iouId: rmb.iouId,
      settlementId: rmb.settlementId || null,
      settlementNumber: rmb.settlement?.settlementNumber || null,
      jobId: rmb.jobId,
      employeeId: rmb.employeeId,
      employeeName: rmb.employee?.name || null,
      amount: Number(rmb.amount || 0),
      status: rmb.status,
      paymentDate: toDateKey(rmb.paymentDate) || null,
      paymentMethod: rmb.paymentMethod || null,
      referenceNumber: rmb.referenceNumber || null,
      notes: rmb.notes || null,
      attachmentName: rmb.attachmentName || null,
      attachmentOriginalName: rmb.attachmentOriginalName || null,
      attachmentBucket: rmb.attachmentBucket || null,
      attachmentStoragePath: rmb.attachmentStoragePath || null,
      attachmentSize: rmb.attachmentSize || null,
      attachmentMimeType: rmb.attachmentMimeType || null,
      authorizedByName: rmb.authorizedBy?.name || null,
      authorizedAt: rmb.authorizedAt ? new Date(rmb.authorizedAt).toISOString() : null,
      paidByName: rmb.paidBy?.name || null,
      paidAt: rmb.paidAt ? new Date(rmb.paidAt).toISOString() : null,
      cancelledByName: rmb.cancelledBy?.name || null,
      cancelledAt: rmb.cancelledAt ? new Date(rmb.cancelledAt).toISOString() : null,
      cancellationReason: rmb.cancellationReason || null,
      createdAt: rmb.createdAt ? new Date(rmb.createdAt).toISOString() : "",
    })),
    approvalHistory: (iou.approvalHistory || []).map((h: any) => ({
      id: h.id,
      iouId: h.iouId,
      userId: h.userId || null,
      userName: h.user?.name || "System",
      userEmail: h.user?.email || null,
      action: h.action,
      previousStatus: h.previousStatus,
      newStatus: h.newStatus,
      reason: h.reason || null,
      notes: h.notes || null,
      createdAt: h.createdAt ? new Date(h.createdAt).toISOString() : "",
    })),
    auditLogs: (iou.auditLogs || []).map((l: any) => ({
      id: l.id,
      iouId: l.iouId,
      userId: l.userId || null,
      userName: l.user?.name || "System",
      action: l.action,
      reason: l.reason || null,
      previousData: l.previousData,
      newData: l.newData,
      createdAt: l.createdAt ? new Date(l.createdAt).toISOString() : "",
    })),
    settlementCount: iou._count?.settlements ?? (iou.settlements?.length || 0),
    createdAt: iou.createdAt ? new Date(iou.createdAt).toISOString() : "",
    updatedAt: iou.updatedAt ? new Date(iou.updatedAt).toISOString() : "",
  };
}
