/**
 * Read-only PostgreSQL schema capability detector and legacy-safe Prisma query builders.
 *
 * Allows the application to run safely against both migrated local databases AND
 * live databases that have not yet run recent additive migrations (never alters DB schema).
 */
import { hasModelField } from "@/lib/prisma";

export interface DbSchemaCapabilities {
  hasIouExt: boolean;
  hasSettlementExt: boolean;
  hasItemPaymentSource: boolean;
  hasPoComponentLocks: boolean;
  hasEmployeeReimbursementPayments: boolean;
  hasEmployeeReimbursements: boolean;
  hasCompIssuedAmount: boolean;
  hasReimbFundIssued: boolean;
  hasItemLevelApprovals: boolean;
  hasUserEmployeeCode: boolean;
}

const FULL_CAPABILITIES: DbSchemaCapabilities = {
  hasIouExt: true,
  hasSettlementExt: true,
  hasItemPaymentSource: true,
  hasPoComponentLocks: true,
  hasEmployeeReimbursementPayments: true,
  hasEmployeeReimbursements: true,
  hasCompIssuedAmount: true,
  hasReimbFundIssued: true,
  hasItemLevelApprovals: true,
  hasUserEmployeeCode: true,
};

const g = globalThis as unknown as {
  __dbSchemaCaps?: { value: DbSchemaCapabilities; expiresAt: number };
};

export function resetDbSchemaCapabilitiesCache(): void {
  delete g.__dbSchemaCaps;
}

export function clientSupportsItemLevelApprovals(client: any): boolean {
  if (!client || typeof client !== "object") return true;
  if ("iouSettlementExpenseApprovalHistory" in client && !client.iouSettlementExpenseApprovalHistory) {
    return false;
  }
  return (
    hasModelField(client, "IouSettlementExpenseItem", "approvalStatus") &&
    hasModelField(client, "IouSettlement", "approvedExpenseAmount")
  );
}

export async function getDbSchemaCapabilities(client: any): Promise<DbSchemaCapabilities> {
  const clientItemReady = clientSupportsItemLevelApprovals(client);
  const now = Date.now();
  if (g.__dbSchemaCaps && g.__dbSchemaCaps.expiresAt > now) {
    const cached = g.__dbSchemaCaps.value;
    return {
      ...cached,
      hasItemLevelApprovals: cached.hasItemLevelApprovals && clientItemReady,
    };
  }

  if (!client || typeof client.$queryRawUnsafe !== "function") {
    return {
      ...FULL_CAPABILITIES,
      hasItemLevelApprovals: clientItemReady,
    };
  }

  try {
    const rows: Array<{
      has_iou_ext?: boolean;
      has_settlement_ext?: boolean;
      has_item_payment_source?: boolean;
      has_po_component_locks?: boolean;
      has_emp_reimb_payments?: boolean;
    }> = await client.$queryRawUnsafe(`
      SELECT
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'ious' AND column_name = 'advance_override_reason'
        ) AS has_iou_ext,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'iou_settlements' AND column_name = 'employee_reimbursement_payable'
        ) AS has_settlement_ext,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'iou_settlement_expense_items' AND column_name = 'payment_source'
        ) AS has_item_payment_source,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'po_component_locks'
        ) AS has_po_component_locks,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'employee_reimbursement_payments'
        ) AS has_emp_reimb_payments,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'employee_reimbursements'
        ) AS has_emp_reimbursements,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'iou_requested_components' AND column_name = 'issued_amount'
        ) AS has_comp_issued_amount,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'employee_reimbursements' AND column_name = 'actual_fund_issued'
        ) AS has_reimb_fund_issued,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'iou_settlement_expense_items' AND column_name = 'approval_status'
        ) AS has_item_level_approvals,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'employee_code'
        ) AS has_user_employee_code
    `);

    const row = rows?.[0] as any;
    const caps: DbSchemaCapabilities = {
      hasIouExt: Boolean(row?.has_iou_ext),
      hasSettlementExt: Boolean(row?.has_settlement_ext),
      hasItemPaymentSource: Boolean(row?.has_item_payment_source),
      hasPoComponentLocks: Boolean(row?.has_po_component_locks),
      hasEmployeeReimbursementPayments: Boolean(row?.has_emp_reimb_payments),
      hasEmployeeReimbursements: Boolean(row?.has_emp_reimbursements),
      hasCompIssuedAmount: Boolean(row?.has_comp_issued_amount),
      hasReimbFundIssued: Boolean(row?.has_reimb_fund_issued),
      hasItemLevelApprovals: Boolean(row?.has_item_level_approvals),
      hasUserEmployeeCode: Boolean(row?.has_user_employee_code),
    };

    const allReady =
      caps.hasIouExt &&
      caps.hasSettlementExt &&
      caps.hasItemPaymentSource &&
      caps.hasPoComponentLocks &&
      caps.hasEmployeeReimbursementPayments &&
      caps.hasEmployeeReimbursements &&
      caps.hasCompIssuedAmount &&
      caps.hasReimbFundIssued &&
      caps.hasItemLevelApprovals;

    // Cache indefinitely once fully migrated; re-check every 30s if still waiting on live migration.
    g.__dbSchemaCaps = {
      value: caps,
      expiresAt: allReady ? now + 365 * 24 * 60 * 60 * 1000 : now + 30 * 1000,
    };
    return {
      ...caps,
      hasItemLevelApprovals: caps.hasItemLevelApprovals && clientItemReady,
    };
  } catch {
    return {
      ...FULL_CAPABILITIES,
      hasItemLevelApprovals: clientItemReady,
    };
  }
}

