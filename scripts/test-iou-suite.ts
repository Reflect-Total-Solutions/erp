import test from "node:test";
import assert from "node:assert/strict";
import {
  isJobEligibleForIou,
  isIouEligibleForSettlement,
  computeIouFinancialSummary,
  computeSettlementLineAmount,
  canTransitionIouStatus,
  canTransitionSettlementStatus,
  validateSelectedJobComponentIds,
} from "../src/lib/iou-calculations";
import { computeJobFinancialAnalysis } from "../src/lib/job-financial-analysis";
import { validateAttachmentBuffer } from "../src/lib/file-validation";
import {
  PERMISSION_MODULES,
  DEFAULT_ROLE_PERMISSIONS,
  hasPermission,
  checkSessionPermission,
} from "../src/lib/permissions";
import {
  iouCreateSchema,
  iouWorkflowSchema,
  iouReturnSchema,
  iouReimbursementCreateSchema,
  iouSettlementCreateSchema,
} from "../src/lib/validations/iou";

test("IOU Job Eligibility: only approved/active/invoiced non-deleted jobs are eligible", () => {
  assert.equal(isJobEligibleForIou("APPROVED", null), true);
  assert.equal(isJobEligibleForIou("Active", null), true);
  assert.equal(isJobEligibleForIou("INVOICE_GENERATED", null), true);
  assert.equal(isJobEligibleForIou("INVOICED", null), true);

  assert.equal(isJobEligibleForIou("PENDING", null), false);
  assert.equal(isJobEligibleForIou("DRAFT", null), false);
  assert.equal(isJobEligibleForIou("REJECTED", null), false);
  assert.equal(isJobEligibleForIou("CANCELLED", null), false);
  assert.equal(isJobEligibleForIou("APPROVED", new Date()), false);
});

test("IOU Settlement Eligibility: blocks unissued, cancelled, rejected, or zero-issued IOUs", () => {
  assert.equal(isIouEligibleForSettlement("ISSUED", 50000, null), true);
  assert.equal(isIouEligibleForSettlement("PARTIALLY_SETTLED", 50000, null), true);
  assert.equal(isIouEligibleForSettlement("AWAITING_REIMBURSEMENT", 50000, null), true);

  assert.equal(isIouEligibleForSettlement("DRAFT", 50000, null), false);
  assert.equal(isIouEligibleForSettlement("SUBMITTED", 50000, null), false);
  assert.equal(isIouEligibleForSettlement("APPROVED", 50000, null), false);
  assert.equal(isIouEligibleForSettlement("REJECTED", 50000, null), false);
  assert.equal(isIouEligibleForSettlement("CANCELLED", 50000, null), false);
  assert.equal(isIouEligibleForSettlement("SETTLED", 50000, null), false);
  assert.equal(isIouEligibleForSettlement("ISSUED", 0, null), false);
  assert.equal(isIouEligibleForSettlement("ISSUED", 50000, new Date()), false);
});

test("IOU Workflow & Settlement Workflow Transitions enforce valid state machine", () => {
  assert.equal(canTransitionIouStatus("DRAFT", "SUBMITTED"), true);
  assert.equal(canTransitionIouStatus("DRAFT", "ISSUED"), false);
  assert.equal(canTransitionIouStatus("SUBMITTED", "APPROVED"), true);
  assert.equal(canTransitionIouStatus("SUBMITTED", "REJECTED"), true);
  assert.equal(canTransitionIouStatus("APPROVED", "ISSUED"), true);
  assert.equal(canTransitionIouStatus("APPROVED", "SETTLED"), false);
  assert.equal(canTransitionIouStatus("CANCELLED", "DRAFT"), false);

  assert.equal(canTransitionSettlementStatus("DRAFT", "SUBMITTED"), true);
  assert.equal(canTransitionSettlementStatus("DRAFT", "APPROVED"), false);
  assert.equal(canTransitionSettlementStatus("SUBMITTED", "APPROVED"), true);
  assert.equal(canTransitionSettlementStatus("SUBMITTED", "REJECTED"), true);
  assert.equal(canTransitionSettlementStatus("APPROVED", "CANCELLED"), true);
  assert.equal(canTransitionSettlementStatus("CANCELLED", "APPROVED"), false);
});

