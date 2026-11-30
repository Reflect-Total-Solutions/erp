export interface ApprovalOperationDefinition {
  moduleKey: string;
  moduleLabel: string;
  operationKey: string;
  operationLabel: string;
  description: string;
  supportsResubmission: boolean;
  defaultRecordPath: (recordId: string) => string;
}

export const ERP_APPROVAL_OPERATIONS: ApprovalOperationDefinition[] = [
  {
    moduleKey: "jobs",
    moduleLabel: "Job Management",
    operationKey: "JOB_APPROVAL",
    operationLabel: "Job Quotation & Budget Approval",
    description:
      "Multi-stage authorization for submitted project quotations before a Job becomes Approved / Active.",
    supportsResubmission: true,
    defaultRecordPath: (id) => `/admin/jobs/${id}`,
  },
  {
    moduleKey: "purchaseOrders",
    moduleLabel: "Purchase Order Management",
    operationKey: "PO_APPROVAL",
    operationLabel: "Purchase Order Approval",
    description:
      "Sequential procurement sign-off before a submitted Purchase Order can be approved and issued to suppliers.",
    supportsResubmission: true,
    defaultRecordPath: (id) => `/admin/purchase-orders/${id}`,
  },
  {
    moduleKey: "additionalApprovals",
    moduleLabel: "Additional Approval",
    operationKey: "ADDITIONAL_COST_APPROVAL",
    operationLabel: "IOU Settlement Overrun Approval",
    description:
      "Authorization chain when submitted IOU settlement expenses exceed component-wise approved IOU limits.",
    supportsResubmission: false,
    defaultRecordPath: (id) => `/admin/additional-approvals/${id}`,
  },
  {
    moduleKey: "ious",
    moduleLabel: "IOU Management",
    operationKey: "IOU_APPROVAL",
    operationLabel: "IOU Cash Advance Approval",
    description:
      "Configurable stage approvals when an employee IOU advance request is submitted.",
    supportsResubmission: true,
    defaultRecordPath: (id) => `/admin/ious/${id}`,
  },
  {
    moduleKey: "iouSettlements",
    moduleLabel: "IOU Settlement",
    operationKey: "IOU_SETTLEMENT_APPROVAL",
    operationLabel: "IOU Settlement Verification",
    description:
      "Configurable stage verification before submitted IOU settlements post realized expenses to Job P&L.",
    supportsResubmission: true,
    defaultRecordPath: (id) => `/admin/iou-settlements/${id}`,
  },
  {
    moduleKey: "supplierInvoices",
    moduleLabel: "Supplier Invoice Management",
    operationKey: "SUPPLIER_INVOICE_APPROVAL",
    operationLabel: "Supplier Invoice Verification",
    description:
      "Optional verification stages for recorded supplier invoices against Purchase Orders and Job budgets.",
    supportsResubmission: true,
    defaultRecordPath: () => `/admin/invoices`,
  },
  {
    moduleKey: "supplierPayments",
    moduleLabel: "Supplier Payments",
    operationKey: "SUPPLIER_PAYMENT_APPROVAL",
    operationLabel: "Supplier Payment Authorization",
    description:
      "Optional multi-stage payment authorization workflow for vendor disbursements.",
    supportsResubmission: true,
    defaultRecordPath: () => `/admin/supplier-payments`,
  },
];

export function getApprovalOperationDef(
  moduleKey: string,
  operationKey: string
): ApprovalOperationDefinition | undefined {
  return ERP_APPROVAL_OPERATIONS.find(
    (op) => op.moduleKey === moduleKey && op.operationKey === operationKey
  );
}

export function buildApprovalRecordLink(
  moduleKey: string,
  operationKey: string,
  recordId: string
): string {
  const def = getApprovalOperationDef(moduleKey, operationKey);
  if (def) return def.defaultRecordPath(recordId);
  return `/admin/approval-workflows/${recordId}`;
}
