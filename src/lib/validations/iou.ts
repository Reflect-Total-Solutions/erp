import { z } from "zod";

export const iouComponentAllocationInputSchema = z.object({
  jobCostItemId: z.string().min(1, "Component cost item ID is required."),
  requestedAmount: z.coerce
    .number()
    .nonnegative("Component requested amount cannot be negative.")
    .max(100000000, "Component requested amount exceeds permitted limit."),
});

export const iouCreateSchema = z.object({
  jobId: z.string().min(1, "Please select a valid Job."),
  requestedById: z.string().min(1, "Please select the requesting employee."),
  iouDate: z.string().min(1, "IOU Date is required."),
  amountRequested: z.coerce
    .number()
    .positive("Amount requested must be greater than 0.")
    .max(100000000, "Amount requested exceeds permitted limit."),
  purpose: z.string().trim().min(3, "Purpose / description must be at least 3 characters.").max(1000),
  notes: z.string().trim().max(2000).optional().nullable(),
  submitImmediately: z.boolean().optional().default(false),
  selectedCostItemIds: z.array(z.string().min(1)).optional(),
  componentAllocations: z.array(iouComponentAllocationInputSchema).optional(),
});

export const iouUpdateSchema = z.object({
  jobId: z.string().min(1).optional(),
  requestedById: z.string().min(1).optional(),
  iouDate: z.string().min(1).optional(),
  amountRequested: z.coerce
    .number()
    .positive("Amount requested must be greater than 0.")
    .max(100000000)
    .optional(),
  purpose: z.string().trim().min(3).max(1000).optional(),
  notes: z.string().trim().max(2000).optional().nullable(),
  selectedCostItemIds: z.array(z.string().min(1)).optional(),
  componentAllocations: z.array(iouComponentAllocationInputSchema).optional(),
});

export const iouWorkflowSchema = z.object({
  action: z.enum(["SUBMIT", "APPROVE", "REJECT", "ISSUE", "CANCEL", "RETURN_TO_DRAFT"]),
  amountApproved: z.coerce.number().positive().max(100000000).optional(),
  componentApprovedAmounts: z
    .array(
      z.object({
        jobCostItemId: z.string().min(1),
        approvedAmount: z.coerce.number().nonnegative().max(100000000),
      })
    )
    .optional(),
  amountIssued: z.coerce.number().positive().max(100000000).optional(),
  componentIssuedAmounts: z
    .array(
      z.object({
        jobCostItemId: z.string().min(1),
        issuedAmount: z.coerce.number().nonnegative().max(100000000),
      })
    )
    .optional(),
  issueMethod: z.string().trim().max(100).optional().nullable(),
  issueReference: z.string().trim().max(200).optional().nullable(),
  issueDate: z.string().optional().nullable(),
  advanceOverrideReason: z.string().trim().max(1000).optional().nullable(),
  reason: z.string().trim().max(1000).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
});

export const iouReturnSchema = z.object({
  returnDate: z.string().min(1, "Return date is required."),
  amount: z.coerce.number().positive("Return amount must be greater than 0.").max(100000000),
  paymentMethod: z.string().trim().min(2, "Payment method is required.").max(100),
  referenceNumber: z.string().trim().max(200).optional().nullable(),
  receivedById: z.string().optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
});

export const iouReturnCancelSchema = z.object({
  reason: z.string().trim().min(3, "Cancellation reason is mandatory (min 3 characters).").max(1000),
});

export const iouReimbursementCreateSchema = z.object({
  settlementId: z.string().optional().nullable(),
  amount: z.coerce.number().positive("Reimbursement amount must be greater than 0.").max(100000000),
  paymentDate: z.string().optional().nullable(),
  paymentMethod: z.string().trim().max(100).optional().nullable(),
  referenceNumber: z.string().trim().max(200).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  markAsPaid: z.boolean().optional().default(true),
});

export const iouReimbursementActionSchema = z.object({
  action: z.enum(["APPROVE", "MARK_PAID", "CANCEL"]),
  paymentDate: z.string().optional().nullable(),
  paymentMethod: z.string().trim().max(100).optional().nullable(),
  referenceNumber: z.string().trim().max(200).optional().nullable(),
  reason: z.string().trim().max(1000).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
});

