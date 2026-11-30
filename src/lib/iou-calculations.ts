import { Decimal, roundFinancial, toDecimal } from "@/lib/financial";

export const IOU_ELIGIBLE_JOB_STATUSES = [
  "APPROVED",
  "Approved",
  "ACTIVE",
  "Active",
  "INVOICE_GENERATED",
  "INVOICED",
  "Invoiced",
];

export const IOU_SETTLEABLE_STATUSES = [
  "ISSUED",
  "PARTIALLY_SETTLED",
  "AWAITING_REIMBURSEMENT",
] as const;

export const IOU_EXPENSE_CLASSIFICATIONS = [
  "Materials & Components",
  "Hardware & Fasteners",
  "Electrical & Lighting",
  "Transport & Delivery",
  "Fuel & Logistics",
  "Site Labour",
  "Tools & Consumables",
  "Printing & Fabrication",
  "Miscellaneous",
  "Other",
] as const;

export const IOU_PAYMENT_METHODS = [
  "Cash",
  "Bank Transfer",
  "Cheque",
  "Online Transfer",
  "Petty Cash",
  "Other",
] as const;

export function isJobEligibleForIou(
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

export function isIouEligibleForSettlement(
  status?: string | null,
  amountIssued?: unknown,
  deletedAt?: Date | string | null
): boolean {
  if (deletedAt) return false;
  if (!status) return false;
  const upper = status.trim().toUpperCase();
  if (!IOU_SETTLEABLE_STATUSES.includes(upper as any)) return false;
  return roundFinancial(amountIssued, 2).gt(0);
}

export interface IouFinancialSummary {
  amountIssued: number;
  totalSettledAmount: number;
  pendingSettlementAmount: number;
  totalReturnedAmount: number;
  totalReimbursedAmount: number;
  remainingBalance: number;
  excessExpenseTotal: number;
  reimbursementDue: number;
  hasUnresolvedSettlement: boolean;
  derivedStatus:
    | "ISSUED"
    | "PARTIALLY_SETTLED"
    | "AWAITING_REIMBURSEMENT"
    | "SETTLED";
}

/**
 * Authoritative Decimal.js calculation for an issued IOU's balances and status.
 *
 * Rules:
 * 1. Only APPROVED non-deleted settlements with ACTIVE items contribute to `totalSettledAmount`.
 * 2. Draft, Submitted, Rejected, or Cancelled settlements NEVER count as settled expenses.
 * 3. `remainingBalance = max(0, amountIssued - totalSettledAmount - totalReturnedAmount)`.
 * 4. `excessExpenseTotal = max(0, totalSettledAmount + totalReturnedAmount - amountIssued)`.
 * 5. `reimbursementDue = max(0, excessExpenseTotal - totalReimbursedAmount)`.
 * 6. An IOU CANNOT transition to SETTLED while it has an unresolved balance, pending reimbursement,
 *    or any DRAFT/SUBMITTED settlement.
 */
export function computeIouFinancialSummary({
  amountIssued,
  settlements = [],
  returns = [],
  reimbursements = [],
}: {
  amountIssued: unknown;
  settlements?: Array<{
    status?: string | null;
    deletedAt?: Date | string | null;
    totalExpenseAmount?: unknown;
    items?: Array<{ status?: string | null; amount?: unknown }>;
  }>;
  returns?: Array<{ status?: string | null; amount?: unknown }>;
  reimbursements?: Array<{ status?: string | null; amount?: unknown }>;
}): IouFinancialSummary {
  const issuedDec = roundFinancial(amountIssued, 2);

  let settledDec = new Decimal(0);
  let pendingDec = new Decimal(0);
  let hasUnresolvedSettlement = false;

  for (const s of settlements) {
    if (!s || s.deletedAt) continue;
    const status = String(s.status || "").toUpperCase();

    const lineSum = Array.isArray(s.items)
      ? s.items
          .filter((it) => it && String(it.status || "ACTIVE").toUpperCase() === "ACTIVE")
          .reduce((acc, it) => acc.plus(toDecimal(it.amount)), new Decimal(0))
      : toDecimal(s.totalExpenseAmount);
    const roundedLineSum = roundFinancial(lineSum, 2);

    if (status === "APPROVED") {
      settledDec = settledDec.plus(roundedLineSum);
    } else if (status === "SUBMITTED") {
      pendingDec = pendingDec.plus(roundedLineSum);
      hasUnresolvedSettlement = true;
    } else if (status === "DRAFT") {
      hasUnresolvedSettlement = true;
    }
  }

  settledDec = roundFinancial(settledDec, 2);
  pendingDec = roundFinancial(pendingDec, 2);

  let returnedDec = new Decimal(0);
  for (const r of returns) {
    if (!r) continue;
    if (String(r.status || "").toUpperCase() === "RECORDED") {
      returnedDec = returnedDec.plus(toDecimal(r.amount));
    }
  }
  returnedDec = roundFinancial(returnedDec, 2);

  let reimbursedDec = new Decimal(0);
  for (const rmb of reimbursements) {
    if (!rmb) continue;
    if (String(rmb.status || "").toUpperCase() === "PAID") {
      reimbursedDec = reimbursedDec.plus(toDecimal(rmb.amount));
    }
  }
  reimbursedDec = roundFinancial(reimbursedDec, 2);

  const rawNet = roundFinancial(issuedDec.minus(settledDec).minus(returnedDec), 2);
  const remainingDec = rawNet.gt(0) ? rawNet : new Decimal(0);

  const rawExcess = roundFinancial(settledDec.plus(returnedDec).minus(issuedDec), 2);
  const excessDec = rawExcess.gt(0) ? rawExcess : new Decimal(0);
  const reimbursementDueDec = Decimal.max(
    new Decimal(0),
    roundFinancial(excessDec.minus(reimbursedDec), 2)
  );

  let derivedStatus: IouFinancialSummary["derivedStatus"] = "ISSUED";
  if (reimbursementDueDec.gt(0)) {
    derivedStatus = "AWAITING_REIMBURSEMENT";
  } else if (remainingDec.gt(0)) {
    if (settledDec.gt(0) || returnedDec.gt(0)) {
      derivedStatus = "PARTIALLY_SETTLED";
    } else {
      derivedStatus = "ISSUED";
    }
  } else {
    // remainingDec === 0 and reimbursementDueDec === 0
    if (hasUnresolvedSettlement) {
      derivedStatus = "PARTIALLY_SETTLED";
    } else if (issuedDec.gt(0)) {
      derivedStatus = "SETTLED";
    }
  }

  return {
    amountIssued: issuedDec.toNumber(),
    totalSettledAmount: settledDec.toNumber(),
    pendingSettlementAmount: pendingDec.toNumber(),
    totalReturnedAmount: returnedDec.toNumber(),
    totalReimbursedAmount: reimbursedDec.toNumber(),
    remainingBalance: remainingDec.toNumber(),
    excessExpenseTotal: excessDec.toNumber(),
    reimbursementDue: reimbursementDueDec.toNumber(),
    hasUnresolvedSettlement,
    derivedStatus,
  };
}

/**
 * Computes normalized line amount with 2-decimal ROUND_HALF_UP precision.
 * If quantity and unitPrice are both provided (> 0), validates or computes quantity * unitPrice.
 */
export function computeSettlementLineAmount({
  quantity,
  unitPrice,
  amount,
}: {
  quantity?: unknown;
  unitPrice?: unknown;
  amount: unknown;
}): Decimal {
  const amtDec = roundFinancial(amount, 2);
  const hasQty = quantity !== null && quantity !== undefined && quantity !== "";
  const hasPrice = unitPrice !== null && unitPrice !== undefined && unitPrice !== "";

  if (hasQty && hasPrice) {
    const q = toDecimal(quantity);
    const p = toDecimal(unitPrice);
    if (q.gt(0) && p.gte(0)) {
      const computed = roundFinancial(q.mul(p), 2);
      // If explicit amount is omitted or zero while qty*price > 0, use computed;
      // otherwise preserve explicit rounded amount (caller may validate tolerance).
      if (amtDec.lte(0) && computed.gt(0)) {
        return computed;
      }
    }
  }
  return amtDec;
}

export const VALID_IOU_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ["SUBMITTED", "CANCELLED"],
  SUBMITTED: ["APPROVED", "REJECTED", "CANCELLED", "DRAFT"],
  REJECTED: ["DRAFT", "SUBMITTED", "CANCELLED"],
  APPROVED: ["ISSUED", "CANCELLED"],
  ISSUED: ["PARTIALLY_SETTLED", "AWAITING_REIMBURSEMENT", "SETTLED", "CANCELLED"],
  PARTIALLY_SETTLED: ["ISSUED", "AWAITING_REIMBURSEMENT", "SETTLED"],
  AWAITING_REIMBURSEMENT: ["PARTIALLY_SETTLED", "SETTLED"],
  SETTLED: ["PARTIALLY_SETTLED", "AWAITING_REIMBURSEMENT"], // if a settlement is later cancelled/reopened
  CANCELLED: [],
};

