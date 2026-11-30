import { z } from "zod";

export const additionalCostDecisionSchema = z.object({
  action: z.enum(["APPROVE", "PARTIAL_APPROVE", "REJECT", "CANCEL"]),
  approvedAdditionalAmount: z.coerce
    .number()
    .nonnegative("Approved amount cannot be negative.")
    .max(100000000)
    .optional(),
  rejectionReason: z.string().trim().max(1500).optional().nullable(),
  decisionNotes: z.string().trim().max(2000).optional().nullable(),
});
