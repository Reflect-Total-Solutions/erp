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

export type IouExpensePaymentSource =
  | "COMPANY_ADVANCE"
  | "EMPLOYEE_PERSONAL"
  | "SPLIT";

export type EmployeeReimbursementStatus =
  | "NONE"
  | "PENDING"
  | "PARTIALLY_PAID"
  | "PAID";

export interface NormalizedPaymentSourceAllocation {
  valid: boolean;
  paymentSource: IouExpensePaymentSource;
  companyAdvanceAmount: Decimal;
  personalMoneyAmount: Decimal;
  error?: string;
}

/**
 * Validates and normalizes an expense line's payment source allocation between
 * Company Advance and Employee Personal Money using 2-decimal ROUND_HALF_UP precision.
 */
export function normalizeExpensePaymentSourceAllocation({
  amount,
  paymentSource,
  companyAdvanceAmount,
  personalMoneyAmount,
}: {
  amount: unknown;
  paymentSource?: string | null;
  companyAdvanceAmount?: unknown;
  personalMoneyAmount?: unknown;
}): NormalizedPaymentSourceAllocation {
  const totalDec = roundFinancial(amount, 2);
  if (totalDec.lte(0)) {
    return {
      valid: false,
      paymentSource: "COMPANY_ADVANCE",
      companyAdvanceAmount: new Decimal(0),
      personalMoneyAmount: new Decimal(0),
      error: "Expense line amount must be greater than 0.00.",
    };
  }

  const rawSource = String(paymentSource || "COMPANY_ADVANCE")
    .trim()
    .toUpperCase();

  if (rawSource === "COMPANY_ADVANCE") {
    return {
      valid: true,
      paymentSource: "COMPANY_ADVANCE",
      companyAdvanceAmount: totalDec,
      personalMoneyAmount: new Decimal(0),
    };
  }

  if (rawSource === "EMPLOYEE_PERSONAL") {
    return {
      valid: true,
      paymentSource: "EMPLOYEE_PERSONAL",
      companyAdvanceAmount: new Decimal(0),
      personalMoneyAmount: totalDec,
    };
  }

  if (rawSource === "SPLIT") {
    const advDec = roundFinancial(companyAdvanceAmount ?? 0, 2);
    const persDec = roundFinancial(personalMoneyAmount ?? 0, 2);

    if (advDec.lt(0) || persDec.lt(0)) {
      return {
        valid: false,
        paymentSource: "SPLIT",
        companyAdvanceAmount: new Decimal(0),
        personalMoneyAmount: new Decimal(0),
        error: "Split payment source amounts cannot be negative.",
      };
    }

    const sumDec = roundFinancial(advDec.plus(persDec), 2);
    if (!sumDec.eq(totalDec)) {
      return {
        valid: false,
        paymentSource: "SPLIT",
        companyAdvanceAmount: advDec,
        personalMoneyAmount: persDec,
        error: `Split allocations (Company Advance LKR ${advDec.toFixed(
          2
        )} + Personal Money LKR ${persDec.toFixed(
          2
        )} = LKR ${sumDec.toFixed(2)}) must equal the actual expense amount (LKR ${totalDec.toFixed(
          2
        )}).`,
      };
    }

    return {
      valid: true,
      paymentSource: "SPLIT",
      companyAdvanceAmount: advDec,
      personalMoneyAmount: persDec,
    };
  }

  return {
    valid: false,
    paymentSource: "COMPANY_ADVANCE",
    companyAdvanceAmount: new Decimal(0),
    personalMoneyAmount: new Decimal(0),
    error: `Unsupported payment source "${paymentSource}".`,
  };
}

export interface SettlementItemApprovalSummary {
  totalSubmittedAmount: number;
  approvedExpenseAmount: number;
  rejectedExpenseAmount: number;
  pendingExpenseAmount: number;
  totalActiveCount: number;
  pendingCount: number;
  approvedCount: number;
  rejectedCount: number;
  derivedSettlementOutcome: "PENDING" | "APPROVED" | "PARTIALLY_APPROVED" | "REJECTED";
}