export function buildIouBaseScalarSelect(caps: DbSchemaCapabilities): Record<string, boolean> {
  return {
    id: true,
    iouNumber: true,
    jobId: true,
    requestedById: true,
    iouDate: true,
    purpose: true,
    notes: true,
    currency: true,
    amountRequested: true,
    amountApproved: true,
    amountIssued: true,
    totalSettledAmount: true,
    totalReturnedAmount: true,
    totalReimbursedAmount: true,
    remainingBalance: true,
    reimbursementDue: true,
    status: true,
    issueMethod: true,
    issueReference: true,
    submittedById: true,
    submittedAt: true,
    approvedById: true,
    approvedAt: true,
    rejectedById: true,
    rejectedAt: true,
    rejectionReason: true,
    issuedById: true,
    issuedAt: true,
    cancelledById: true,
    cancelledAt: true,
    cancellationReason: true,
    settledAt: true,
    createdById: true,
    updatedById: true,
    deletedAt: true,
    createdAt: true,
    updatedAt: true,
    ...(caps.hasIouExt
      ? {
          advanceOverrideReason: true,
          companyAdvanceUtilized: true,
          employeePersonalContribution: true,
        }
      : {}),
  };
}

export function buildIouSelect(
  caps: DbSchemaCapabilities,
  relations?: Record<string, any>
): Record<string, any> {
  const select: Record<string, any> = {
    ...buildIouBaseScalarSelect(caps),
    ...(relations || {}),
  };
  if (!caps.hasEmployeeReimbursementPayments && "employeeReimbursementPayments" in select) {
    delete select.employeeReimbursementPayments;
  }
  if (!caps.hasEmployeeReimbursements && "employeeReimbursements" in select) {
    delete select.employeeReimbursements;
  }
  return select;
}

export function buildIouSettlementScalarSelect(
  caps: DbSchemaCapabilities
): Record<string, boolean> {
  return {
    id: true,
    settlementNumber: true,
    iouId: true,
    jobId: true,
    employeeId: true,
    settlementDate: true,
    status: true,
    totalExpenseAmount: true,
    notes: true,
    requiresReapproval: true,
    reapprovalReason: true,
    submittedById: true,
    submittedAt: true,
    approvedById: true,
    approvedAt: true,
    rejectedById: true,
    rejectedAt: true,
    rejectionReason: true,
    cancelledById: true,
    cancelledAt: true,
    cancellationReason: true,
    createdById: true,
    updatedById: true,
    deletedAt: true,
    createdAt: true,
    updatedAt: true,
    ...(caps.hasSettlementExt
      ? {
          companyAdvanceUtilized: true,
          employeePersonalContribution: true,
          unusedCompanyAdvance: true,
          reimbursementPaidAmount: true,
          employeeReimbursementPayable: true,
          reimbursementStatus: true,
        }
      : {}),
    ...(caps.hasItemLevelApprovals
      ? {
          approvedExpenseAmount: true,
          rejectedExpenseAmount: true,
          pendingExpenseAmount: true,
        }
      : {}),
  };
}

