import { z } from "zod";

export const stageApprovalRuleSchema = z.enum(["ANY_ONE", "ALL_REQUIRED"]);

export const approvalTemplateStageInputSchema = z.object({
  id: z.string().optional(),
  stageOrder: z.coerce.number().int().min(1).max(25),
  stageName: z
    .string()
    .trim()
    .min(2, "Stage name must be at least 2 characters.")
    .max(150, "Stage name cannot exceed 150 characters."),
  description: z.string().trim().max(500).optional().nullable(),
  approvalRule: stageApprovalRuleSchema.default("ANY_ONE"),
  isActive: z.boolean().default(true),
  approverUserIds: z
    .array(z.string().min(1))
    .max(50)
    .default([]),
});

const approvalTemplateBaseSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Template name must be at least 2 characters.")
    .max(180),
  moduleKey: z.string().trim().min(1, "ERP module is required."),
  operationKey: z.string().trim().min(1, "Approval operation is required."),
  description: z.string().trim().max(1000).optional().nullable(),
  isActive: z.boolean().default(true),
  isDefault: z.boolean().default(false),
  requireApproval: z.boolean().default(true),
  stages: z
    .array(approvalTemplateStageInputSchema)
    .min(1, "At least one approval stage is required.")
    .max(25, "Maximum 25 approval stages per template."),
});

function validateTemplateStagesConsistency(
  data: {
    requireApproval?: boolean;
    isActive?: boolean;
    stages?: z.infer<typeof approvalTemplateStageInputSchema>[];
  },
  ctx: z.RefinementCtx
) {
  if (!data.stages) return;
  const activeStages = data.stages.filter((s) => s.isActive !== false);
  if (data.requireApproval !== false && data.isActive !== false && activeStages.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "At least one active stage is required when workflow approval is enabled.",
      path: ["stages"],
    });
  }
  for (const st of data.stages) {
    if (st.isActive !== false && (!st.approverUserIds || st.approverUserIds.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Stage "${st.stageName}" must have at least one assigned approver.`,
        path: ["stages"],
      });
    }
  }
}

export const approvalTemplateCreateSchema = approvalTemplateBaseSchema.superRefine(
  validateTemplateStagesConsistency
);

export const approvalTemplateUpdateSchema = approvalTemplateBaseSchema
  .partial()
  .superRefine(validateTemplateStagesConsistency);

export const approvalWorkflowActionSchema = z.object({
  action: z.enum(["APPROVE", "REJECT", "COMMENT"]),
  comment: z.string().trim().max(2000).optional().nullable(),
  expectedStageOrder: z.coerce.number().int().min(1).optional(),
});

export const approvalWorkflowStartSchema = z.object({
  moduleKey: z.string().trim().min(1),
  operationKey: z.string().trim().min(1),
  recordId: z.string().trim().min(1),
  recordReference: z.string().trim().min(1),
  recordTitle: z.string().trim().optional().nullable(),
  recordLinkUrl: z.string().trim().optional().nullable(),
  jobId: z.string().trim().optional().nullable(),
  preferredTemplateId: z.string().trim().optional().nullable(),
});