export function computeSettlementItemApprovalSummary(
  items: Array<{
    status?: string | null;
    approvalStatus?: string | null;
    amount?: unknown;
  }> = [],
  defaultItemApprovalStatus: "PENDING" | "APPROVED" = "PENDING"
): SettlementItemApprovalSummary {
  let submittedDec = new Decimal(0);
  let approvedDec = new Decimal(0);
  let rejectedDec = new Decimal(0);
  let pendingDec = new Decimal(0);
  let totalActiveCount = 0;
  let pendingCount = 0;
  let approvedCount = 0;
  let rejectedCount = 0;

  for (const it of items) {
    if (!it || String(it.status || "ACTIVE").toUpperCase() !== "ACTIVE") continue;
    totalActiveCount++;
    const amt = roundFinancial(it.amount, 2);
    submittedDec = submittedDec.plus(amt);

    const appSt = String(it.approvalStatus || defaultItemApprovalStatus).toUpperCase();
    if (appSt === "APPROVED") {
      approvedCount++;
      approvedDec = approvedDec.plus(amt);
    } else if (appSt === "REJECTED") {
      rejectedCount++;
      rejectedDec = rejectedDec.plus(amt);
    } else {
      pendingCount++;
      pendingDec = pendingDec.plus(amt);
    }
  }

  let derivedSettlementOutcome: SettlementItemApprovalSummary["derivedSettlementOutcome"] =
    "PENDING";
  if (totalActiveCount > 0 && pendingCount === 0) {
    if (approvedCount === totalActiveCount) {
      derivedSettlementOutcome = "APPROVED";
    } else if (rejectedCount === totalActiveCount) {
      derivedSettlementOutcome = "REJECTED";
    } else {
      derivedSettlementOutcome = "PARTIALLY_APPROVED";
    }
  }

  return {
    totalSubmittedAmount: roundFinancial(submittedDec, 2).toNumber(),
    approvedExpenseAmount: roundFinancial(approvedDec, 2).toNumber(),
    rejectedExpenseAmount: roundFinancial(rejectedDec, 2).toNumber(),
    pendingExpenseAmount: roundFinancial(pendingDec, 2).toNumber(),
    totalActiveCount,
    pendingCount,
    approvedCount,
    rejectedCount,
    derivedSettlementOutcome,
  };
}

export interface SettlementReimbursementSummary {
  totalExpenseAmount: number;
  approvedExpenseAmount: number;
  rejectedExpenseAmount: number;
  pendingExpenseAmount: number;
  companyAdvanceUtilized: number;
  employeePersonalContribution: number;
  unusedCompanyAdvance: number;
  reimbursementPaidAmount: number;
  employeeReimbursementPayable: number;
  reimbursementStatus: EmployeeReimbursementStatus;
}

/**
 * Authoritative settlement-level calculation for Company Advance Utilized,
 * Employee Personal Contribution, Unused Company Advance (never auto-converted
 * to personal contribution if negative), and Employee Reimbursement Payable.
 * Respects individual expense-level approvals: finalized APPROVED / PARTIALLY_APPROVED
 * settlements count strictly APPROVED active lines (never REJECTED or PENDING lines).
 */