export const iouSettlementLineInputSchema = z.object({
  id: z.string().optional(),
  clientLineKey: z.string().optional(),
  expenseDate: z.string().min(1, "Expense date is required."),
  isUnbudgeted: z.boolean().default(false),
  jobCostCategoryId: z.string().optional().nullable(),
  jobCostCategoryName: z.string().optional().nullable(),
  jobCostItemId: z.string().optional().nullable(),
  componentName: z.string().trim().min(2, "Component name is required.").max(300),
  expenseClassification: z.string().trim().max(150).optional().nullable(),
  description: z.string().trim().min(2, "Expense description is required.").max(1000),
  vendorName: z.string().trim().max(250).optional().nullable(),
  receiptNumber: z.string().trim().max(150).optional().nullable(),
  quantity: z.coerce.number().nonnegative().max(10000000).optional().nullable(),
  unit: z.string().trim().max(50).optional().nullable(),
  unitPrice: z.coerce.number().nonnegative().max(100000000).optional().nullable(),
  amount: z.coerce.number().positive("Actual amount spent must be greater than 0.").max(100000000),
  paymentSource: z
    .enum(["COMPANY_ADVANCE", "EMPLOYEE_PERSONAL", "SPLIT"])
    .optional()
    .default("COMPANY_ADVANCE"),
  companyAdvanceAmount: z.coerce
    .number()
    .nonnegative("Company advance portion cannot be negative.")
    .max(100000000)
    .optional()
    .nullable(),
  personalMoneyAmount: z.coerce
    .number()
    .nonnegative("Employee personal contribution cannot be negative.")
    .max(100000000)
    .optional()
    .nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
});

export const iouSettlementCreateSchema = z.object({
  iouId: z.string().min(1, "Please select an eligible issued IOU."),
  settlementDate: z.string().min(1, "Settlement date is required."),
  notes: z.string().trim().max(2000).optional().nullable(),
  submitImmediately: z.boolean().optional().default(false),
  confirmNotDuplicate: z.boolean().optional().default(false),
  items: z.array(iouSettlementLineInputSchema).min(1, "At least one expense line is required."),
});

export const iouSettlementUpdateSchema = z.object({
  settlementDate: z.string().min(1, "Settlement date is required."),
  notes: z.string().trim().max(2000).optional().nullable(),
  reapprovalReason: z.string().trim().max(1000).optional().nullable(),
  confirmNotDuplicate: z.boolean().optional().default(false),
  submitImmediately: z.boolean().optional().default(false),
  items: z.array(iouSettlementLineInputSchema).min(1, "At least one expense line is required."),
});

export const iouSettlementWorkflowSchema = z.object({
  action: z.enum(["SUBMIT", "APPROVE", "REJECT", "CANCEL", "RETURN_TO_DRAFT"]),
  reason: z.string().trim().max(1000).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
});

export const iouSettlementItemDecisionSchema = z
  .object({
    decision: z.enum(["APPROVED", "REJECTED"]),
    comment: z.string().trim().max(1000).optional().nullable(),
    reason: z.string().trim().max(1000).optional().nullable(),
  })
  .superRefine((val, ctx) => {
    const text = (val.comment || val.reason || "").trim();
    if (val.decision === "REJECTED" && text.length < 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["comment"],
        message: "A mandatory rejection reason (min 3 characters) is required when rejecting an expense item.",
      });
    }
  });

export const employeeReimbursementPaymentCreateSchema = z
  .object({
    employeeReimbursementId: z.string().min(1).optional().nullable(),
    settlementId: z.string().min(1).optional().nullable(),
    paymentDate: z.string().min(1, "Payment date is required."),
    amount: z.coerce
      .number()
      .positive("Payment amount must be greater than 0.")
      .max(100000000, "Payment amount exceeds permitted limit."),
    paymentMethod: z.string().trim().min(2, "Payment method is required.").max(100),
    referenceNumber: z.string().trim().max(200).optional().nullable(),
    notes: z.string().trim().max(2000).optional().nullable(),
  })
  .refine((v) => Boolean(v.employeeReimbursementId || v.settlementId), {
    message: "Employee reimbursement record or settlement ID is required.",
  });

export const employeeReimbursementPaymentReverseSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(3, "A mandatory reversal reason (min 3 characters) is required.")
    .max(1000),
});