test("IOU Balance Case 1: Full spend matches issued advance cleanly", () => {
  const summary = computeIouFinancialSummary({
    amountIssued: 50000,
    settlements: [
      {
        status: "APPROVED",
        items: [
          { status: "ACTIVE", amount: 30000 },
          { status: "ACTIVE", amount: 20000 },
        ],
      },
    ],
  });

  assert.equal(summary.totalSettledAmount, 50000);
  assert.equal(summary.remainingBalance, 0);
  assert.equal(summary.reimbursementDue, 0);
  assert.equal(summary.derivedStatus, "SETTLED");
});

test("IOU Balance Case 2 & 3: Under-spend unreturned stays PARTIALLY_SETTLED, cash return closes to SETTLED", () => {
  // Case 3: Spent 42,000 out of 50,000, no return yet
  const unreturned = computeIouFinancialSummary({
    amountIssued: 50000,
    settlements: [{ status: "APPROVED", items: [{ status: "ACTIVE", amount: 42000 }] }],
  });
  assert.equal(unreturned.totalSettledAmount, 42000);
  assert.equal(unreturned.totalReturnedAmount, 0);
  assert.equal(unreturned.remainingBalance, 8000);
  assert.equal(unreturned.reimbursementDue, 0);
  assert.equal(unreturned.derivedStatus, "PARTIALLY_SETTLED");

  // Partial cash return 5,000 -> still 3,000 remaining
  const partialReturn = computeIouFinancialSummary({
    amountIssued: 50000,
    settlements: [{ status: "APPROVED", items: [{ status: "ACTIVE", amount: 42000 }] }],
    returns: [{ status: "RECORDED", amount: 5000 }],
  });
  assert.equal(partialReturn.remainingBalance, 3000);
  assert.equal(partialReturn.derivedStatus, "PARTIALLY_SETTLED");

  // Case 2: Full return 8,000 -> settled
  const fullReturn = computeIouFinancialSummary({
    amountIssued: 50000,
    settlements: [{ status: "APPROVED", items: [{ status: "ACTIVE", amount: 42000 }] }],
    returns: [
      { status: "RECORDED", amount: 5000 },
      { status: "RECORDED", amount: 3000 },
      { status: "CANCELLED", amount: 99999 }, // cancelled returns ignored
    ],
  });
  assert.equal(fullReturn.totalReturnedAmount, 8000);
  assert.equal(fullReturn.remainingBalance, 0);
  assert.equal(fullReturn.reimbursementDue, 0);
  assert.equal(fullReturn.derivedStatus, "SETTLED");
});

test("IOU Balance Case 4: Excess expense triggers AWAITING_REIMBURSEMENT until paid", () => {
  const beforeReimb = computeIouFinancialSummary({
    amountIssued: 50000,
    settlements: [
      {
        status: "APPROVED",
        items: [
          { status: "ACTIVE", amount: 40000 },
          { status: "ACTIVE", amount: 14500 },
        ],
      },
    ],
  });

  assert.equal(beforeReimb.totalSettledAmount, 54500);
  assert.equal(beforeReimb.remainingBalance, 0);
  assert.equal(beforeReimb.excessExpenseTotal, 4500);
  assert.equal(beforeReimb.reimbursementDue, 4500);
  assert.equal(beforeReimb.derivedStatus, "AWAITING_REIMBURSEMENT");

  // Approved but not yet PAID reimbursement still leaves due > 0
  const pendingReimb = computeIouFinancialSummary({
    amountIssued: 50000,
    settlements: [{ status: "APPROVED", items: [{ status: "ACTIVE", amount: 54500 }] }],
    reimbursements: [{ status: "APPROVED", amount: 4500 }],
  });
  assert.equal(pendingReimb.reimbursementDue, 4500);
  assert.equal(pendingReimb.derivedStatus, "AWAITING_REIMBURSEMENT");

  // PAID reimbursement closes to SETTLED
  const paidReimb = computeIouFinancialSummary({
    amountIssued: 50000,
    settlements: [{ status: "APPROVED", items: [{ status: "ACTIVE", amount: 54500 }] }],
    reimbursements: [{ status: "PAID", amount: 4500 }],
  });
  assert.equal(paidReimb.totalReimbursedAmount, 4500);
  assert.equal(paidReimb.reimbursementDue, 0);
  assert.equal(paidReimb.derivedStatus, "SETTLED");
});

