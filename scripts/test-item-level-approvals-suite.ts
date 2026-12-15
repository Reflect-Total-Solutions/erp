import test from "node:test";
import assert from "node:assert/strict";
import {
  computeIouFinancialSummary,
  computeSettlementItemApprovalSummary,
  computeSettlementReimbursementSummary,
  VALID_SETTLEMENT_TRANSITIONS,
} from "../src/lib/iou-calculations";
import { computeJobFinancialAnalysis } from "../src/lib/job-financial-analysis";
import { iouSettlementItemDecisionSchema } from "../src/lib/validations/iou";
import { serializeIouSettlement } from "../src/lib/iou-helpers";

test("Individual Item Approval Summary computes approved, rejected, pending totals and derived settlement status accurately", () => {
  const mixedWithPending = computeSettlementItemApprovalSummary([
    { status: "ACTIVE", approvalStatus: "APPROVED", amount: 25000 },
    { status: "ACTIVE", approvalStatus: "REJECTED", amount: 8000 },
    { status: "ACTIVE", approvalStatus: "PENDING", amount: 15000 },
    { status: "ACTIVE", approvalStatus: "PENDING", amount: 12000 },
  ]);
  assert.equal(mixedWithPending.totalSubmittedAmount, 60000);
  assert.equal(mixedWithPending.approvedExpenseAmount, 25000);
  assert.equal(mixedWithPending.rejectedExpenseAmount, 8000);
  assert.equal(mixedWithPending.pendingExpenseAmount, 27000);
  assert.equal(mixedWithPending.derivedSettlementOutcome, "PENDING");

  const partialDone = computeSettlementItemApprovalSummary([
    { status: "ACTIVE", approvalStatus: "APPROVED", amount: 25000 },
    { status: "ACTIVE", approvalStatus: "REJECTED", amount: 20000 },
    { status: "ACTIVE", approvalStatus: "APPROVED", amount: 15000 },
  ]);
  assert.equal(partialDone.totalSubmittedAmount, 60000);
  assert.equal(partialDone.approvedExpenseAmount, 40000);
  assert.equal(partialDone.rejectedExpenseAmount, 20000);
  assert.equal(partialDone.pendingExpenseAmount, 0);
  assert.equal(partialDone.derivedSettlementOutcome, "PARTIALLY_APPROVED");

  const allRejected = computeSettlementItemApprovalSummary([
    { status: "ACTIVE", approvalStatus: "REJECTED", amount: 25000 },
    { status: "ACTIVE", approvalStatus: "REJECTED", amount: 15000 },
  ]);
  assert.equal(allRejected.approvedExpenseAmount, 0);
  assert.equal(allRejected.rejectedExpenseAmount, 40000);
  assert.equal(allRejected.derivedSettlementOutcome, "REJECTED");

  const allApproved = computeSettlementItemApprovalSummary([
    { status: "ACTIVE", approvalStatus: "APPROVED", amount: 25000 },
    { status: "ACTIVE", approvalStatus: "APPROVED", amount: 15000 },
  ]);
  assert.equal(allApproved.approvedExpenseAmount, 40000);
  assert.equal(allApproved.rejectedExpenseAmount, 0);
  assert.equal(allApproved.derivedSettlementOutcome, "APPROVED");
});

test("Validation rejects item-level REJECT without mandatory reason (min 3 chars)", () => {
  const missingReason = iouSettlementItemDecisionSchema.safeParse({
    decision: "REJECTED",
    comment: "",
  });
  assert.equal(missingReason.success, false);

  const shortReason = iouSettlementItemDecisionSchema.safeParse({
    decision: "REJECTED",
    reason: "no",
  });
  assert.equal(shortReason.success, false);

  const validReject = iouSettlementItemDecisionSchema.safeParse({
    decision: "REJECTED",
    reason: "Duplicate / unverified receipt",
  });
  assert.equal(validReject.success, true);

  const validApprove = iouSettlementItemDecisionSchema.safeParse({
    decision: "APPROVED",
  });
  assert.equal(validApprove.success, true);
});