export function canTransitionIouStatus(from: string, to: string): boolean {
  const allowed = VALID_IOU_TRANSITIONS[from.toUpperCase()] || [];
  return allowed.includes(to.toUpperCase());
}

export const VALID_SETTLEMENT_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ["SUBMITTED", "CANCELLED"],
  SUBMITTED: ["APPROVED", "REJECTED", "DRAFT", "CANCELLED"],
  REJECTED: ["DRAFT", "SUBMITTED", "CANCELLED"],
  APPROVED: ["SUBMITTED", "CANCELLED"], // SUBMITTED when edited after approval (re-approval), CANCELLED with reversal reason
  CANCELLED: [],
};

export function canTransitionSettlementStatus(from: string, to: string): boolean {
  const allowed = VALID_SETTLEMENT_TRANSITIONS[from.toUpperCase()] || [];
  return allowed.includes(to.toUpperCase());
}

export interface JobCostItemValidationRecord {
  id: string;
  jobId?: string;
  categoryId?: string | null;
  itemNumber?: number | null;
  description: string;
  rcNrc?: string | null;
  quantity: unknown;
  rate: unknown;
  totalCost: unknown;
  category?: { id?: string; name?: string | null } | null;
}

/**
 * Validates selected Job component IDs against the target Job's actual JobCostItem records:
 * 1. Rejects duplicate component IDs.
 * 2. When the Job has cost items, requires at least one component to be selected.
 * 3. Verifies every selected ID belongs to the target Job (rejects unrelated or cross-job IDs).
 */