test("IOU Financial Summary excludes DRAFT/SUBMITTED/REJECTED/CANCELLED settlements & prevents premature SETTLED", () => {
  const summary = computeIouFinancialSummary({
    amountIssued: 50000,
    settlements: [
      { status: "APPROVED", items: [{ status: "ACTIVE", amount: 50000 }] },
      { status: "SUBMITTED", items: [{ status: "ACTIVE", amount: 2500 }] }, // unresolved pending settlement!
      { status: "DRAFT", items: [{ status: "ACTIVE", amount: 1000 }] },
      { status: "REJECTED", items: [{ status: "ACTIVE", amount: 9000 }] },
      { status: "CANCELLED", items: [{ status: "ACTIVE", amount: 9000 }] },
      {
        status: "APPROVED",
        deletedAt: new Date().toISOString(),
        items: [{ status: "ACTIVE", amount: 5000 }],
      },
    ],
  });

  // Only non-deleted APPROVED contributes to totalSettledAmount
  assert.equal(summary.totalSettledAmount, 50000);
  assert.equal(summary.pendingSettlementAmount, 2500);
  assert.equal(summary.hasUnresolvedSettlement, true);
  // Cannot become SETTLED while a SUBMITTED/DRAFT settlement is unresolved
  assert.notEqual(summary.derivedStatus, "SETTLED");
  assert.equal(summary.derivedStatus, "PARTIALLY_SETTLED");
});

test("Decimal.js 2dp rounding avoids floating-point drift across multi-stage settlements", () => {
  const summary = computeIouFinancialSummary({
    amountIssued: 10000.55,
    settlements: [
      {
        status: "APPROVED",
        items: [
          { status: "ACTIVE", amount: "3333.33" },
          { status: "ACTIVE", amount: "6667.22" },
          { status: "CANCELLED", amount: "500.00" },
        ],
      },
    ],
  });
  assert.equal(summary.totalSettledAmount, 10000.55);
  assert.equal(summary.remainingBalance, 0);
  assert.equal(summary.derivedStatus, "SETTLED");

  const computedLine = computeSettlementLineAmount({
    quantity: 3,
    unitPrice: 10.335,
    amount: 0,
  });
  // ROUND_HALF_UP on 3 * 10.335 = 31.005 -> 31.01
  assert.equal(computedLine.toNumber(), 31.01);
});

