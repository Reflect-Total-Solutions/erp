import { z } from "zod";

export const jobWorkflowStageInputSchema = z.object({
  stageNumber: z.coerce.number().int().min(1).max(4),
  stageName: z.string().trim().min(2, "Stage name must be at least 2 characters.").max(120),
  assignedApproverId: z.string().optional().nullable(),
  substituteApproverId: z.string().optional().nullable(),
  isRequired: z.boolean().optional().default(true),
});

const jobApprovalWorkflowBaseSchema = z.object({
  name: z.string().trim().min(2, "Workflow name is required.").max(150),
  description: z.string().trim().max(1000).optional().nullable(),
  stageCount: z.coerce.number().int().refine((n) => [2, 3, 4].includes(n), {
    message: "Approval stage count must be 2, 3, or 4.",
  }),
  isDefault: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
  stages: z.array(jobWorkflowStageInputSchema).min(2).max(4),
});

function validateStagesConsistency(
  data: { stageCount?: number; stages?: z.infer<typeof jobWorkflowStageInputSchema>[] },
  ctx: z.RefinementCtx
) {
  if (!data.stages) return;
  if (data.stageCount !== undefined && data.stages.length !== data.stageCount) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Stages count (${data.stages.length}) must match configured stageCount (${data.stageCount}).`,
      path: ["stages"],
    });
  }
  const targetCount = data.stageCount ?? data.stages.length;
  const nums = data.stages.map((s) => s.stageNumber).sort((a, b) => a - b);
  for (let i = 0; i < targetCount; i++) {
    if (nums[i] !== i + 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Stage numbers must be consecutive starting at 1 through ${targetCount}.`,
        path: ["stages"],
      });
      break;
    }
  }
  for (const s of data.stages) {
    if (
      s.assignedApproverId &&
      s.substituteApproverId &&
      s.assignedApproverId === s.substituteApproverId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Stage ${s.stageNumber}: substitute approver cannot be identical to primary approver.`,
        path: ["stages"],
      });
    }
  }
}

export const jobApprovalWorkflowCreateSchema =
  jobApprovalWorkflowBaseSchema.superRefine(validateStagesConsistency);

export const jobApprovalWorkflowUpdateSchema =
  jobApprovalWorkflowBaseSchema.partial().superRefine(validateStagesConsistency);
