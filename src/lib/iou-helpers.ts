import { Prisma } from "@prisma/client";
import crypto from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  type DbSchemaCapabilities,
  getDbSchemaCapabilities,
  sanitizeIouItemWriteData,
  sanitizeIouWriteData,
  sanitizeSettlementWriteData,
} from "@/lib/db-schema-compat";
import { Decimal, roundFinancial, toDecimal } from "@/lib/financial";
import {
  allocateIouDirectReimbursementsAcrossSettlements,
  computeComponentAutoReimbursement,
  computeIouFinancialSummary,
  computeSettlementItemApprovalSummary,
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
    | "employeeReimbursement"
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

export async function generateNextEmployeeReimbursementNumberTx(
  tx: Prisma.TransactionClient | any
) {
  return generateNextSequenceNumberTx(tx, "ERB", "employeeReimbursement", "reimbursementNumber");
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
 * Safely hydrates `employeeCode` from `users.employee_code` when that column exists
 * in the active database (e.g. migrated local DBs), without triggering Prisma errors on
 * environments where `users.employee_code` is absent (e.g. production Neon).
 */
export async function hydrateUserEmployeeCodes(
  client: any,
  caps: DbSchemaCapabilities,
  ...roots: any[]
): Promise<void> {
  if (!caps?.hasUserEmployeeCode || typeof client?.$queryRaw !== "function") return;

  const userObjects: any[] = [];
  const collect = (node: any) => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) collect(item);
      return;
    }
    if (typeof node !== "object") return;
    if (node.employee && typeof node.employee === "object" && node.employee.id) {
      userObjects.push(node.employee);
    }
    if (node.requestedBy && typeof node.requestedBy === "object" && node.requestedBy.id) {
      userObjects.push(node.requestedBy);
    }
    if (Array.isArray(node.payments)) collect(node.payments);
    if (Array.isArray(node.employeeReimbursements)) collect(node.employeeReimbursements);
    if (Array.isArray(node.employeeReimbursementPayments)) {
      collect(node.employeeReimbursementPayments);
    }
    if (node.iou && typeof node.iou === "object") collect(node.iou);
    if (node.settlement && typeof node.settlement === "object") collect(node.settlement);
  };

  for (const r of roots) collect(r);
  const ids = Array.from(new Set(userObjects.map((u) => u.id).filter(Boolean)));
  if (ids.length === 0) return;

  try {
    const codeRows: Array<{ id: string; employeeCode: string | null }> = await client.$queryRaw(
      Prisma.sql`SELECT id, employee_code AS "employeeCode" FROM "users" WHERE id IN (${Prisma.join(ids)})`
    );
    const codeById = new Map(codeRows.map((r) => [r.id, r.employeeCode]));
    for (const u of userObjects) {
      if (codeById.has(u.id)) {
        u.employeeCode = codeById.get(u.id) ?? null;
      }
    }
  } catch (err) {
    console.warn("hydrateUserEmployeeCodes skipped:", err);
  }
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
        orderBy: { createdAt: "asc" },
        select: buildIouSettlementSelect(caps, {
          items: {
            where: { status: "ACTIVE" },
            select: buildIouSettlementItemSelect(caps),
          },
          ...(caps.hasEmployeeReimbursementPayments
            ? {
                employeeReimbursementPayments: {
                  select: {
                    id: true,
                    employeeReimbursementId: true,
                    status: true,
                    amount: true,
                    createdAt: true,
                  },
                },
              }
            : {}),
          ...(caps.hasEmployeeReimbursements
            ? {
                employeeReimbursements: {
                  orderBy: { createdAt: "asc" },
                  select: {
                    id: true,
                    reimbursementAmount: true,
                    createdAt: true,
                  },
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
        orderBy: { createdAt: "asc" },
        select: { id: true, settlementId: true, status: true, amount: true },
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

  // Distribute PAID direct IOU reimbursements across approved settlements so both channels stay in sync
  const directCreditsBySettlementId = allocateIouDirectReimbursementsAcrossSettlements({
    iouAmountIssued: iou.amountIssued,
    settlements: iou.settlements || [],
    reimbursements: iou.reimbursements || [],
  });

  // Synchronize settlement-level personal money & reimbursement status fields inside tx
  for (const s of iou.settlements || []) {
    const stUpper = String(s.status || "").toUpperCase();
    const isApprovedSettlement = stUpper === "APPROVED" || stUpper === "PARTIALLY_APPROVED";
    const directCreds = directCreditsBySettlementId.get(s.id) || [];
    const sSummary = computeSettlementReimbursementSummary({
      iouAmountIssued: iou.amountIssued,
      settlementStatus: s.status,
      items: s.items || [],
      employeeReimbursementPayments: s.employeeReimbursementPayments || [],
      directReimbursementCredits: directCreds,
    });
    await (tx.iouSettlement as any).update({
      where: { id: s.id },
      data: sanitizeSettlementWriteData(
        {
          totalExpenseAmount: sSummary.totalExpenseAmount.toFixed(2),
          approvedExpenseAmount: sSummary.approvedExpenseAmount.toFixed(2),
          rejectedExpenseAmount: sSummary.rejectedExpenseAmount.toFixed(2),
          pendingExpenseAmount: sSummary.pendingExpenseAmount.toFixed(2),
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

    if (
      caps.hasEmployeeReimbursements &&
      Array.isArray(s.employeeReimbursements) &&
      s.employeeReimbursements.length > 0
    ) {
      const directCreditsAsPayments = directCreds.map((c, idx) => ({
        id: `direct-rmb-${s.id}-${idx}`,
        employeeReimbursementId: null,
        status: "ACTIVE",
        amount: c.amount,
      }));
      await syncEmployeeReimbursementBalancesTx(
        tx,
        s.employeeReimbursements,
        [...(s.employeeReimbursementPayments || []), ...directCreditsAsPayments]
      );
    }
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
 * Synchronizes `paidAmount`, `outstandingBalance`, and `paymentStatus` across all
 * `EmployeeReimbursement` rows of a settlement from active `EmployeeReimbursementPayment`s.
 */
export async function syncEmployeeReimbursementBalancesTx(
  tx: Prisma.TransactionClient | any,
  reimbursements: Array<{ id: string; reimbursementAmount: any }>,
  payments: Array<{
    id: string;
    employeeReimbursementId?: string | null;
    status: string;
    amount: any;
  }>
): Promise<void> {
  if (!reimbursements.length || !tx?.employeeReimbursement) return;

  const activePayments = payments.filter((p) => String(p.status).toUpperCase() === "ACTIVE");
  const paidByErId = new Map<string, Decimal>();
  let unlinkedPaidDec = new Decimal(0);

  for (const p of activePayments) {
    const amt = roundFinancial(p.amount || 0, 2);
    if (amt.lte(0)) continue;
    if (p.employeeReimbursementId) {
      paidByErId.set(
        p.employeeReimbursementId,
        roundFinancial((paidByErId.get(p.employeeReimbursementId) || new Decimal(0)).plus(amt), 2)
      );
    } else {
      unlinkedPaidDec = roundFinancial(unlinkedPaidDec.plus(amt), 2);
    }
  }

  for (const er of reimbursements) {
    const targetDec = Decimal.max(0, roundFinancial(er.reimbursementAmount || 0, 2));
    const directPaid = paidByErId.get(er.id) || new Decimal(0);
    const remainingCapacity = Decimal.max(0, roundFinancial(targetDec.minus(directPaid), 2));
    const absorbedUnlinked = Decimal.min(remainingCapacity, unlinkedPaidDec);
    unlinkedPaidDec = roundFinancial(unlinkedPaidDec.minus(absorbedUnlinked), 2);

    const paidDec = Decimal.min(targetDec, roundFinancial(directPaid.plus(absorbedUnlinked), 2));
    const outstandingDec = Decimal.max(0, roundFinancial(targetDec.minus(paidDec), 2));

    let paymentStatus: "NONE" | "PENDING" | "PARTIALLY_PAID" | "PAID" = "NONE";
    if (targetDec.gt(0)) {
      if (outstandingDec.lte(0)) {
        paymentStatus = "PAID";
      } else if (paidDec.gt(0)) {
        paymentStatus = "PARTIALLY_PAID";
      } else {
        paymentStatus = "PENDING";
      }
    }

    await (tx.employeeReimbursement as any).update({
      where: { id: er.id },
      data: {
        paidAmount: paidDec.toFixed(2),
        outstandingBalance: outstandingDec.toFixed(2),
        paymentStatus,
      },
      select: { id: true },
    });
  }
}

export interface ResolvedSettlementLineBaseline {
  iouRequestedComponentId: string | null;
  hasComponentAllocation: boolean;
  originalComponentAmount: number;
  requestedIouAmount: number;
  approvedIouAmount: number;
  remainingApprovedIouAmount: number;
  actualFundIssued: number;
  remainingFundIssuedAmount: number;
  paymentSource: "COMPANY_ADVANCE" | "EMPLOYEE_PERSONAL" | "SPLIT";
  companyAdvanceAmount: number;
  personalMoneyAmount: number;
}

/**
 * Resolves the authoritative Actual Fund Issued allocated to each requested component of an IOU:
 * - Uses persisted `rc.issuedAmount` when present and > 0 across components.
 * - Otherwise derives cleanly from `iou.amountIssued` (100% for single-component IOUs,
 *   or proportional by approvedAmount / requestedAmount for multi-component IOUs).
 */
export function resolveIouComponentIssuedMap(iou: {
  amountIssued?: any;
  requestedComponents?: Array<any>;
}): Map<string, Decimal> {
  const result = new Map<string, Decimal>();
  const comps = iou?.requestedComponents || [];
  if (comps.length === 0) return result;

  const explicitTotal = comps.reduce(
    (s: Decimal, rc: any) => s.plus(Decimal.max(0, roundFinancial(rc.issuedAmount || 0, 2))),
    new Decimal(0)
  );
  if (explicitTotal.gt(0)) {
    for (const rc of comps) {
      if (rc.jobCostItemId) {
        result.set(rc.jobCostItemId, Decimal.max(0, roundFinancial(rc.issuedAmount || 0, 2)));
      }
    }
    return result;
  }

  const totalIssuedDec = Decimal.max(0, roundFinancial(iou?.amountIssued || 0, 2));
  if (totalIssuedDec.lte(0)) {
    for (const rc of comps) {
      if (rc.jobCostItemId) result.set(rc.jobCostItemId, new Decimal(0));
    }
    return result;
  }

  if (comps.length === 1 && comps[0].jobCostItemId) {
    result.set(comps[0].jobCostItemId, totalIssuedDec);
    return result;
  }

  const weightSum = comps.reduce(
    (s: Decimal, rc: any) =>
      s.plus(
        Decimal.max(
          0,
          roundFinancial(
            Number(rc.approvedAmount || 0) > 0
              ? rc.approvedAmount
              : Number(rc.requestedAmount || 0) > 0
              ? rc.requestedAmount
              : 0,
            2
          )
        )
      ),
    new Decimal(0)
  );

  let allocated = new Decimal(0);
  for (let i = 0; i < comps.length; i++) {
    const rc = comps[i];
    if (!rc.jobCostItemId) continue;
    let part: Decimal;
    if (i === comps.length - 1) {
      part = roundFinancial(Decimal.max(0, totalIssuedDec.minus(allocated)), 2);
    } else if (weightSum.gt(0)) {
      const w = Decimal.max(
        0,
        roundFinancial(
          Number(rc.approvedAmount || 0) > 0 ? rc.approvedAmount : rc.requestedAmount || 0,
          2
        )
      );
      part = roundFinancial(totalIssuedDec.mul(w.div(weightSum)), 2);
      allocated = allocated.plus(part);
    } else {
      part = roundFinancial(totalIssuedDec.div(comps.length), 2);
      allocated = allocated.plus(part);
    }
    result.set(rc.jobCostItemId, part);
  }
  return result;
}

/**
 * Computes per-line component baselines (`Original Component Amount`, `Requested IOU Amount`,
 * `Approved IOU Amount`, `Actual Fund Issued`) and auto-derived
 * `Employee Reimbursement = max(0, Actual Settlement Expense - Actual Fund Issued)`
 * cleanly inside a transaction without relying on client-supplied reimbursement figures.
 */
export async function resolveSettlementLineApprovedBaselinesTx(
  tx: Prisma.TransactionClient | any,
  {
    iouId,
    excludeSettlementId,
    items,
  }: {
    iouId: string;
    excludeSettlementId?: string | null;
    items: Array<{
      jobCostItemId?: string | null;
      isUnbudgeted?: boolean;
      amount: number;
      paymentSource?: string | null;
      companyAdvanceAmount?: number | null;
      personalMoneyAmount?: number | null;
    }>;
  }
): Promise<{
  advanceOverrideActive: boolean;
  lines: ResolvedSettlementLineBaseline[];
}> {
  const caps = await getDbSchemaCapabilities(tx);
  const iou = await (tx.iou as any).findUnique({
    where: { id: iouId },
    select: {
      id: true,
      amountRequested: true,
      amountApproved: true,
      amountIssued: true,
      requestedComponents: {
        orderBy: [{ itemNumber: "asc" }, { createdAt: "asc" }],
        include: {
          jobCostItem: { select: { id: true, totalCost: true } },
        },
      },
      settlements: {
        where: {
          deletedAt: null,
          status: caps.hasItemLevelApprovals
            ? { in: ["APPROVED", "PARTIALLY_APPROVED"] }
            : "APPROVED",
          ...(excludeSettlementId ? { id: { not: excludeSettlementId } } : {}),
        },
        select: {
          id: true,
          items: {
            where: {
              status: "ACTIVE",
              ...(caps.hasItemLevelApprovals ? { approvalStatus: "APPROVED" } : {}),
            },
            select: { jobCostItemId: true, isUnbudgeted: true, amount: true, companyAdvanceAmount: true },
          },
        },
      },
    },
  });

  if (!iou) {
    throw Object.assign(new Error("Related IOU not found."), { status: 404 });
  }

  const priorApprovedSpentByCostItem = new Map<string, Decimal>();
  let priorUnbudgetedAdvanceUsedDec = new Decimal(0);
  for (const s of iou.settlements || []) {
    for (const it of s.items || []) {
      if (it.jobCostItemId && !it.isUnbudgeted) {
        const prev = priorApprovedSpentByCostItem.get(it.jobCostItemId) || new Decimal(0);
        priorApprovedSpentByCostItem.set(
          it.jobCostItemId,
          roundFinancial(prev.plus(toDecimal(it.amount)), 2)
        );
      } else {
        priorUnbudgetedAdvanceUsedDec = roundFinancial(
          priorUnbudgetedAdvanceUsedDec.plus(
            toDecimal(it.companyAdvanceAmount ?? it.amount ?? 0)
          ),
          2
        );
      }
    }
  }

  const reqCompByCostItem = new Map<string, any>();
  for (const rc of iou.requestedComponents || []) {
    if (rc.jobCostItemId) {
      reqCompByCostItem.set(rc.jobCostItemId, rc);
    }
  }

  const issuedMapByCostItem = resolveIouComponentIssuedMap(iou);
  const remainingApprovedByCostItem = new Map<string, Decimal>();
  const remainingIssuedByCostItem = new Map<string, Decimal>();
  let totalCompIssuedAllocated = new Decimal(0);

  for (const [costItemId, rc] of reqCompByCostItem.entries()) {
    const compApproved = Decimal.max(0, roundFinancial(rc.approvedAmount || 0, 2));
    const compIssued = issuedMapByCostItem.get(costItemId) || new Decimal(0);
    totalCompIssuedAllocated = roundFinancial(totalCompIssuedAllocated.plus(compIssued), 2);
    const priorSpent = priorApprovedSpentByCostItem.get(costItemId) || new Decimal(0);

    remainingApprovedByCostItem.set(
      costItemId,
      Decimal.max(0, roundFinancial(compApproved.minus(priorSpent), 2))
    );
    remainingIssuedByCostItem.set(
      costItemId,
      Decimal.max(0, roundFinancial(compIssued.minus(priorSpent), 2))
    );
  }

  const issuedDec = roundFinancial(iou.amountIssued || 0, 2);
  const approvedDec = roundFinancial(iou.amountApproved || 0, 2);
  const advanceOverrideActive = issuedDec.gt(approvedDec);

  let remainingUnallocatedPoolDec = Decimal.max(
    0,
    roundFinancial(
      issuedDec.minus(totalCompIssuedAllocated).minus(priorUnbudgetedAdvanceUsedDec),
      2
    )
  );

  // Fallback original estimate lookup for jobCostItemId if user settled a job item not originally listed in IouRequestedComponent
  const itemIdsToFetch = Array.from(
    new Set(
      items
        .map((it) => it.jobCostItemId)
        .filter((cid): cid is string => Boolean(cid && !reqCompByCostItem.has(cid)))
    )
  );
  const extraJobCostItems = itemIdsToFetch.length
    ? await tx.jobCostItem.findMany({
        where: { id: { in: itemIdsToFetch } },
        select: { id: true, totalCost: true },
      })
    : [];
  const extraCostById = new Map<string, number>();
  for (const jci of extraJobCostItems) {
    extraCostById.set(jci.id, roundFinancial(jci.totalCost || 0, 2).toNumber());
  }

  const lines: ResolvedSettlementLineBaseline[] = [];

  for (const it of items) {
    const costItemId = !it.isUnbudgeted ? it.jobCostItemId || null : null;
    const rc = costItemId ? reqCompByCostItem.get(costItemId) : null;
    const hasComponentAllocation = Boolean(rc);

    const originalComponentAmount = rc
      ? roundFinancial(rc.jobCostItem?.totalCost ?? rc.estimatedTotalCost ?? 0, 2).toNumber()
      : costItemId && extraCostById.has(costItemId)
      ? extraCostById.get(costItemId)!
      : 0;
    const requestedIouAmount = rc ? roundFinancial(rc.requestedAmount || 0, 2).toNumber() : 0;
    const compApprovedTotal = rc ? roundFinancial(rc.approvedAmount || 0, 2).toNumber() : 0;
    const compIssuedTotal = rc
      ? (issuedMapByCostItem.get(costItemId!) || new Decimal(0)).toNumber()
      : remainingUnallocatedPoolDec.toNumber();

    let remainingApproved = 0;
    let remainingFundIssued = 0;

    if (rc && costItemId) {
      const remAppDec = remainingApprovedByCostItem.get(costItemId) || new Decimal(0);
      const remIssDec = remainingIssuedByCostItem.get(costItemId) || new Decimal(0);
      remainingApproved = remAppDec.toNumber();
      remainingFundIssued = remIssDec.toNumber();

      // Consume balances across multiple settlement lines sharing the same component
      const amtDec = roundFinancial(it.amount || 0, 2);
      remainingApprovedByCostItem.set(
        costItemId,
        Decimal.max(0, roundFinancial(remAppDec.minus(amtDec), 2))
      );
      remainingIssuedByCostItem.set(
        costItemId,
        Decimal.max(0, roundFinancial(remIssDec.minus(amtDec), 2))
      );
    } else {
      remainingFundIssued = remainingUnallocatedPoolDec.toNumber();
      const amtDec = roundFinancial(it.amount || 0, 2);
      remainingUnallocatedPoolDec = Decimal.max(
        0,
        roundFinancial(remainingUnallocatedPoolDec.minus(amtDec), 2)
      );
    }

    const computed = computeComponentAutoReimbursement({
      fundIssuedAmount: remainingFundIssued,
      approvedIouAmount: remainingApproved,
      actualExpenseAmount: it.amount,
      hasComponentAllocation: hasComponentAllocation || remainingFundIssued > 0 || issuedDec.gt(0),
      advanceOverrideActive,
      explicitPaymentSource: it.paymentSource,
      explicitCompanyAdvance: it.companyAdvanceAmount,
      explicitPersonalMoney: it.personalMoneyAmount,
    });

    lines.push({
      iouRequestedComponentId: rc?.id || null,
      hasComponentAllocation,
      originalComponentAmount,
      requestedIouAmount,
      approvedIouAmount: compApprovedTotal,
      remainingApprovedIouAmount: remainingApproved,
      actualFundIssued: hasComponentAllocation ? compIssuedTotal : remainingFundIssued,
      remainingFundIssuedAmount: remainingFundIssued,
      paymentSource: computed.paymentSource,
      companyAdvanceAmount: computed.companyAdvanceAmount,
      personalMoneyAmount: computed.personalMoneyAmount,
    });
  }

  return { advanceOverrideActive, lines };
}

/**
 * Automatically creates / reconciles `EmployeeReimbursement` records ONLY AFTER an
 * `IouSettlement` receives final `APPROVED` status.
 * - Uses row-level PostgreSQL lock (`FOR UPDATE`) and `@unique settlementExpenseItemId`
 *   for strict concurrency safety & idempotency (duplicate approvals create zero extras).
 * - Automatically finalizes any still-`PENDING` overrun `AdditionalCostApproval` rows
 *   upon final settlement approval while respecting explicit prior decisions.
 * - Strictly creates NO positive records when Actual Expense <= Approved IOU Amount.
 */
export async function syncAutoEmployeeReimbursementsOnSettlementApprovalTx(
  tx: Prisma.TransactionClient | any,
  {
    settlementId,
    actorUserId,
    approvalDate,
  }: {
    settlementId: string;
    actorUserId?: string | null;
    approvalDate?: Date;
  }
): Promise<{
  createdCount: number;
  createdIds: string[];
  skipped: boolean;
}> {
  const caps = await getDbSchemaCapabilities(tx);
  if (!caps.hasEmployeeReimbursements) {
    return { createdCount: 0, createdIds: [], skipped: true };
  }

  await tx.$queryRaw`SELECT id FROM "iou_settlements" WHERE id = ${settlementId} FOR UPDATE`;

  const settlement = await (tx.iouSettlement as any).findUnique({
    where: { id: settlementId },
    include: {
      iou: {
        select: {
          id: true,
          iouNumber: true,
          amountRequested: true,
          amountApproved: true,
          amountIssued: true,
          requestedComponents: {
            include: {
              jobCostItem: { select: { id: true, totalCost: true } },
            },
          },
        },
      },
      job: { select: { id: true, jobCode: true, name: true } },
      employee: { select: { id: true, name: true, email: true } },
      items: {
        where: { status: "ACTIVE" },
        orderBy: { rowNumber: "asc" },
        include: {
          jobCostItem: { select: { id: true, totalCost: true } },
        },
      },
      additionalApprovals: {
        orderBy: { createdAt: "asc" },
      },
      employeeReimbursements: {
        orderBy: { createdAt: "asc" },
        include: {
          payments: { select: { id: true, status: true, amount: true } },
        },
      },
    },
  });

  const stUpper = String(settlement.status || "").toUpperCase();
  if (
    !settlement ||
    settlement.deletedAt ||
    (stUpper !== "APPROVED" && stUpper !== "PARTIALLY_APPROVED")
  ) {
    return { createdCount: 0, createdIds: [], skipped: true };
  }

  const effectiveApprovalDate = approvalDate || settlement.approvedAt || new Date();
  const approvedItemIds = new Set<string>();
  const rejectedItemIds = new Set<string>();
  const approvedItemList: any[] = [];

  for (const it of settlement.items || []) {
    const itemAppSt = caps.hasItemLevelApprovals
      ? String(it.approvalStatus || "PENDING").toUpperCase()
      : "APPROVED";
    if (itemAppSt === "APPROVED") {
      approvedItemIds.add(it.id);
      approvedItemList.push(it);
    } else if (itemAppSt === "REJECTED") {
      rejectedItemIds.add(it.id);
    }
  }

  // Never keep unpaid reimbursements for REJECTED or PENDING expense items (preserve records with payments > 0)
  for (const er of settlement.employeeReimbursements || []) {
    if (
      er.settlementExpenseItemId &&
      !approvedItemIds.has(er.settlementExpenseItemId) &&
      roundFinancial(er.paidAmount || 0, 2).lte(0)
    ) {
      await (tx.employeeReimbursement as any).delete({ where: { id: er.id } });
    }
  }

  // Finalize still-PENDING overrun AdditionalCostApprovals consistently with item-level decisions
  const pendingAddls = (settlement.additionalApprovals || []).filter(
    (a: any) => String(a.status || "").toUpperCase() === "PENDING"
  );
  for (const addl of pendingAddls) {
    const resolvedActorId = actorUserId || settlement.approvedById || null;
    const isRejectedItem = Boolean(
      addl.settlementExpenseItemId && rejectedItemIds.has(addl.settlementExpenseItemId)
    );
    if (addl.settlementExpenseItemId && !approvedItemIds.has(addl.settlementExpenseItemId) && !isRejectedItem) {
      // Pending item (should not occur on finalized settlement, skip safely)
      continue;
    }
    const newAddlStatus = isRejectedItem ? "REJECTED" : "APPROVED";
    const noteText = isRejectedItem
      ? "Automatically rejected because the underlying settlement expense item was rejected."
      : "Automatically approved alongside final IOU Settlement approval.";

    await (tx.additionalCostApproval as any).update({
      where: { id: addl.id },
      data: {
        status: newAddlStatus,
        approvedAdditionalAmount: isRejectedItem ? "0.00" : addl.additionalAmountRequested,
        rejectedAdditionalAmount: isRejectedItem ? addl.additionalAmountRequested : "0.00",
        ...(resolvedActorId ? { decidedBy: { connect: { id: resolvedActorId } } } : {}),
        decidedAt: effectiveApprovalDate,
        ...(isRejectedItem ? { rejectionReason: noteText } : {}),
        decisionNotes: noteText,
      },
    });
    if (tx.additionalCostApprovalHistory) {
      await (tx.additionalCostApprovalHistory as any).create({
        data: {
          additionalCostApprovalId: addl.id,
          userId: resolvedActorId,
          action: isRejectedItem
            ? "AUTO_REJECTED_ON_ITEM_REJECTION"
            : "AUTO_APPROVED_ON_SETTLEMENT_APPROVAL",
          previousStatus: addl.status,
          newStatus: newAddlStatus,
          approvedAmount: isRejectedItem ? "0.00" : addl.additionalAmountRequested,
          rejectedAmount: isRejectedItem ? addl.additionalAmountRequested : "0.00",
          notes: noteText,
        },
      });
    }
  }

  const addlByItemId = new Map<string, any>();
  for (const a of settlement.additionalApprovals || []) {
    if (a.settlementExpenseItemId) {
      addlByItemId.set(a.settlementExpenseItemId, a);
    }
  }

  const baselines = await resolveSettlementLineApprovedBaselinesTx(tx, {
    iouId: settlement.iouId,
    excludeSettlementId: settlement.id,
    items: approvedItemList.map((it: any) => ({
      jobCostItemId: it.jobCostItemId,
      isUnbudgeted: Boolean(it.isUnbudgeted),
      amount: Number(it.amount || 0),
      paymentSource: it.paymentSource,
      companyAdvanceAmount:
        it.companyAdvanceAmount != null ? Number(it.companyAdvanceAmount) : null,
      personalMoneyAmount:
        it.personalMoneyAmount != null ? Number(it.personalMoneyAmount) : null,
    })),
  });

  const existingByItemId = new Map<string, any>();
  for (const er of settlement.employeeReimbursements || []) {
    if (er.settlementExpenseItemId) {
      existingByItemId.set(er.settlementExpenseItemId, er);
    }
  }

  const createdRecords: any[] = [];
  const itemList = approvedItemList;

  for (let i = 0; i < itemList.length; i++) {
    const it = itemList[i];
    const base = baselines.lines[i];
    if (!base) continue;

    // Never override an explicit REJECTED additional approval with extra reimbursement
    const addl = addlByItemId.get(it.id);
    if (addl && String(addl.status || "").toUpperCase() === "REJECTED") {
      continue;
    }

    const reimbAmtDec = Decimal.max(0, roundFinancial(base.personalMoneyAmount || 0, 2));

    // Synchronize expense item payment source amounts so DB items always stay consistent
    await (tx.iouSettlementExpenseItem as any).update({
      where: { id: it.id },
      data: sanitizeIouItemWriteData(
        {
          paymentSource: base.paymentSource,
          companyAdvanceAmount: roundFinancial(base.companyAdvanceAmount, 2).toFixed(2),
          personalMoneyAmount: reimbAmtDec.toFixed(2),
        },
        caps
      ),
      select: { id: true },
    });

    const already = existingByItemId.get(it.id);
    if (already) {
      // Idempotent guard on repeated approvals; update values cleanly only if revised via re-approval with 0 payments
      const alreadyPaid = roundFinancial(already.paidAmount || 0, 2);
      if (alreadyPaid.lte(0)) {
        if (reimbAmtDec.lte(0)) {
          await (tx.employeeReimbursement as any).delete({ where: { id: already.id } });
        } else {
          const curDiff =
            Math.abs(Number(already.actualSettlementExpense) - Number(it.amount || 0)) > 0.01 ||
            Math.abs(Number(already.reimbursementAmount) - reimbAmtDec.toNumber()) > 0.01 ||
            Math.abs(Number(already.actualFundIssued || 0) - base.remainingFundIssuedAmount) > 0.01;
          if (curDiff) {
            await (tx.employeeReimbursement as any).update({
              where: { id: already.id },
              data: {
                ...(caps.hasReimbFundIssued
                  ? {
                      actualFundIssued: roundFinancial(base.remainingFundIssuedAmount, 2).toFixed(2),
                      employeePersonalContribution: reimbAmtDec.toFixed(2),
                    }
                  : {}),
                actualSettlementExpense: roundFinancial(it.amount || 0, 2).toFixed(2),
                reimbursementAmount: reimbAmtDec.toFixed(2),
                outstandingBalance: reimbAmtDec.toFixed(2),
                settlementApprovalDate: effectiveApprovalDate,
                updatedById: actorUserId || settlement.approvedById || null,
              },
            });
          }
        }
      }
      continue;
    }

    if (reimbAmtDec.lte(0)) {
      // Scenarios B & C: Actual Expense <= Actual Fund Issued -> DO NOT create positive reimbursement
      continue;
    }

    const reimbursementNumber = await generateNextEmployeeReimbursementNumberTx(tx);
    const created = await (tx.employeeReimbursement as any).create({
      data: {
        reimbursementNumber,
        settlementId: settlement.id,
        settlementExpenseItemId: it.id,
        iouId: settlement.iouId,
        iouRequestedComponentId: base.iouRequestedComponentId,
        jobId: settlement.jobId,
        jobCostCategoryId: it.jobCostCategoryId || null,
        jobCostItemId: it.jobCostItemId || null,
        employeeId: settlement.employeeId,
        componentName: it.componentName,
        originalComponentAmount: roundFinancial(base.originalComponentAmount, 2).toFixed(2),
        requestedIouAmount: roundFinancial(base.requestedIouAmount, 2).toFixed(2),
        approvedIouAmount: roundFinancial(
          base.hasComponentAllocation ? base.approvedIouAmount : base.remainingApprovedIouAmount,
          2
        ).toFixed(2),
        ...(caps.hasReimbFundIssued
          ? {
              actualFundIssued: roundFinancial(base.remainingFundIssuedAmount, 2).toFixed(2),
              employeePersonalContribution: reimbAmtDec.toFixed(2),
            }
          : {}),
        actualSettlementExpense: roundFinancial(it.amount || 0, 2).toFixed(2),
        reimbursementAmount: reimbAmtDec.toFixed(2),
        paidAmount: "0.00",
        outstandingBalance: reimbAmtDec.toFixed(2),
        paymentStatus: "PENDING",
        settlementApprovalDate: effectiveApprovalDate,
        createdById: actorUserId || settlement.approvedById || null,
        updatedById: actorUserId || settlement.approvedById || null,
      },
    });
    createdRecords.push(created);
  }

  if (createdRecords.length > 0) {
    const totalCreated = createdRecords.reduce(
      (sum, rec) => roundFinancial(sum.plus(toDecimal(rec.reimbursementAmount)), 2),
      new Decimal(0)
    );
    await (tx.iouSettlementAuditLog as any).create({
      data: {
        settlementId: settlement.id,
        iouId: settlement.iouId,
        userId: actorUserId || null,
        action: "AUTO_EMPLOYEE_REIMBURSEMENT_CREATED",
        reason: `Automatically generated ${createdRecords.length} Employee Reimbursement record(s) totaling LKR ${totalCreated.toFixed(
          2
        )} upon final settlement approval.`,
        newData: {
          reimbursementNumbers: createdRecords.map((c) => c.reimbursementNumber),
          totalReimbursementAmount: totalCreated.toNumber(),
        },
      },
    });

    const financeIds = await getFinanceReimbursementUserIdsTx(tx);
    await dispatchEmployeeReimbursementNotificationsTx(tx, {
      userIds: [...financeIds, settlement.employeeId],
      type: "EMPLOYEE_REIMBURSEMENT_CREATED",
      title: `Employee Reimbursement Generated — ${settlement.settlementNumber}`,
      message: `${
        settlement.employee?.name || "Employee"
      } has LKR ${totalCreated.toFixed(
        2
      )} approved employee reimbursement (${createdRecords
        .map((c) => c.reimbursementNumber)
        .join(", ")}) from ${settlement.settlementNumber}.`,
      linkUrl: "/admin/employee-reimbursements",
      dedupKeyPrefix: `erb:auto:${settlement.id}:${createdRecords.map((c) => c.id).join(",")}`,
      metadata: {
        settlementId: settlement.id,
        settlementNumber: settlement.settlementNumber,
        reimbursementIds: createdRecords.map((c) => c.id),
      },
    });
  }

  return {
    createdCount: createdRecords.length,
    createdIds: createdRecords.map((c) => c.id),
    skipped: false,
  };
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

  const caps = await getDbSchemaCapabilities(db);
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
        ...(caps.hasItemLevelApprovals ? { approvalStatus: "APPROVED" } : {}),
        settlement: {
          deletedAt: null,
          status: caps.hasItemLevelApprovals
            ? { in: ["APPROVED", "PARTIALLY_APPROVED"] }
            : "APPROVED",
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

export function buildIouEmployeeReimbursementPaymentsRelation(caps: DbSchemaCapabilities) {
  if (!caps.hasEmployeeReimbursementPayments) return {};
  return {
    employeeReimbursementPayments: {
      orderBy: [{ paymentDate: "desc" as const }, { createdAt: "desc" as const }],
      include: {
        employee: { select: { id: true, name: true, email: true } },
        createdBy: { select: { id: true, name: true } },
        reversedBy: { select: { id: true, name: true } },
        ...(caps.hasEmployeeReimbursements
          ? {
              employeeReimbursement: {
                select: { id: true, reimbursementNumber: true, componentName: true },
              },
            }
          : {}),
        settlement: { select: { id: true, settlementNumber: true } },
      },
    },
  };
}

function mapEmployeeReimbursementPaymentItem(
  p: any,
  ctx?: {
    reimbursementNumber?: string | null;
    settlementNumber?: string | null;
    iouNumber?: string | null;
    jobCode?: string | null;
    jobName?: string | null;
    fallbackEmployee?: any;
  }
) {
  const emp = p.employee || ctx?.fallbackEmployee;
  return {
    id: p.id,
    paymentNumber: p.paymentNumber,
    employeeReimbursementId: p.employeeReimbursementId || null,
    reimbursementNumber:
      p.employeeReimbursement?.reimbursementNumber || ctx?.reimbursementNumber || null,
    settlementId: p.settlementId,
    settlementNumber: p.settlement?.settlementNumber || ctx?.settlementNumber || null,
    iouId: p.iouId,
    iouNumber: p.iou?.iouNumber || ctx?.iouNumber || null,
    jobId: p.jobId,
    jobCode: p.job?.jobCode || ctx?.jobCode || null,
    jobName: p.job?.name || ctx?.jobName || null,
    employeeId: p.employeeId,
    employeeCode: resolveEmployeeCode(emp),
    employeeName: emp?.name || null,
    employeeEmail: emp?.email || null,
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
  };
}

// ─── Serializers ──────────────────────────────────────────────────────────────

export function serializeEmployeeReimbursement(er: any) {
  const empPayments = (er.payments || []).map((p: any) => ({
    id: p.id,
    paymentNumber: p.paymentNumber,
    employeeReimbursementId: p.employeeReimbursementId || er.id,
    reimbursementNumber: er.reimbursementNumber || null,
    settlementId: p.settlementId || er.settlementId,
    settlementNumber: er.settlement?.settlementNumber || null,
    iouId: p.iouId || er.iouId,
    iouNumber: er.iou?.iouNumber || null,
    jobId: p.jobId || er.jobId,
    jobCode: er.job?.jobCode || null,
    jobName: er.job?.name || null,
    employeeId: p.employeeId || er.employeeId,
    employeeCode: resolveEmployeeCode(p.employee || er.employee),
    employeeName: p.employee?.name || er.employee?.name || null,
    employeeEmail: p.employee?.email || er.employee?.email || null,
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

  return {
    id: er.id,
    reimbursementNumber: er.reimbursementNumber,
    settlementId: er.settlementId,
    settlementNumber: er.settlement?.settlementNumber || null,
    settlementExpenseItemId: er.settlementExpenseItemId || null,
    iouId: er.iouId,
    iouNumber: er.iou?.iouNumber || null,
    iouRequestedComponentId: er.iouRequestedComponentId || null,
    jobId: er.jobId,
    jobCode: er.job?.jobCode || "NO-CODE",
    jobName: er.job?.name || "",
    clientName: er.job?.clientName || null,
    jobCostCategoryId: er.jobCostCategoryId || null,
    jobCostCategoryName: er.jobCostCategory?.name || null,
    jobCostItemId: er.jobCostItemId || null,
    componentName: er.componentName,
    employeeId: er.employeeId,
    employeeCode: resolveEmployeeCode(er.employee),
    employeeName: er.employee?.name || "Employee",
    employeeEmail: er.employee?.email || null,
    originalComponentAmount: Number(er.originalComponentAmount || 0),
    requestedIouAmount: Number(er.requestedIouAmount || 0),
    approvedIouAmount: Number(er.approvedIouAmount || 0),
    actualFundIssued: Number(
      er.actualFundIssued ??
        er.iouRequestedComponent?.issuedAmount ??
        Math.max(0, Number(er.actualSettlementExpense || 0) - Number(er.reimbursementAmount || 0))
    ),
    actualSettlementExpense: Number(er.actualSettlementExpense || 0),
    employeePersonalContribution: Number(
      er.employeePersonalContribution ?? er.reimbursementAmount ?? 0
    ),
    reimbursementAmount: Number(er.reimbursementAmount || 0),
    paidAmount: Number(er.paidAmount || 0),
    outstandingBalance: Number(er.outstandingBalance || 0),
    paymentStatus: er.paymentStatus || "PENDING",
    settlementApprovalDate: er.settlementApprovalDate
      ? new Date(er.settlementApprovalDate).toISOString()
      : "",
    payments: empPayments,
    createdAt: er.createdAt ? new Date(er.createdAt).toISOString() : "",
    updatedAt: er.updatedAt ? new Date(er.updatedAt).toISOString() : "",
  };
}

export function serializeIouSettlement(
  s: any,
  directCreditsOverride?: Array<{ status?: string | null; amount?: unknown }>
) {
  const reqCompByCostItem = new Map<string, any>();
  for (const rc of s.iou?.requestedComponents || []) {
    if (rc.jobCostItemId) reqCompByCostItem.set(rc.jobCostItemId, rc);
  }
  const issuedByCostItem = s.iou ? resolveIouComponentIssuedMap(s.iou) : new Map<string, Decimal>();
  const stUpper = String(s.status || "").toUpperCase();
  const isApprovedSettlement = stUpper === "APPROVED" || stUpper === "PARTIALLY_APPROVED";
  const erByItemId = new Map<string, any>();
  for (const er of s.employeeReimbursements || []) {
    if (er.settlementExpenseItemId) {
      erByItemId.set(er.settlementExpenseItemId, serializeEmployeeReimbursement(er));
    }
  }

  const mapExpHistory = (h: any) => ({
    id: h.id,
    settlementId: h.settlementId,
    expenseItemId: h.expenseItemId,
    workflowId: h.workflowId || null,
    workflowStageOrder: h.workflowStageOrder ?? null,
    workflowStageName: h.workflowStageName || null,
    approverUserId: h.approverUserId || null,
    approverName: h.approverUser?.name || h.approverNameSnapshot || "System",
    decision: h.decision,
    comment: h.comment || null,
    previousStatus: h.previousStatus,
    newStatus: h.newStatus,
    createdAt: h.createdAt ? new Date(h.createdAt).toISOString() : "",
  });

  const items = (s.items || []).map((it: any) => {
    const rc = it.jobCostItemId ? reqCompByCostItem.get(it.jobCostItemId) : null;
    const compIssued =
      it.jobCostItemId && issuedByCostItem.has(it.jobCostItemId)
        ? issuedByCostItem.get(it.jobCostItemId)!.toNumber()
        : rc
        ? Number(rc.issuedAmount || 0)
        : s.iou && (s.items || []).length <= 1
        ? Number(s.iou.amountIssued || 0)
        : null;
    const itemApprovalStatus = String(
      it.approvalStatus || (isApprovedSettlement ? "APPROVED" : stUpper === "REJECTED" ? "REJECTED" : "PENDING")
    ).toUpperCase();
    const linkedEr = erByItemId.get(it.id) || null;
    const computedPersonal = Number(it.personalMoneyAmount ?? 0);
    const itemReimbPayable =
      itemApprovalStatus === "REJECTED"
        ? 0
        : linkedEr
        ? Number(linkedEr.outstandingBalance ?? linkedEr.reimbursementAmount ?? computedPersonal)
        : computedPersonal;

    return {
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
      originalComponentAmount:
        it.jobCostItem?.totalCost != null
          ? Number(it.jobCostItem.totalCost)
          : rc
          ? Number(rc.estimatedTotalCost || 0)
          : null,
      requestedIouAmount: rc ? Number(rc.requestedAmount || 0) : null,
      approvedIouAmount: rc ? Number(rc.approvedAmount || 0) : null,
      actualFundIssued: compIssued,
      paymentSource: it.paymentSource || "COMPANY_ADVANCE",
      companyAdvanceAmount: Number(it.companyAdvanceAmount ?? it.amount ?? 0),
      personalMoneyAmount: computedPersonal,
      employeeReimbursementPayable: itemReimbPayable,
      employeeReimbursement: linkedEr,
      notes: it.notes || null,
      status: it.status,
      approvalStatus: itemApprovalStatus,
      approvedById: it.approvedById || null,
      approvedByName: it.approvedBy?.name || null,
      approvedAt: it.approvedAt ? new Date(it.approvedAt).toISOString() : null,
      rejectedById: it.rejectedById || null,
      rejectedByName: it.rejectedBy?.name || null,
      rejectedAt: it.rejectedAt ? new Date(it.rejectedAt).toISOString() : null,
      decidedById: it.decidedById || null,
      decidedByName: it.decidedBy?.name || it.approvedBy?.name || it.rejectedBy?.name || null,
      decidedAt: it.decidedAt
        ? new Date(it.decidedAt).toISOString()
        : it.approvedAt
        ? new Date(it.approvedAt).toISOString()
        : it.rejectedAt
        ? new Date(it.rejectedAt).toISOString()
        : null,
      approverComment: it.approverComment || null,
      approvalHistories: (it.approvalHistories || []).map(mapExpHistory),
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
    };
  });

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
    employeeReimbursementId: p.employeeReimbursementId || null,
    reimbursementNumber: p.employeeReimbursement?.reimbursementNumber || null,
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

  const directCredits =
    directCreditsOverride !== undefined
      ? directCreditsOverride
      : s.iou?.reimbursements && Array.isArray(s.iou.settlements)
      ? allocateIouDirectReimbursementsAcrossSettlements({
          iouAmountIssued: s.iou.amountIssued,
          settlements: s.iou.settlements,
          reimbursements: s.iou.reimbursements,
        }).get(s.id) || []
      : s.iou?.reimbursements
      ? (s.iou.reimbursements || []).filter(
          (r: any) => String(r.status || "").toUpperCase() === "PAID" && r.settlementId === s.id
        )
      : [];

  const sSummary = computeSettlementReimbursementSummary({
    iouAmountIssued: s.iou?.amountIssued ?? 0,
    settlementStatus: s.status,
    items: s.items || [],
    employeeReimbursementPayments: s.employeeReimbursementPayments || [],
    directReimbursementCredits: directCredits,
  });
  const activeStats = computeSettlementItemApprovalSummary(
    s.items || [],
    isApprovedSettlement ? "APPROVED" : "PENDING"
  );

  const hasAuthoritativeDirectCredits =
    directCreditsOverride !== undefined ||
    Boolean(s.iou?.reimbursements && Array.isArray(s.iou?.settlements));
  const effectiveReimbPaid =
    s.employeeReimbursementPayments && hasAuthoritativeDirectCredits
      ? sSummary.reimbursementPaidAmount
      : Math.max(sSummary.reimbursementPaidAmount, Number(s.reimbursementPaidAmount || 0));
  const effectivePersonalContrib = s.items
    ? sSummary.employeePersonalContribution
    : Number(s.employeePersonalContribution || 0);
  const effectiveReimbPayable = !isApprovedSettlement
    ? 0
    : hasAuthoritativeDirectCredits && s.items && s.employeeReimbursementPayments
    ? sSummary.employeeReimbursementPayable
    : Math.max(0, roundFinancial(effectivePersonalContrib - effectiveReimbPaid, 2).toNumber());
  const effectiveReimbStatus = !isApprovedSettlement
    ? "NONE"
    : effectivePersonalContrib <= 0
    ? "NONE"
    : effectiveReimbPayable <= 0
    ? "PAID"
    : effectiveReimbPaid > 0
    ? "PARTIALLY_PAID"
    : "PENDING";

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
    approvedExpenseAmount: s.items
      ? activeStats.approvedExpenseAmount
      : Number(s.approvedExpenseAmount ?? (isApprovedSettlement ? s.totalExpenseAmount : 0)),
    rejectedExpenseAmount: s.items
      ? activeStats.rejectedExpenseAmount
      : Number(s.rejectedExpenseAmount ?? 0),
    pendingExpenseAmount: s.items
      ? activeStats.pendingExpenseAmount
      : Number(s.pendingExpenseAmount ?? 0),
    itemApprovalStats: {
      totalActiveCount: activeStats.totalActiveCount,
      pendingCount: activeStats.pendingCount,
      approvedCount: activeStats.approvedCount,
      rejectedCount: activeStats.rejectedCount,
    },
    itemApprovalHistories: (s.expenseApprovalHistories || []).map(mapExpHistory),
    companyAdvanceUtilized: s.items
      ? sSummary.companyAdvanceUtilized
      : Number(s.companyAdvanceUtilized || 0),
    employeePersonalContribution: s.items
      ? sSummary.employeePersonalContribution
      : Number(s.employeePersonalContribution || 0),
    unusedCompanyAdvance: s.items
      ? sSummary.unusedCompanyAdvance
      : Number(s.unusedCompanyAdvance || 0),
    reimbursementPaidAmount: effectiveReimbPaid,
    employeeReimbursementPayable: effectiveReimbPayable,
    reimbursementStatus: effectiveReimbStatus,
    employeeReimbursements: (s.employeeReimbursements || []).map(serializeEmployeeReimbursement),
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
  const directCreditsMap = allocateIouDirectReimbursementsAcrossSettlements({
    iouAmountIssued: iou.amountIssued,
    settlements: iou.settlements || [],
    reimbursements: iou.reimbursements || [],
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
    settlements: (iou.settlements || []).map((s: any) =>
      serializeIouSettlement(s, directCreditsMap.get(s.id) || [])
    ),
    employeeReimbursementPayments: (iou.employeeReimbursementPayments || []).map((p: any) =>
      mapEmployeeReimbursementPaymentItem(p, {
        iouNumber: iou.iouNumber || null,
        jobCode: iou.job?.jobCode || null,
        jobName: iou.job?.name || null,
        fallbackEmployee: iou.requestedBy,
      })
    ),
    requestedComponents: (() => {
      const issuedMap = resolveIouComponentIssuedMap(iou);
      return (iou.requestedComponents || []).map((rc: any) => ({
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
        issuedAmount:
          Number(rc.issuedAmount ?? 0) > 0
            ? Number(rc.issuedAmount)
            : issuedMap.get(rc.jobCostItemId)?.toNumber() ?? 0,
        createdAt: rc.createdAt ? new Date(rc.createdAt).toISOString() : undefined,
      }));
    })(),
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
