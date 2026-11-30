import { z } from "zod";

export const clientPoCreateSchema = z.object({
  poNumber: z
    .string()
    .trim()
    .min(2, "Client PO Number must be at least 2 characters.")
    .max(120, "Client PO Number cannot exceed 120 characters."),
  jobId: z.string().min(1, "Please select an approved/active Job."),
  poDate: z.string().optional().nullable(),
  expiryDate: z.string().min(1, "PO Expiry Date is required."),
  poValue: z.coerce
    .number()
    .positive("PO Value must be greater than 0.")
    .max(10000000000, "PO Value exceeds permitted maximum."),
  currency: z.string().trim().min(2).max(10).optional().default("LKR"),
  description: z.string().trim().max(3000).optional().nullable(),
});

export const clientPoUpdateSchema = z.object({
  poNumber: z
    .string()
    .trim()
    .min(2, "Client PO Number must be at least 2 characters.")
    .max(120)
    .optional(),
  poDate: z.string().optional().nullable(),
  expiryDate: z.string().min(1).optional(),
  poValue: z.coerce
    .number()
    .positive("PO Value must be greater than 0.")
    .max(10000000000)
    .optional(),
  description: z.string().trim().max(3000).optional().nullable(),
  action: z.enum(["UPDATE", "CANCEL", "RESTORE"]).optional().default("UPDATE"),
  reason: z.string().trim().max(1000).optional().nullable(),
});