export function computeSettlementReimbursementSummary({
  iouAmountIssued,
  settlementStatus,
  items = [],
  employeeReimbursementPayments = [],
  directReimbursementCredits = [],
}: {
  iouAmountIssued: unknown;
  settlementStatus?: string | null;
  items?: Array<{
    status?: string | null;
    approvalStatus?: string | null;
    amount?: unknown;
    paymentSource?: string | null;
    companyAdvanceAmount?: unknown;
    personalMoneyAmount?: unknown;
  }>;
  employeeReimbursementPayments?: Array<{
    status?: string | null;
    amount?: unknown;
  }>;
  directReimbursementCredits?: Array<{
    status?: string | null;
    amount?: unknown;
  }>;
}): SettlementReimbursementSummary {
  const issuedDec = roundFinancial(iouAmountIssued, 2);
  const stUpper = settlementStatus ? String(settlementStatus).toUpperCase() : "";
  const isFinalizedPositive = stUpper === "APPROVED" || stUpper === "PARTIALLY_APPROVED";
  const defaultMissingStatus: "PENDING" | "APPROVED" =
    !stUpper || isFinalizedPositive ? "APPROVED" : "PENDING";
  const appSummary = computeSettlementItemApprovalSummary(items, defaultMissingStatus);

  let totalDec = new Decimal(0);
  let advDec = new Decimal(0);
  let persDec = new Decimal(0);

  for (const it of items) {
    if (!it || String(it.status || "ACTIVE").toUpperCase() !== "ACTIVE") continue;
    const amt = roundFinancial(it.amount, 2);
    totalDec = totalDec.plus(amt);

    const explicitItemApproval =
      it.approvalStatus !== undefined && it.approvalStatus !== null
        ? String(it.approvalStatus).toUpperCase()
        : null;

    if (isFinalizedPositive) {
      if (explicitItemApproval && explicitItemApproval !== "APPROVED") {
        continue;
      }
    } else if (explicitItemApproval === "REJECTED") {
      continue;
    }

    const hasExplicitSplit =
      it.companyAdvanceAmount !== undefined &&
      it.personalMoneyAmount !== undefined &&
      (Number(it.companyAdvanceAmount) > 0 || Number(it.personalMoneyAmount) > 0);

    if (hasExplicitSplit) {
      advDec = advDec.plus(roundFinancial(it.companyAdvanceAmount, 2));
      persDec = persDec.plus(roundFinancial(it.personalMoneyAmount, 2));
    } else if (String(it.paymentSource || "").toUpperCase() === "EMPLOYEE_PERSONAL") {
      persDec = persDec.plus(amt);
    } else {
      advDec = advDec.plus(amt);
    }
  }

  totalDec = roundFinancial(totalDec, 2);
  advDec = roundFinancial(advDec, 2);
  persDec = roundFinancial(persDec, 2);

  // Positive remaining unused advance; never convert a negative difference into personal contribution automatically.
  const unusedDec = Decimal.max(0, roundFinancial(issuedDec.minus(advDec), 2));

  let paidDec = new Decimal(0);
  for (const pay of employeeReimbursementPayments) {
    if (!pay || String(pay.status || "").toUpperCase() !== "ACTIVE") continue;
    paidDec = paidDec.plus(roundFinancial(pay.amount, 2));
  }
  for (const cred of directReimbursementCredits) {
    if (!cred) continue;
    const st = String(cred.status || "PAID").toUpperCase();
    if (st !== "PAID" && st !== "ACTIVE") continue;
    paidDec = paidDec.plus(roundFinancial(cred.amount, 2));
  }
  paidDec = roundFinancial(paidDec, 2);

  const payableDec = Decimal.max(0, roundFinancial(persDec.minus(paidDec), 2));

  let reimbursementStatus: EmployeeReimbursementStatus = "NONE";
  if (persDec.gt(0)) {
    if (payableDec.lte(0)) {
      reimbursementStatus = "PAID";
    } else if (paidDec.gt(0)) {
      reimbursementStatus = "PARTIALLY_PAID";
    } else {
      reimbursementStatus = "PENDING";
    }
  }

  return {
    totalExpenseAmount: totalDec.toNumber(),
    approvedExpenseAmount: appSummary.approvedExpenseAmount,
    rejectedExpenseAmount: appSummary.rejectedExpenseAmount,
    pendingExpenseAmount: appSummary.pendingExpenseAmount,
    companyAdvanceUtilized: advDec.toNumber(),
    employeePersonalContribution: persDec.toNumber(),
    unusedCompanyAdvance: unusedDec.toNumber(),
    reimbursementPaidAmount: paidDec.toNumber(),
    employeeReimbursementPayable: payableDec.toNumber(),
    reimbursementStatus,
  };
}

