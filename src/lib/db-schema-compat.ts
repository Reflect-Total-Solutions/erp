/**
 * Read-only PostgreSQL schema capability detector and legacy-safe Prisma query builders.
 *
 * Allows the application to run safely against both migrated local databases AND
 * live databases that have not yet run recent additive migrations (never alters DB schema).
 */

export interface DbSchemaCapabilities {
  hasIouExt: boolean;
  hasSettlementExt: boolean;
  hasItemPaymentSource: boolean;
  hasPoComponentLocks: boolean;
  hasEmployeeReimbursementPayments: boolean;
}

const FULL_CAPABILITIES: DbSchemaCapabilities = {
  hasIouExt: true,
  hasSettlementExt: true,
  hasItemPaymentSource: true,
  hasPoComponentLocks: true,
  hasEmployeeReimbursementPayments: true,
};

const g = globalThis as unknown as {
  __dbSchemaCaps?: { value: DbSchemaCapabilities; expiresAt: number };
};

export function resetDbSchemaCapabilitiesCache(): void {
  delete g.__dbSchemaCaps;
}

export async function getDbSchemaCapabilities(client: any): Promise<DbSchemaCapabilities> {
  const now = Date.now();
  if (g.__dbSchemaCaps && g.__dbSchemaCaps.expiresAt > now) {
    return g.__dbSchemaCaps.value;
  }

  if (!client || typeof client.$queryRawUnsafe !== "function") {
    return FULL_CAPABILITIES;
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
        ) AS has_emp_reimb_payments
    `);

    const row = rows?.[0];
    const caps: DbSchemaCapabilities = {
      hasIouExt: Boolean(row?.has_iou_ext),
      hasSettlementExt: Boolean(row?.has_settlement_ext),
      hasItemPaymentSource: Boolean(row?.has_item_payment_source),
      hasPoComponentLocks: Boolean(row?.has_po_component_locks),
      hasEmployeeReimbursementPayments: Boolean(row?.has_emp_reimb_payments),
    };

    const allReady =
      caps.hasIouExt &&
      caps.hasSettlementExt &&
      caps.hasItemPaymentSource &&
      caps.hasPoComponentLocks &&
      caps.hasEmployeeReimbursementPayments;

    // Cache indefinitely once fully migrated; re-check every 30s if still waiting on live migration.
    g.__dbSchemaCaps = {
      value: caps,
      expiresAt: allReady ? now + 365 * 24 * 60 * 60 * 1000 : now + 30 * 1000,
    };
    return caps;
  } catch {
    return FULL_CAPABILITIES;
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
  };
}

export function buildIouSettlementItemSelect(
  caps: DbSchemaCapabilities,
  relations?: Record<string, any>
): Record<string, any> {
  return {
    ...buildIouSettlementItemScalarSelect(caps),
    ...(relations || {}),
  };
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
  if (caps.hasSettlementExt) return data;
  const copy = { ...data };
  delete copy.companyAdvanceUtilized;
  delete copy.employeePersonalContribution;
  delete copy.unusedCompanyAdvance;
  delete copy.reimbursementPaidAmount;
  delete copy.employeeReimbursementPayable;
  delete copy.reimbursementStatus;
  return copy;
}

export function sanitizeIouItemWriteData<T extends Record<string, any>>(
  data: T,
  caps: DbSchemaCapabilities
): T {
  if (caps.hasItemPaymentSource) return data;
  const copy = { ...data };
  delete copy.paymentSource;
  delete copy.companyAdvanceAmount;
  delete copy.personalMoneyAmount;
  return copy;
}
