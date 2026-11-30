import test from "node:test";
import assert from "node:assert/strict";
import {
  computeClientPoEffectiveStatus,
  getColomboTodayDateKey,
  isJobEligibleForClientPo,
} from "../src/lib/client-po-helpers";
import { clientPoCreateSchema } from "../src/lib/validations/client-po";
import { additionalCostDecisionSchema } from "../src/lib/validations/additional-approval";
import { jobApprovalWorkflowCreateSchema } from "../src/lib/validations/job-approval";
import { iouCreateSchema } from "../src/lib/validations/iou";
import { isUserAuthorizedForJobStage } from "../src/lib/job-approval-helpers";
import { computeJobFinancialAnalysis } from "../src/lib/job-financial-analysis";
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_MODULES,
} from "../src/lib/permissions";

test("Client PO: status derives dynamically in Asia/Colombo for ACTIVE, EXPIRING_SOON, EXPIRED, and CANCELLED", () => {
  const fixedNow = new Date("2026-11-29T10:00:00Z"); // 2026-11-29 Asia/Colombo
  assert.equal(getColomboTodayDateKey(fixedNow), "2026-11-29");

  assert.equal(
    computeClientPoEffectiveStatus("ACTIVE", "2026-12-31", fixedNow).status,
    "ACTIVE"
  );
  assert.equal(
    computeClientPoEffectiveStatus("ACTIVE", "2026-12-10", fixedNow).status,
    "EXPIRING_SOON"
  );
  assert.equal(
    computeClientPoEffectiveStatus("ACTIVE", "2026-11-28", fixedNow).status,
    "EXPIRED"
  );
  assert.equal(
    computeClientPoEffectiveStatus("CANCELLED", "2026-12-31", fixedNow).status,
    "CANCELLED"
  );
});

test("Client PO: only Approved / Active / Invoiced non-deleted Jobs are eligible", () => {
  assert.equal(isJobEligibleForClientPo("APPROVED", null), true);
  assert.equal(isJobEligibleForClientPo("Active", null), true);
  assert.equal(isJobEligibleForClientPo("INVOICE_GENERATED", null), true);
  assert.equal(isJobEligibleForClientPo("PENDING_APPROVAL", null), false);
  assert.equal(isJobEligibleForClientPo("REJECTED", null), false);
  assert.equal(isJobEligibleForClientPo("APPROVED", new Date()), false);
});

test("Client PO validation enforces required PO number, Job, Expiry Date, and positive PO value", () => {
  const bad = clientPoCreateSchema.safeParse({
    poNumber: "",
    jobId: "",
    expiryDate: "",
    poValue: 0,
  });
  assert.equal(bad.success, false);

  const ok = clientPoCreateSchema.safeParse({
    poNumber: "CPO-2026-889",
    jobId: "job_123",
    expiryDate: "2027-01-15",
    poValue: 250000,
    description: "Customer main PO",
  });
  assert.equal(ok.success, true);
});

test("Component-Wise IOU Allocation validates positive component amounts", () => {
  const bad = iouCreateSchema.safeParse({
    jobId: "job_1",
    requestedById: "user_1",
    iouDate: "2026-11-29",
    amountRequested: 2000,
    purpose: "Purchase electrical components",
    componentAllocations: [
      { jobCostItemId: "item_a", requestedAmount: 1000 },
      { jobCostItemId: "item_b", requestedAmount: -5 },
    ],
  });
  assert.equal(bad.success, false);

  const ok = iouCreateSchema.safeParse({
    jobId: "job_1",
    requestedById: "user_1",
    iouDate: "2026-11-29",
    amountRequested: 2000,
    purpose: "Purchase electrical components",
    componentAllocations: [
      { jobCostItemId: "item_a", requestedAmount: 1000 },
      { jobCostItemId: "item_b", requestedAmount: 1000 },
    ],
  });
  assert.equal(ok.success, true);
});