export function buildIouSettlementSelect(
  caps: DbSchemaCapabilities,
  relations?: Record<string, any>
): Record<string, any> {
  const select: Record<string, any> = {
    ...buildIouSettlementScalarSelect(caps),
    ...(relations || {}),
  };
  if (!caps.hasEmployeeReimbursementPayments && "employeeReimbursementPayments" in select) {
    delete select.employeeReimbursementPayments;
  }
  if (!caps.hasEmployeeReimbursements && "employeeReimbursements" in select) {
    delete select.employeeReimbursements;
  }
  if (!caps.hasItemLevelApprovals && "expenseApprovalHistories" in select) {
    delete select.expenseApprovalHistories;
  }
  return select;
}

export function buildIouSettlementItemScalarSelect(
  caps: DbSchemaCapabilities
): Record<string, boolean> {
  return {
    id: true,
    settlementId: true,
    jobId: true,
    rowNumber: true,
    expenseDate: true,
    isUnbudgeted: true,
    jobCostCategoryId: true,
    jobCostCategoryName: true,
    jobCostItemId: true,
    componentName: true,
    expenseClassification: true,
    description: true,
    vendorName: true,
    receiptNumber: true,
    quantity: true,
    unit: true,
    unitPrice: true,
    amount: true,
    notes: true,
    status: true,
    cancellationReason: true,
    cancelledAt: true,
    cancelledById: true,
    createdAt: true,
    updatedAt: true,
    ...(caps.hasItemPaymentSource
      ? {
          paymentSource: true,
          companyAdvanceAmount: true,
          personalMoneyAmount: true,
        }
      : {}),
    ...(caps.hasItemLevelApprovals
      ? {
          approvalStatus: true,
          approvedById: true,
          approvedAt: true,
          rejectedById: true,
          rejectedAt: true,
          decidedById: true,
          decidedAt: true,
          approverComment: true,
        }
      : {}),
  };
}

export function buildIouSettlementItemSelect(
  caps: DbSchemaCapabilities,
  relations?: Record<string, any>
): Record<string, any> {
  const select: Record<string, any> = {
    ...buildIouSettlementItemScalarSelect(caps),
    ...(relations || {}),
  };
  if (!caps.hasItemLevelApprovals) {
    delete select.approvedBy;
    delete select.rejectedBy;
    delete select.decidedBy;
    delete select.approvalHistories;
  }
  if (!caps.hasEmployeeReimbursements && "employeeReimbursement" in select) {
    delete select.employeeReimbursement;
  }
  return select;
}

export function sanitizeIouWriteData<T extends Record<string, any>>(
  data: T,
  caps: DbSchemaCapabilities
): T {
  if (caps.hasIouExt) return data;
  const copy = { ...data };
  delete copy.advanceOverrideReason;
  delete copy.companyAdvanceUtilized;
  delete copy.employeePersonalContribution;
  return copy;
}

export function sanitizeSettlementWriteData<T extends Record<string, any>>(
  data: T,
  caps: DbSchemaCapabilities
): T {
  const copy = { ...data };
  if (!caps.hasSettlementExt) {
    delete copy.companyAdvanceUtilized;
    delete copy.employeePersonalContribution;
    delete copy.unusedCompanyAdvance;
    delete copy.reimbursementPaidAmount;
    delete copy.employeeReimbursementPayable;
    delete copy.reimbursementStatus;
  }
  if (!caps.hasItemLevelApprovals) {
    delete copy.approvedExpenseAmount;
    delete copy.rejectedExpenseAmount;
    delete copy.pendingExpenseAmount;
  }
  return copy;
}

export function sanitizeIouItemWriteData<T extends Record<string, any>>(
  data: T,
  caps: DbSchemaCapabilities
): T {
  const copy = { ...data };
  if (!caps.hasItemPaymentSource) {
    delete copy.paymentSource;
    delete copy.companyAdvanceAmount;
    delete copy.personalMoneyAmount;
  }
  if (!caps.hasItemLevelApprovals) {
    delete copy.approvalStatus;
    delete copy.approvedById;
    delete copy.approvedAt;
    delete copy.rejectedById;
    delete copy.rejectedAt;
    delete copy.decidedById;
    delete copy.decidedAt;
    delete copy.approverComment;
  }
  return copy;
}