test("Partial Approval excludes rejected and pending expense items from Job Actual Cost, P&L, and IOU Settled Totals", () => {
  // Submitted LKR 60,000; Approved 40,000 (25k + 15k); Rejected 20,000
  const analysis = computeJobFinancialAnalysis({
    approvedJobRevenue: 100000,
    costItems: [{ id: "ci_1", description: "Mat", quantity: 1, rate: 50000, totalCost: 50000 }],
    iouSettlementExpenses: [
      {
        id: "it_1",
        status: "ACTIVE",
        approvalStatus: "APPROVED",
        jobCostItemId: "ci_1",
        isUnbudgeted: false,
        amount: 25000,
        settlement: { id: "s1", settlementNumber: "SET-1", status: "PARTIALLY_APPROVED", deletedAt: null },
      },
      {
        id: "it_2",
        status: "ACTIVE",
        approvalStatus: "REJECTED",
        jobCostItemId: "ci_1",
        isUnbudgeted: false,
        amount: 20000,
        settlement: { id: "s1", settlementNumber: "SET-1", status: "PARTIALLY_APPROVED", deletedAt: null },
      },
      {
        id: "it_3",
        status: "ACTIVE",
        approvalStatus: "APPROVED",
        isUnbudgeted: true,
        componentName: "Site Labour",
        amount: 15000,
        settlement: { id: "s1", settlementNumber: "SET-1", status: "PARTIALLY_APPROVED", deletedAt: null },
      },
      // Pending item inside SUBMITTED settlement must NEVER affect Job P&L
      {
        id: "it_4",
        status: "ACTIVE",
        approvalStatus: "APPROVED",
        isUnbudgeted: true,
        amount: 9999,
        settlement: { id: "s2", settlementNumber: "SET-2", status: "SUBMITTED", deletedAt: null },
      },
      // Pending item accidentally marked under APPROVED must STILL be blocked
      {
        id: "it_5",
        status: "ACTIVE",
        approvalStatus: "PENDING",
        isUnbudgeted: true,
        amount: 7777,
        settlement: { id: "s3", settlementNumber: "SET-3", status: "APPROVED", deletedAt: null },
      },
    ],
  });

  assert.equal(analysis.overview.iouExpensesTotal, 40000);
  assert.equal(analysis.overview.totalActualCost, 40000);
  assert.equal(analysis.overview.grossProfit, 60000);

  const iouSummary = computeIouFinancialSummary({
    amountIssued: 50000,
    settlements: [
      {
        status: "PARTIALLY_APPROVED",
        items: [
          { status: "ACTIVE", approvalStatus: "APPROVED", amount: 25000, paymentSource: "COMPANY_ADVANCE" },
          { status: "ACTIVE", approvalStatus: "REJECTED", amount: 20000, paymentSource: "COMPANY_ADVANCE" },
          { status: "ACTIVE", approvalStatus: "APPROVED", amount: 15000, paymentSource: "COMPANY_ADVANCE" },
        ],
      },
    ],
  });
  assert.equal(iouSummary.totalSettledAmount, 40000);
  assert.equal(iouSummary.remainingBalance, 10000);
  assert.equal(iouSummary.derivedStatus, "PARTIALLY_SETTLED");
});

test("computeSettlementReimbursementSummary & serializeIouSettlement handle PARTIALLY_APPROVED mixed decisions cleanly", () => {
  const sSummary = computeSettlementReimbursementSummary({
    iouAmountIssued: 50000,
    settlementStatus: "PARTIALLY_APPROVED",
    items: [
      {
        status: "ACTIVE",
        approvalStatus: "APPROVED",
        amount: 55000,
        paymentSource: "SPLIT",
        companyAdvanceAmount: 50000,
        personalMoneyAmount: 5000,
      },
      {
        status: "ACTIVE",
        approvalStatus: "REJECTED",
        amount: 10000,
        paymentSource: "EMPLOYEE_PERSONAL",
        companyAdvanceAmount: 0,
        personalMoneyAmount: 10000,
      },
    ],
  });

  assert.equal(sSummary.totalExpenseAmount, 65000);
  assert.equal(sSummary.approvedExpenseAmount, 55000);
  assert.equal(sSummary.rejectedExpenseAmount, 10000);
  assert.equal(sSummary.companyAdvanceUtilized, 50000);
  assert.equal(sSummary.employeePersonalContribution, 5000);
  assert.equal(sSummary.employeeReimbursementPayable, 5000);
  assert.equal(sSummary.reimbursementStatus, "PENDING");

  const serialized = serializeIouSettlement({
    id: "set_p",
    settlementNumber: "SET-2026-0099",
    iouId: "iou_p",
    iou: { iouNumber: "IOU-2026-0099", amountRequested: 50000, amountApproved: 50000, amountIssued: 50000 },
    jobId: "job_p",
    job: { jobCode: "J-99", name: "Mixed" },
    employeeId: "emp_p",
    employee: { id: "emp_p", name: "Emp", email: "emp@test.com" },
    settlementDate: "2026-12-14T00:00:00.000Z",
    status: "PARTIALLY_APPROVED",
    items: [
      {
        id: "i1",
        settlementId: "set_p",
        jobId: "job_p",
        rowNumber: 1,
        expenseDate: "2026-12-14T00:00:00.000Z",
        isUnbudgeted: false,
        componentName: "Mat",
        description: "Mat",
        amount: 55000,
        paymentSource: "SPLIT",
        companyAdvanceAmount: 50000,
        personalMoneyAmount: 5000,
        status: "ACTIVE",
        approvalStatus: "APPROVED",
      },
      {
        id: "i2",
        settlementId: "set_p",
        jobId: "job_p",
        rowNumber: 2,
        expenseDate: "2026-12-14T00:00:00.000Z",
        isUnbudgeted: true,
        componentName: "Extra",
        description: "Extra",
        amount: 10000,
        paymentSource: "EMPLOYEE_PERSONAL",
        companyAdvanceAmount: 0,
        personalMoneyAmount: 10000,
        status: "ACTIVE",
        approvalStatus: "REJECTED",
      },
    ],
    employeeReimbursementPayments: [],
  });

  assert.equal(serialized.approvedExpenseAmount, 55000);
  assert.equal(serialized.rejectedExpenseAmount, 10000);
  assert.equal(serialized.pendingExpenseAmount, 0);
  assert.equal(serialized.employeeReimbursementPayable, 5000);
  assert.equal(serialized.items[1].employeeReimbursementPayable, 0);
  assert.ok(VALID_SETTLEMENT_TRANSITIONS.SUBMITTED.includes("PARTIALLY_APPROVED"));
  assert.ok(VALID_SETTLEMENT_TRANSITIONS.PARTIALLY_APPROVED.includes("SUBMITTED"));
});