test("Job Financial Analysis & P&L integration: prevents double-counting and preserves immutable quotation baseline", () => {
  const analysis = computeJobFinancialAnalysis({
    approvedJobRevenue: 200000,
    costItems: [
      {
        id: "item-1",
        categoryId: "cat-1",
        description: "Aluminum Extrusion Bar",
        unit: "pcs",
        quantity: 10,
        unitCost: 5000,
        totalCost: 50000,
        category: { name: "Aluminum Materials" },
      },
      {
        id: "item-2",
        categoryId: "cat-1",
        description: "Tempered Glass Sheet",
        unit: "sqft",
        quantity: 20,
        unitCost: 2000,
        totalCost: 40000,
        category: { name: "Glass" },
      },
    ],
    supplierInvoices: [
      {
        id: "inv-1",
        invoiceNumber: "SI-001",
        totalAmount: 38000,
        paidAmount: 38000,
        status: "PAID",
        items: [
          {
            id: "inv-it-1",
            jobCostItemId: "item-2",
            amount: 38000,
          },
        ],
      },
    ],
    additionalExpenses: [
      {
        id: "add-1",
        status: "ACTIVE",
        linkedSupplierInvoiceId: null,
        amount: 5000,
      },
    ],
    // Note: Only APPROVED settlements are included by API/DB queries before passing here
    // Suppose IOU-0001 issued LKR 50,000, settled LKR 42,000 (30,000 budgeted item-1 + 12,000 unbudgeted bolts), returned 8,000.
    // Neither LKR 50,000 advance nor LKR 8,000 cash return should appear as expense!
    iouSettlementExpenses: [
      {
        id: "iou-exp-1",
        jobCostItemId: "item-1",
        isUnbudgeted: false,
        componentName: "Aluminum Extrusion Bar",
        description: "Purchased 6 bars via petty advance",
        expenseDate: "2026-11-29T00:00:00.000Z",
        amount: 30000,
        settlementId: "set-1",
        settlement: {
          id: "set-1",
          settlementNumber: "IOU-SET-2026-0001",
          status: "APPROVED",
          iouId: "iou-1",
          iou: { id: "iou-1", iouNumber: "IOU-2026-0001" },
          employee: { name: "Kasun Perera" },
        },
      },
      {
        id: "iou-exp-2",
        jobCostItemId: null,
        isUnbudgeted: true,
        componentName: "Heavy Duty Anchor Bolts",
        expenseClassification: "Hardware & Fasteners",
        description: "Site wall mounting bolts not in BOQ",
        expenseDate: "2026-11-29T00:00:00.000Z",
        amount: 12000,
        settlementId: "set-1",
        settlement: {
          id: "set-1",
          settlementNumber: "IOU-SET-2026-0001",
          status: "APPROVED",
          iouId: "iou-1",
          iou: { id: "iou-1", iouNumber: "IOU-2026-0001" },
          employee: { name: "Kasun Perera" },
        },
      },
      // Non-approved / cancelled settlements must be filtered out automatically
      {
        id: "iou-exp-draft",
        jobCostItemId: "item-1",
        isUnbudgeted: false,
        componentName: "Should Be Excluded Draft",
        description: "Unapproved draft settlement",
        expenseDate: "2026-11-29T00:00:00.000Z",
        amount: 99999,
        settlementId: "set-draft",
        settlement: {
          id: "set-draft",
          settlementNumber: "IOU-SET-2026-0002",
          status: "SUBMITTED",
          iouId: "iou-1",
          iou: { id: "iou-1", iouNumber: "IOU-2026-0001" },
          employee: { name: "Kasun Perera" },
        },
      },
      {
        id: "iou-exp-cancelled",
        status: "CANCELLED",
        jobCostItemId: null,
        isUnbudgeted: true,
        componentName: "Should Be Excluded Cancelled",
        description: "Cancelled line item",
        expenseDate: "2026-11-29T00:00:00.000Z",
        amount: 55555,
        settlementId: "set-1",
        settlement: {
          id: "set-1",
          settlementNumber: "IOU-SET-2026-0001",
          status: "APPROVED",
          iouId: "iou-1",
          iou: { id: "iou-1", iouNumber: "IOU-2026-0001" },
          employee: { name: "Kasun Perera" },
        },
      },
    ],
  });

  // Original quotation baseline untouched
  assert.equal(analysis.overview.originalEstimatedJobCost, 90000);

  // Total Actual Cost = 38,000 (Supplier Inv) + 5,000 (Additional Exp) + 42,000 (Approved IOU Exp) = 85,000
  assert.equal(analysis.overview.totalSupplierCost, 38000);
  assert.equal(analysis.overview.additionalExpensesTotal, 5000);
  assert.equal(analysis.overview.iouExpensesTotal, 42000);
  assert.equal(analysis.overview.iouUnbudgetedTotal, 12000);
  assert.equal(analysis.overview.totalActualCost, 85000);

  // Gross Profit = 200,000 - 85,000 = 115,000 (Cost savings NOT added to profit)
  assert.equal(analysis.overview.grossProfit, 115000);

  // Comparison row for item-1 shows 30,000 actualIouCost against 50,000 original baseline
  const row1 = analysis.comparison.rows.find((r) => r.jobCostItemId === "item-1");
  assert.ok(row1);
  assert.equal(row1.originalJobCost, 50000);
  assert.equal(row1.actualIouCost, 30000);
  assert.equal(row1.totalItemActualCost, 30000);
  assert.equal(row1.costDifference, 20000); // under budget by 20,000

  // Unbudgeted items isolated without altering costItems rows
  assert.equal(analysis.comparison.rows.length, 2);
  assert.equal(analysis.comparison.unbudgetedIouItems.length, 1);
  assert.equal(analysis.comparison.unbudgetedIouItems[0].componentName, "Heavy Duty Anchor Bolts");
  assert.equal(analysis.comparison.totals.unbudgetedIouCost, 12000);
});