/**
 * Distributes PAID IOU-level direct `IouReimbursement` records across an IOU's approved
 * settlements so that Channel A (`Pay Reimbursement` -> `IouReimbursement`) and Channel B
 * (`EmployeeReimbursement` / `EmployeeReimbursementPayment`) stay 100% synchronized.
 */
export function allocateIouDirectReimbursementsAcrossSettlements({
  iouAmountIssued,
  settlements = [],
  reimbursements = [],
}: {
  iouAmountIssued: unknown;
  settlements?: Array<{
    id: string;
    createdAt?: Date | string | null;
    status?: string | null;
    deletedAt?: Date | string | null;
    items?: Array<{
      status?: string | null;
      approvalStatus?: string | null;
      amount?: unknown;
      paymentSource?: string | null;
      companyAdvanceAmount?: unknown;
      personalMoneyAmount?: unknown;
    }>;
    employeeReimbursementPayments?: Array<{
      status?: string | null;
      amount?: unknown;
    }>;
  }>;
  reimbursements?: Array<{
    id?: string;
    settlementId?: string | null;
    status?: string | null;
    amount?: unknown;
  }>;
}): Map<string, Array<{ status: "PAID"; amount: number }>> {
  const creditsBySettlementId = new Map<string, Array<{ status: "PAID"; amount: number }>>();
  const directBySettlementId = new Map<string, Array<{ status: "PAID"; amount: number }>>();
  let unlinkedPoolDec = new Decimal(0);

  for (const rmb of reimbursements) {
    if (!rmb || String(rmb.status || "").toUpperCase() !== "PAID") continue;
    const amtDec = roundFinancial(rmb.amount, 2);
    if (amtDec.lte(0)) continue;
    if (rmb.settlementId) {
      const list = directBySettlementId.get(rmb.settlementId) || [];
      list.push({ status: "PAID", amount: amtDec.toNumber() });
      directBySettlementId.set(rmb.settlementId, list);
      creditsBySettlementId.set(rmb.settlementId, [...list]);
    } else {
      unlinkedPoolDec = roundFinancial(unlinkedPoolDec.plus(amtDec), 2);
    }
  }

  if (unlinkedPoolDec.lte(0)) {
    return creditsBySettlementId;
  }

  const orderedApproved = settlements
    .map((s, idx) => ({ s, idx }))
    .filter(({ s }) => {
      if (!s || s.deletedAt) return false;
      const st = String(s.status || "").toUpperCase();
      return st === "APPROVED" || st === "PARTIALLY_APPROVED";
    })
    .sort((a, b) => {
      const ta = a.s.createdAt ? new Date(a.s.createdAt).getTime() : 0;
      const tb = b.s.createdAt ? new Date(b.s.createdAt).getTime() : 0;
      return ta !== tb ? ta - tb : a.idx - b.idx;
    });

  for (const { s } of orderedApproved) {
    if (unlinkedPoolDec.lte(0)) break;
    const existingDirect = directBySettlementId.get(s.id) || [];
    const baseSummary = computeSettlementReimbursementSummary({
      iouAmountIssued,
      settlementStatus: s.status,
      items: s.items || [],
      employeeReimbursementPayments: s.employeeReimbursementPayments || [],
      directReimbursementCredits: existingDirect,
    });
    const remainingPayable = roundFinancial(baseSummary.employeeReimbursementPayable, 2);
    if (remainingPayable.lte(0)) continue;

    const absorbed = Decimal.min(remainingPayable, unlinkedPoolDec);
    if (absorbed.gt(0)) {
      unlinkedPoolDec = roundFinancial(unlinkedPoolDec.minus(absorbed), 2);
      const nextList = [
        ...(creditsBySettlementId.get(s.id) || []),
        { status: "PAID" as const, amount: absorbed.toNumber() },
      ];
      creditsBySettlementId.set(s.id, nextList);
    }
  }

  return creditsBySettlementId;
}

