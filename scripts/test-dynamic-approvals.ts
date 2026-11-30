import test from "node:test";
import assert from "node:assert/strict";
import {
  ERP_APPROVAL_OPERATIONS,
  getApprovalOperationDef,
  buildApprovalRecordLink,
} from "../src/lib/approval-engine-registry";
import {
  approvalTemplateCreateSchema,
  approvalTemplateUpdateSchema,
  approvalWorkflowActionSchema,
} from "../src/lib/validations/approval-template";
import { DEFAULT_ROLE_PERMISSIONS, hasPermission } from "../src/lib/permissions";
import {
  serializeApprovalTemplate,
  serializeApprovalWorkflow,
} from "../src/lib/approval-engine";

test("Dynamic Approval Registry covers all required ERP modules and record deep links", () => {
  const keys = ERP_APPROVAL_OPERATIONS.map((o) => `${o.moduleKey}:${o.operationKey}`);
  assert.ok(keys.includes("jobs:JOB_APPROVAL"));
  assert.ok(keys.includes("purchaseOrders:PO_APPROVAL"));
  assert.ok(keys.includes("additionalApprovals:ADDITIONAL_COST_APPROVAL"));
  assert.ok(keys.includes("ious:IOU_APPROVAL"));
  assert.ok(keys.includes("iouSettlements:IOU_SETTLEMENT_APPROVAL"));
  assert.ok(keys.includes("supplierInvoices:SUPPLIER_INVOICE_APPROVAL"));
  assert.ok(keys.includes("supplierPayments:SUPPLIER_PAYMENT_APPROVAL"));

  const jobDef = getApprovalOperationDef("jobs", "JOB_APPROVAL");
  assert.ok(jobDef);
  assert.equal(jobDef.supportsResubmission, true);
  assert.equal(buildApprovalRecordLink("jobs", "JOB_APPROVAL", "job-123"), "/admin/jobs/job-123");
  assert.equal(
    buildApprovalRecordLink("purchaseOrders", "PO_APPROVAL", "po-9"),
    "/admin/purchase-orders/po-9"
  );
  assert.equal(
    buildApprovalRecordLink("additionalApprovals", "ADDITIONAL_COST_APPROVAL", "aa-7"),
    "/admin/additional-approvals/aa-7"
  );
});

test("Validation schema allows unlimited stage counts (2, 5, 7+ stages) and enforces stage integrity", () => {
  const buildStages = (count: number) =>
    Array.from({ length: count }, (_, idx) => ({
      stageOrder: idx + 1,
      stageName: `Stage ${idx + 1} Check`,
      description: `Review step ${idx + 1}`,
      approvalRule: idx % 2 === 0 ? ("ANY_ONE" as const) : ("ALL_REQUIRED" as const),
      isActive: true,
      approverUserIds: ["user-a", "user-b"],
    }));

  for (const count of [1, 2, 5, 7]) {
    const parsed = approvalTemplateCreateSchema.safeParse({
      name: `${count}-Stage Custom Workflow`,
      moduleKey: "jobs",
      operationKey: "JOB_APPROVAL",
      isActive: true,
      isDefault: false,
      requireApproval: true,
      stages: buildStages(count),
    });
    assert.equal(parsed.success, true, `Expected ${count} stages to pass validation`);
    if (parsed.success) {
      assert.equal(parsed.data.stages.length, count);
    }
  }

  // Rejects active stage without any assigned approver
  const missingApprovers = approvalTemplateCreateSchema.safeParse({
    name: "Invalid Stage Without Approver",
    moduleKey: "purchaseOrders",
    operationKey: "PO_APPROVAL",
    isActive: true,
    requireApproval: true,
    stages: [
      {
        stageOrder: 1,
        stageName: "Empty Stage",
        approvalRule: "ANY_ONE",
        isActive: true,
        approverUserIds: [],
      },
    ],
  });
  assert.equal(missingApprovers.success, false);

  // Rejects 0 stages
  const zeroStages = approvalTemplateCreateSchema.safeParse({
    name: "Zero Stages",
    moduleKey: "jobs",
    operationKey: "JOB_APPROVAL",
    stages: [],
  });
  assert.equal(zeroStages.success, false);

  // Partial template update allows toggling requireApproval without sending stages array
  const partialPatch = approvalTemplateUpdateSchema.safeParse({
    requireApproval: false,
    isActive: false,
  });
  assert.equal(partialPatch.success, true);

  // Action validation
  assert.equal(approvalWorkflowActionSchema.safeParse({ action: "APPROVE" }).success, true);
  assert.equal(
    approvalWorkflowActionSchema.safeParse({ action: "REJECT", comment: "Over budget" }).success,
    true
  );
});