test("RBAC Module Registry & Role Permissions for ious and iouSettlements", () => {
  const modKeys = PERMISSION_MODULES.map((m) => m.key);
  assert.ok(modKeys.includes("ious"));
  assert.ok(modKeys.includes("iouSettlements"));

  const emp = DEFAULT_ROLE_PERMISSIONS.employee;
  const sup = DEFAULT_ROLE_PERMISSIONS.supervisor;
  const adm = DEFAULT_ROLE_PERMISSIONS.admin;

  // Employee: viewOwn + create + submit + attach, but no approve/reject/issue/return/reimbursement
  assert.equal(emp.ious?.viewOwn, true);
  assert.equal(hasPermission("employee", "ious", "viewOwn"), true);
  assert.equal(hasPermission("employee", "ious", "create"), true);
  assert.equal(hasPermission("employee", "ious", "approve"), false);
  assert.equal(hasPermission("employee", "ious", "issue"), false);
  assert.equal(hasPermission("employee", "ious", "recordReturn"), false);
  assert.equal(hasPermission("employee", "iouSettlements", "create"), true);
  assert.equal(hasPermission("employee", "iouSettlements", "uploadAttachment"), true);
  assert.equal(hasPermission("employee", "iouSettlements", "approve"), false);

  // Supervisor: can approve/reject/issue/recordReturn
  assert.equal(sup.ious?.approve, true);
  assert.equal(hasPermission("supervisor", "ious", "approve"), true);
  assert.equal(hasPermission("supervisor", "ious", "issue"), true);
  assert.equal(hasPermission("supervisor", "iouSettlements", "approve"), true);

  // Admin: full permissions
  assert.equal(adm.ious?.recordReimbursement, true);
  assert.equal(hasPermission("admin", "ious", "recordReimbursement"), true);
  assert.equal(hasPermission("admin", "iouSettlements", "deleteAttachment"), true);
});

test("Session permission helper blocks unauthenticated sessions and grants Super Admin", async () => {
  const noSession = await checkSessionPermission(null, "ious", "view");
  assert.equal(noSession, false);

  const adminOk = await checkSessionPermission(
    {
      userId: "u1",
      email: process.env.ADMIN_EMAIL || "admin@reflecterp.com",
      roles: ["admin"],
    },
    "ious",
    "approve"
  );
  assert.equal(adminOk, true);
});

test("Zod Validations enforce IOU & Settlement payload integrity", () => {
  assert.equal(
    iouCreateSchema.safeParse({
      jobId: "job-1",
      requestedById: "user-1",
      iouDate: "2026-11-29",
      amountRequested: -500,
      purpose: "Purchase electrical conduit",
    }).success,
    false
  );

  assert.equal(
    iouCreateSchema.safeParse({
      jobId: "job-1",
      requestedById: "user-1",
      iouDate: "2026-11-29",
      amountRequested: 25000,
      purpose: "Purchase electrical conduit",
      submitImmediately: true,
    }).success,
    true
  );

  assert.equal(
    iouWorkflowSchema.safeParse({
      action: "ISSUE",
      amountIssued: 25000,
    }).success,
    true
  );

  assert.equal(
    iouReturnSchema.safeParse({
      returnDate: "2026-11-29",
      amount: 0,
      paymentMethod: "Cash",
    }).success,
    false
  );

  assert.equal(
    iouReimbursementCreateSchema.safeParse({
      amount: 1500,
      paymentMethod: "Bank Transfer",
    }).success,
    true
  );

  assert.equal(
    iouSettlementCreateSchema.safeParse({
      iouId: "iou-1",
      settlementDate: "2026-11-29",
      items: [],
    }).success,
    false
  );
});

test("Attachment Server Validation enforces magic bytes, extension whitelist, size limits & filename sanitization", () => {
  // Valid PDF magic bytes (%PDF-)
  const validPdf = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj", "utf8");
  const pdfCheck = validateAttachmentBuffer(validPdf, "../../receipts/bill#1.pdf");
  assert.equal(pdfCheck.isValid, true);
  assert.equal(pdfCheck.mimeType, "application/pdf");
  assert.equal(pdfCheck.sanitizedName.includes(".."), false);
  assert.equal(pdfCheck.sanitizedName.includes("/"), false);

  // Valid PNG magic bytes
  const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const pngCheck = validateAttachmentBuffer(validPng, "photo.png");
  assert.equal(pngCheck.isValid, true);
  assert.equal(pngCheck.mimeType, "image/png");

  // Valid JPEG magic bytes
  const validJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  assert.equal(validateAttachmentBuffer(validJpg, "photo.jpg").isValid, true);

  // Valid WebP magic bytes (RIFF....WEBP)
  const validWebp = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  assert.equal(validateAttachmentBuffer(validWebp, "scan.webp").isValid, true);

  // Spoofed PDF containing HTML/JS script
  const spoofedPdf = Buffer.from("<script>alert(1)</script>", "utf8");
  const spoofResult = validateAttachmentBuffer(spoofedPdf, "invoice.pdf");
  assert.equal(spoofResult.isValid, false);

  // Disallowed extension (.exe / .html / .svg)
  assert.equal(validateAttachmentBuffer(Buffer.from("MZ9000"), "payload.exe").isValid, false);
  assert.equal(validateAttachmentBuffer(Buffer.from("<html></html>"), "page.html").isValid, false);

  // Empty buffer
  assert.equal(validateAttachmentBuffer(Buffer.alloc(0), "empty.pdf").isValid, false);

  // Oversized file > maxSizeBytes
  const oversized = Buffer.concat([validPdf, Buffer.alloc(2048)]);
  assert.equal(validateAttachmentBuffer(oversized, "big.pdf", 1024).isValid, false);
});