export interface IouFinancialSummary {
  amountIssued: number;
  totalSettledAmount: number;
  companyAdvanceUtilized: number;
  employeePersonalContribution: number;
  unusedCompanyAdvance: number;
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
 * 3. Supports explicit payment-source allocations (`companyAdvanceAmount` vs `personalMoneyAmount`),
 *    while staying backwards-compatible with legacy unallocated settlement lines.
 * 4. `remainingBalance = max(0, amountIssued - companyAdvanceUsedAgainstAdvance - totalReturnedAmount)`.
 * 5. `reimbursementDue = max(0, totalEmployeePersonalContributionOrLegacyExcess - totalReimbursedAmount)`.
 * 6. An IOU CANNOT transition to SETTLED while it has an unresolved balance, pending reimbursement,
 *    or any DRAFT/SUBMITTED settlement.
 */
export function computeIouFinancialSummary({
  amountIssued,
  settlements = [],
  returns = [],
  reimbursements = [],
  employeeReimbursementPayments = [],
}: {
  amountIssued: unknown;
  settlements?: Array<{
    status?: string | null;
    deletedAt?: Date | string | null;
    totalExpenseAmount?: unknown;
    approvedExpenseAmount?: unknown;
    items?: Array<{
      status?: string | null;
      approvalStatus?: string | null;
      amount?: unknown;
      paymentSource?: string | null;
      companyAdvanceAmount?: unknown;
      personalMoneyAmount?: unknown;
    }>;
  }>;
  returns?: Array<{ status?: string | null; amount?: unknown }>;
  reimbursements?: Array<{ status?: string | null; amount?: unknown }>;
  employeeReimbursementPayments?: Array<{ status?: string | null; amount?: unknown }>;
}): IouFinancialSummary {
  const issuedDec = roundFinancial(amountIssued, 2);

  let settledDec = new Decimal(0);
  let explicitAdvDec = new Decimal(0);
  let explicitPersDec = new Decimal(0);
  let legacyUnsplitDec = new Decimal(0);
  let pendingDec = new Decimal(0);
  let hasUnresolvedSettlement = false;

  for (const s of settlements) {
    if (!s || s.deletedAt) continue;
    const status = String(s.status || "").toUpperCase();
    const isFinalizedPositive = status === "APPROVED" || status === "PARTIALLY_APPROVED";

    let lineSum = new Decimal(0);
    let lineExplicitAdv = new Decimal(0);
    let lineExplicitPers = new Decimal(0);
    let lineLegacyUnsplit = new Decimal(0);

    if (Array.isArray(s.items)) {
      for (const it of s.items) {
        if (!it || String(it.status || "ACTIVE").toUpperCase() !== "ACTIVE") continue;
        const itemAppSt =
          it.approvalStatus !== undefined && it.approvalStatus !== null
            ? String(it.approvalStatus).toUpperCase()
            : null;
        if (isFinalizedPositive) {
          if (itemAppSt && itemAppSt !== "APPROVED") continue;
        } else if (status === "SUBMITTED") {
          if (itemAppSt === "REJECTED") continue;
        }

        const amt = toDecimal(it.amount);
        lineSum = lineSum.plus(amt);

        const hasExplicitAllocation =
          it.paymentSource !== undefined ||
          (it.companyAdvanceAmount !== undefined && Number(it.companyAdvanceAmount) > 0) ||
          (it.personalMoneyAmount !== undefined && Number(it.personalMoneyAmount) > 0);

        if (hasExplicitAllocation) {
          const hasNumbers =
            it.companyAdvanceAmount !== undefined &&
            it.personalMoneyAmount !== undefined &&
            (Number(it.companyAdvanceAmount) > 0 || Number(it.personalMoneyAmount) > 0);
          if (hasNumbers) {
            lineExplicitAdv = lineExplicitAdv.plus(toDecimal(it.companyAdvanceAmount));
            lineExplicitPers = lineExplicitPers.plus(toDecimal(it.personalMoneyAmount));
          } else if (String(it.paymentSource || "").toUpperCase() === "EMPLOYEE_PERSONAL") {
            lineExplicitPers = lineExplicitPers.plus(amt);
          } else {
            lineExplicitAdv = lineExplicitAdv.plus(amt);
          }
        } else {
          lineLegacyUnsplit = lineLegacyUnsplit.plus(amt);
        }
      }
    } else {
      const fallbackAmt = toDecimal(
        status === "PARTIALLY_APPROVED"
          ? s.approvedExpenseAmount ?? s.totalExpenseAmount
          : s.totalExpenseAmount
      );
      lineSum = fallbackAmt;
      lineLegacyUnsplit = fallbackAmt;
    }

    const roundedLineSum = roundFinancial(lineSum, 2);

    if (isFinalizedPositive) {
      settledDec = settledDec.plus(roundedLineSum);
      explicitAdvDec = explicitAdvDec.plus(roundFinancial(lineExplicitAdv, 2));
      explicitPersDec = explicitPersDec.plus(roundFinancial(lineExplicitPers, 2));
      legacyUnsplitDec = legacyUnsplitDec.plus(roundFinancial(lineLegacyUnsplit, 2));
    } else if (status === "SUBMITTED") {
      pendingDec = pendingDec.plus(roundedLineSum);
      hasUnresolvedSettlement = true;
    } else if (status === "DRAFT") {
      hasUnresolvedSettlement = true;
    }
  }

  settledDec = roundFinancial(settledDec, 2);
  explicitAdvDec = roundFinancial(explicitAdvDec, 2);
  explicitPersDec = roundFinancial(explicitPersDec, 2);
  legacyUnsplitDec = roundFinancial(legacyUnsplitDec, 2);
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
  for (const empPay of employeeReimbursementPayments) {
    if (!empPay) continue;
    if (String(empPay.status || "").toUpperCase() === "ACTIVE") {
      reimbursedDec = reimbursedDec.plus(toDecimal(empPay.amount));
    }
  }
  reimbursedDec = roundFinancial(reimbursedDec, 2);

  // Advance utilized vs excess:
  // If settlements used explicit payment sources AND stayed within advance, excess is explicitPersDec + any excess from legacy lines.
  const totalAdvanceConsumedDec = roundFinancial(explicitAdvDec.plus(legacyUnsplitDec), 2);
  const remainingAfterAdvDec = roundFinancial(
    issuedDec.minus(totalAdvanceConsumedDec).minus(returnedDec),
    2
  );
  const remainingDec = remainingAfterAdvDec.gt(0) ? remainingAfterAdvDec : new Decimal(0);
  const unusedCompanyAdvanceDec = Decimal.max(
    0,
    roundFinancial(issuedDec.minus(totalAdvanceConsumedDec), 2)
  );

  // Legacy excess applies only if legacy (unallocated) expenses + returns exceed issued advance (after accounting for explicitAdvDec)
  const remainingAdvanceForLegacy = Decimal.max(0, roundFinancial(issuedDec.minus(explicitAdvDec), 2));
  const legacyExcessDec = Decimal.max(
    0,
    roundFinancial(legacyUnsplitDec.plus(returnedDec).minus(remainingAdvanceForLegacy), 2)
  );
  const personalTotalDec = roundFinancial(explicitPersDec.plus(legacyExcessDec), 2);
  const reimbursementDueDec = Decimal.max(
    new Decimal(0),
    roundFinancial(personalTotalDec.minus(reimbursedDec), 2)
  );

  let derivedStatus: IouFinancialSummary["derivedStatus"] = "ISSUED";
  if (reimbursementDueDec.gt(0)) {
    derivedStatus = "AWAITING_REIMBURSEMENT";
  } else if (remainingDec.gt(0)) {
    if (settledDec.gt(0) || returnedDec.gt(0) || explicitPersDec.gt(0)) {
      derivedStatus = "PARTIALLY_SETTLED";
    } else {
      derivedStatus = "ISSUED";
    }
  } else {
    if (hasUnresolvedSettlement) {
      derivedStatus = "PARTIALLY_SETTLED";
    } else if (issuedDec.gt(0)) {
      derivedStatus = "SETTLED";
    }
  }

  return {
    amountIssued: issuedDec.toNumber(),
    totalSettledAmount: settledDec.toNumber(),
    companyAdvanceUtilized: totalAdvanceConsumedDec.toNumber(),
    employeePersonalContribution: personalTotalDec.toNumber(),
    unusedCompanyAdvance: unusedCompanyAdvanceDec.toNumber(),
    pendingSettlementAmount: pendingDec.toNumber(),
    totalReturnedAmount: returnedDec.toNumber(),
    totalReimbursedAmount: reimbursedDec.toNumber(),
    remainingBalance: remainingDec.toNumber(),
    excessExpenseTotal: personalTotalDec.toNumber(),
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
  SUBMITTED: ["APPROVED", "PARTIALLY_APPROVED", "REJECTED", "DRAFT", "CANCELLED"],
  REJECTED: ["DRAFT", "SUBMITTED", "CANCELLED"],
  APPROVED: ["SUBMITTED", "CANCELLED"], // SUBMITTED when edited after approval (re-approval), CANCELLED with reversal reason
  PARTIALLY_APPROVED: ["SUBMITTED", "CANCELLED"], // SUBMITTED when edited after approval (re-approval), CANCELLED with reversal reason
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

export interface ComponentAutoReimbursementResult {
  approvedIouAmount: number;
  fundIssuedAmount: number;
  actualExpenseAmount: number;
  reimbursementAmount: number;
  companyAdvanceAmount: number;
  personalMoneyAmount: number;
  unusedCompanyAdvance: number;
  paymentSource: "COMPANY_ADVANCE" | "EMPLOYEE_PERSONAL" | "SPLIT";
}

/**
 * Computes automatic employee reimbursement for a settlement expense line strictly
 * using Actual Fund Issued as the calculation reference:
 *
 *   Employee Personal Contribution = max(0, Actual Expense Amount - Actual Fund Issued)
 *   Employee Reimbursement Payable = max(0, Actual Expense Amount - Actual Fund Issued)
 *
 * Never uses Original Component Amount or Requested IOU Amount (and never falls back
 * to Approved Amount when Actual Fund Issued is available).
 */
export function computeComponentAutoReimbursement({
  fundIssuedAmount,
  approvedIouAmount,
  actualExpenseAmount,
  hasComponentAllocation = true,
  advanceOverrideActive = false,
  explicitPaymentSource,
  explicitCompanyAdvance,
  explicitPersonalMoney,
}: {
  fundIssuedAmount?: unknown;
  approvedIouAmount?: unknown;
  actualExpenseAmount: unknown;
  hasComponentAllocation?: boolean;
  advanceOverrideActive?: boolean;
  explicitPaymentSource?: string | null;
  explicitCompanyAdvance?: unknown;
  explicitPersonalMoney?: unknown;
}): ComponentAutoReimbursementResult {
  const approvedDec = Decimal.max(0, roundFinancial(approvedIouAmount ?? 0, 2));
  const hasFundIssued = fundIssuedAmount !== undefined && fundIssuedAmount !== null;
  const baselineDec = hasFundIssued
    ? Decimal.max(0, roundFinancial(fundIssuedAmount, 2))
    : approvedDec;
  const actualDec = Decimal.max(0, roundFinancial(actualExpenseAmount ?? 0, 2));

  // Explicit advance override / adhoc split mode (only when no component allocation restricts it)
  const src = String(explicitPaymentSource || "COMPANY_ADVANCE").trim().toUpperCase();
  const hasExplicitPersonalSplit =
    (src === "SPLIT" || src === "EMPLOYEE_PERSONAL") &&
    explicitPersonalMoney !== undefined &&
    explicitPersonalMoney !== null;

  if ((!hasComponentAllocation || advanceOverrideActive) && hasExplicitPersonalSplit) {
    const split = normalizeExpensePaymentSourceAllocation({
      amount: actualDec.toNumber(),
      paymentSource: src,
      companyAdvanceAmount: explicitCompanyAdvance,
      personalMoneyAmount: explicitPersonalMoney,
    });
    if (split.valid) {
      return {
        approvedIouAmount: approvedDec.toNumber(),
        fundIssuedAmount: baselineDec.toNumber(),
        actualExpenseAmount: actualDec.toNumber(),
        reimbursementAmount: split.personalMoneyAmount.toNumber(),
        companyAdvanceAmount: split.companyAdvanceAmount.toNumber(),
        personalMoneyAmount: split.personalMoneyAmount.toNumber(),
        unusedCompanyAdvance: Decimal.max(
          0,
          roundFinancial(baselineDec.minus(split.companyAdvanceAmount), 2)
        ).toNumber(),
        paymentSource: split.paymentSource,
      };
    }
  }

  // Standard formula: Reimbursement = MAX(0, Actual Settlement Expense - Actual Fund Issued)
  if (hasComponentAllocation || hasFundIssued) {
    const excessDec = Decimal.max(0, roundFinancial(actualDec.minus(baselineDec), 2));
    const advanceUsedDec = Decimal.min(actualDec, roundFinancial(actualDec.minus(excessDec), 2));
    const unusedDec = Decimal.max(0, roundFinancial(baselineDec.minus(advanceUsedDec), 2));
    const derivedSource: "COMPANY_ADVANCE" | "EMPLOYEE_PERSONAL" | "SPLIT" = excessDec.lte(0)
      ? "COMPANY_ADVANCE"
      : advanceUsedDec.gt(0)
      ? "SPLIT"
      : "EMPLOYEE_PERSONAL";

    return {
      approvedIouAmount: approvedDec.toNumber(),
      fundIssuedAmount: baselineDec.toNumber(),
      actualExpenseAmount: actualDec.toNumber(),
      reimbursementAmount: excessDec.toNumber(),
      companyAdvanceAmount: advanceUsedDec.toNumber(),
      personalMoneyAmount: excessDec.toNumber(),
      unusedCompanyAdvance: unusedDec.toNumber(),
      paymentSource: derivedSource,
    };
  }

  // Fallback for unallocated lines without fund reference
  const fallback = normalizeExpensePaymentSourceAllocation({
    amount: actualDec.toNumber(),
    paymentSource: src,
    companyAdvanceAmount: explicitCompanyAdvance,
    personalMoneyAmount: explicitPersonalMoney,
  });
  if (fallback.valid) {
    return {
      approvedIouAmount: approvedDec.toNumber(),
      fundIssuedAmount: baselineDec.toNumber(),
      actualExpenseAmount: actualDec.toNumber(),
      reimbursementAmount: fallback.personalMoneyAmount.toNumber(),
      companyAdvanceAmount: fallback.companyAdvanceAmount.toNumber(),
      personalMoneyAmount: fallback.personalMoneyAmount.toNumber(),
      unusedCompanyAdvance: 0,
      paymentSource: fallback.paymentSource,
    };
  }

  return {
    approvedIouAmount: approvedDec.toNumber(),
    fundIssuedAmount: baselineDec.toNumber(),
    actualExpenseAmount: actualDec.toNumber(),
    reimbursementAmount: 0,
    companyAdvanceAmount: actualDec.toNumber(),
    personalMoneyAmount: 0,
    unusedCompanyAdvance: 0,
    paymentSource: "COMPANY_ADVANCE",
  };
}