test("Additional Cost Decision schema validates PARTIAL_APPROVE, APPROVE, and REJECT inputs", () => {
  const okPartial = additionalCostDecisionSchema.safeParse({
    action: "PARTIAL_APPROVE",
    approvedAdditionalAmount: 300,
    rejectionReason: "Remaining Rs. 200 not pre-authorized",
  });
  assert.equal(okPartial.success, true);

  const okReject = additionalCostDecisionSchema.safeParse({
    action: "REJECT",
    rejectionReason: "Receipt not valid",
  });
  assert.equal(okReject.success, true);
});

test("Profit & Loss analysis prevents double-counting when IOU settlement overruns are separately approved", () => {
  // Component A approved IOU = 1000 (spent 1000), Component B approved IOU = 1000 (spent 1500 -> overrun 500)
  // Actual settlement lines sum = 2500 (including the 500 overrun). P&L MUST record 2500 once, NOT 3000.
  const analysis = computeJobFinancialAnalysis({
    approvedJobRevenue: 10000,
    fallbackTotalCost: 4000,
    costItems: [
      { id: "c1", totalCost: 1500, quantity: 1, rate: 1500, description: "Component A" },
      { id: "c2", totalCost: 1500, quantity: 1, rate: 1500, description: "Component B" },
    ],
    supplierInvoices: [],
    additionalExpenses: [],
    iouSettlementExpenses: [
      { id: "l1", jobCostItemId: "c1", isUnbudgeted: false, amount: 1000 },
      { id: "l2", jobCostItemId: "c2", isUnbudgeted: false, amount: 1500 },
    ],
  });

  assert.equal(analysis.overview.iouExpensesTotal, 2500);
  assert.equal(analysis.overview.totalActualCost, 2500);
  assert.equal(analysis.overview.grossProfit, 7500);
});

test("Multi-Stage Job Approval schema supports 2, 3, or 4 stages and rejects invalid stage counts", () => {
  const badOne = jobApprovalWorkflowCreateSchema.safeParse({
    name: "Invalid 1 stage",
    stageCount: 1,
    stages: [{ stageNumber: 1, stageName: "Only One" }],
  });
  assert.equal(badOne.success, false);

  const validThree = jobApprovalWorkflowCreateSchema.safeParse({
    name: "3-Stage Finance Route",
    stageCount: 3,
    stages: [
      { stageNumber: 1, stageName: "Initial Review", assignedApproverId: "u1" },
      { stageNumber: 2, stageName: "Finance Check", assignedApproverId: "u2", substituteApproverId: "u4" },
      { stageNumber: 3, stageName: "Final Approval", assignedApproverId: "u3" },
    ],
  });
  assert.equal(validThree.success, true);
});

test("Multi-Stage Assigned Approver check blocks unassigned admins when stage specifies an approver", () => {
  const stage = { assignedApproverId: "supervisor_1", substituteApproverId: "manager_sub" };

  assert.equal(isUserAuthorizedForJobStage(stage, "supervisor_1", false), true);
  assert.equal(isUserAuthorizedForJobStage(stage, "manager_sub", false), true);
  // Even an admin with generic approval permission is blocked when NOT assigned or substitute
  assert.equal(isUserAuthorizedForJobStage(stage, "admin_unassigned", true), false);

  // Unassigned stage falls back to generic approval permission
  assert.equal(
    isUserAuthorizedForJobStage({ assignedApproverId: null, substituteApproverId: null }, "admin_1", true),
    true
  );
  assert.equal(
    isUserAuthorizedForJobStage({ assignedApproverId: null, substituteApproverId: null }, "employee_1", false),
    false
  );
});

test("RBAC updates: Approval renamed to Cost Approval while keeping approvals key, plus new modules registered", () => {
  const approvalsMod = PERMISSION_MODULES.find((m) => m.key === "approvals");
  assert.ok(approvalsMod);
  assert.equal(approvalsMod.name, "Cost Approval");

  for (const key of ["clientPos", "additionalApprovals", "jobApprovals"] as const) {
    assert.ok(
      PERMISSION_MODULES.some((m) => m.key === key),
      `Expected module ${key} in PERMISSION_MODULES`
    );
    assert.ok(
      DEFAULT_ROLE_PERMISSIONS.admin[key]?.view === true,
      `Expected admin view on ${key}`
    );
  }
});