test("Individual Job Component Selection validation enforces ownership, non-empty & uniqueness", () => {
  const jobItems = [
    {
      id: "ci-mat-1",
      jobId: "job-1",
      categoryId: "cat-mat",
      itemNumber: 1,
      description: "Plywood",
      rcNrc: "RC",
      quantity: 10,
      rate: 2500,
      totalCost: 25000,
      category: { id: "cat-mat", name: "Materials" },
    },
    {
      id: "ci-mat-2",
      jobId: "job-1",
      categoryId: "cat-mat",
      itemNumber: 2,
      description: "Nails",
      rcNrc: "RC",
      quantity: 5,
      rate: 500,
      totalCost: 2500,
      category: { id: "cat-mat", name: "Materials" },
    },
    {
      id: "ci-elec-1",
      jobId: "job-1",
      categoryId: "cat-elec",
      itemNumber: 3,
      description: "Electrical Wires",
      rcNrc: "NRC",
      quantity: 100,
      rate: 150,
      totalCost: 15000,
      category: { id: "cat-elec", name: "Electrical" },
    },
  ];

  // Single component selection succeeds
  const single = validateSelectedJobComponentIds({
    selectedCostItemIds: ["ci-mat-1"],
    jobCostItems: jobItems,
  });
  assert.equal(single.valid, true);
  if (single.valid) {
    assert.equal(single.items.length, 1);
    assert.equal(single.totalEstimatedCost, 25000);
  }

  // Multi-category selection succeeds and preserves reference estimate sum
  const multiCat = validateSelectedJobComponentIds({
    selectedCostItemIds: ["ci-mat-1", "ci-elec-1"],
    jobCostItems: jobItems,
  });
  assert.equal(multiCat.valid, true);
  if (multiCat.valid) {
    assert.equal(multiCat.items.length, 2);
    assert.equal(multiCat.totalEstimatedCost, 40000);
  }

  // Empty selection blocked when Job has components
  const emptyBlocked = validateSelectedJobComponentIds({
    selectedCostItemIds: [],
    jobCostItems: jobItems,
  });
  assert.equal(emptyBlocked.valid, false);

  // Duplicate component IDs rejected
  const dupBlocked = validateSelectedJobComponentIds({
    selectedCostItemIds: ["ci-mat-1", "ci-mat-1"],
    jobCostItems: jobItems,
  });
  assert.equal(dupBlocked.valid, false);

  // Component belonging to another Job rejected
  const crossJobBlocked = validateSelectedJobComponentIds({
    selectedCostItemIds: ["ci-mat-1", "other-job-item-99"],
    jobCostItems: jobItems,
  });
  assert.equal(crossJobBlocked.valid, false);

  // Edge case: Job with zero quotation components allows empty selection
  const emptyJobAllowed = validateSelectedJobComponentIds({
    selectedCostItemIds: [],
    jobCostItems: [],
  });
  assert.equal(emptyJobAllowed.valid, true);
  if (emptyJobAllowed.valid) {
    assert.equal(emptyJobAllowed.items.length, 0);
    assert.equal(emptyJobAllowed.totalEstimatedCost, 0);
  }

  // Payload accepts custom requested amount regardless of reference estimated cost
  assert.equal(
    iouCreateSchema.safeParse({
      jobId: "job-1",
      requestedById: "user-1",
      iouDate: "2026-11-29",
      amountRequested: 18500, // custom amount < 40000 estimate
      purpose: "Partial advance for materials & wiring",
      selectedCostItemIds: ["ci-mat-1", "ci-elec-1"],
    }).success,
    true
  );
});