export function validateSelectedJobComponentIds<T extends JobCostItemValidationRecord>({
  selectedCostItemIds,
  jobCostItems,
}: {
  selectedCostItemIds?: string[] | null;
  jobCostItems: T[];
}):
  | { valid: true; items: T[]; totalEstimatedCost: number }
  | { valid: false; error: string } {
  const rawIds = Array.isArray(selectedCostItemIds)
    ? selectedCostItemIds.map((s) => String(s).trim()).filter(Boolean)
    : [];

  const seen = new Set<string>();
  for (const cid of rawIds) {
    if (seen.has(cid)) {
      return {
        valid: false,
        error: "Duplicate Job component IDs are not permitted in a single IOU request.",
      };
    }
    seen.add(cid);
  }

  if (jobCostItems.length > 0 && rawIds.length === 0) {
    return {
      valid: false,
      error: "Please select at least one component from the selected Approved Job.",
    };
  }

  const byId = new Map<string, T>();
  for (const item of jobCostItems) {
    byId.set(item.id, item);
  }

  const resolved: T[] = [];
  let totalEstDec = new Decimal(0);

  for (const cid of rawIds) {
    const matched = byId.get(cid);
    if (!matched) {
      return {
        valid: false,
        error:
          "One or more selected Job components are invalid or do not belong to the selected Job.",
      };
    }
    resolved.push(matched);
    totalEstDec = totalEstDec.plus(toDecimal(matched.totalCost));
  }

  return {
    valid: true,
    items: resolved,
    totalEstimatedCost: roundFinancial(totalEstDec, 2).toNumber(),
  };
}