test("RBAC approvalStages permissions distinguish Admin, Supervisor, and Employee cleanly", () => {
  assert.equal(hasPermission("admin", "approvalStages", "view"), true);
  assert.equal(hasPermission("admin", "approvalStages", "createTemplate"), true);
  assert.equal(hasPermission("admin", "approvalStages", "manageStages"), true);
  assert.equal(hasPermission("admin", "approvalStages", "approveAssignedStage"), true);

  assert.equal(hasPermission("supervisor", "approvalStages", "approveAssignedStage"), true);
  assert.equal(hasPermission("supervisor", "approvalStages", "createTemplate"), false);
  assert.equal(hasPermission("supervisor", "approvalStages", "editTemplate"), false);

  assert.equal(hasPermission("employee", "approvalStages", "createTemplate"), false);
  assert.equal(hasPermission("employee", "approvalStages", "manageWorkflows"), false);
  assert.equal(Boolean(DEFAULT_ROLE_PERMISSIONS.admin.approvalStages?.view), true);
});

test("Template & Workflow serializers normalize stage ordering cleanly", () => {
  const now = new Date("2026-11-29T10:00:00Z");
  const tpl = serializeApprovalTemplate({
    id: "tpl-1",
    name: "Custom 3 Stage",
    moduleKey: "jobs",
    operationKey: "JOB_APPROVAL",
    isActive: true,
    isDefault: true,
    requireApproval: true,
    createdAt: now,
    updatedAt: now,
    _count: { workflows: 4 },
    stages: [
      {
        id: "st-2",
        templateId: "tpl-1",
        stageOrder: 2,
        stageName: "Second",
        approvalRule: "ALL_REQUIRED",
        isActive: true,
        approvers: [],
      },
      {
        id: "st-1",
        templateId: "tpl-1",
        stageOrder: 1,
        stageName: "First",
        approvalRule: "ANY_ONE",
        isActive: true,
        approvers: [],
      },
    ],
  });
  assert.equal(tpl.stages[0].stageOrder, 1);
  assert.equal(tpl.stages[1].stageOrder, 2);
  assert.equal(tpl.workflowCount, 4);

  const wf = serializeApprovalWorkflow({
    id: "wf-1",
    workflowNumber: "WF-2026-0001",
    templateNameSnapshot: "Custom 3 Stage",
    moduleKey: "jobs",
    operationKey: "JOB_APPROVAL",
    recordId: "job-99",
    recordReference: "JOB-2026-099",
    cycleNumber: 1,
    currentStageOrder: 2,
    totalStages: 2,
    status: "IN_PROGRESS",
    submittedAt: now,
    createdAt: now,
    updatedAt: now,
    stages: [
      {
        id: "wfs-2",
        workflowId: "wf-1",
        stageOrder: 2,
        stageName: "Finance",
        approvalRule: "ANY_ONE",
        status: "PENDING",
        approvers: [],
      },
      {
        id: "wfs-1",
        workflowId: "wf-1",
        stageOrder: 1,
        stageName: "PM",
        approvalRule: "ANY_ONE",
        status: "APPROVED",
        approvers: [],
      },
    ],
    histories: [],
  });
  assert.equal(wf.stages[0].stageOrder, 1);
  assert.equal(wf.stages[1].stageOrder, 2);
  assert.equal(wf.recordLinkUrl, "/admin/jobs/job-99");
});
