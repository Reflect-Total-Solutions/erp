import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import {
  COMPANY_ADDRESS,
  COMPANY_NAME_UPPER,
  resolveCompanyAddress,
  jsonToSheetWithCompanyHeader,
} from "../src/lib/company-info";
import { generatePurchaseOrderWorkbook, generatePoReportCsv } from "../src/lib/po-excel-generator";
import { generateProcessedQuotationWorkbook } from "../src/lib/excel-generator";
import {
  generateIouRequestWorkbook,
  generateIouSettlementWorkbook,
} from "../src/lib/iou-excel-generator";
import { extractLockablePoCostItemIds } from "../src/lib/po-helpers";
import {
  computeIouFinancialSummary,
  computeSettlementReimbursementSummary,
  normalizeExpensePaymentSourceAllocation,
} from "../src/lib/iou-calculations";
import { computeJobFinancialAnalysis } from "../src/lib/job-financial-analysis";
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_MODULES } from "../src/lib/permissions";
import { iouSettlementLineInputSchema } from "../src/lib/validations/iou";
import { serializeIouSettlement } from "../src/lib/iou-helpers";
import {
  buildIouSelect,
  buildIouSettlementItemSelect,
  buildIouSettlementSelect,
  sanitizeIouItemWriteData,
  sanitizeIouWriteData,
  sanitizeSettlementWriteData,
} from "../src/lib/db-schema-compat";

test("Company Address: centralized config enforces 803, ONE GALLE FACE TOWER, COLOMBO 01", () => {
  assert.equal(COMPANY_ADDRESS, "803, ONE GALLE FACE TOWER, COLOMBO 01");
  assert.equal(
    resolveCompanyAddress("13/2, Sri Dharmapala MW, Mount Lavinia, Sri Lanka."),
    COMPANY_ADDRESS
  );
  assert.equal(resolveCompanyAddress(null), COMPANY_ADDRESS);
  assert.equal(resolveCompanyAddress("Colombo, Sri Lanka"), COMPANY_ADDRESS);
});

test("Excel & CSV generators embed company name and 803, ONE GALLE FACE TOWER, COLOMBO 01 header", () => {
  const poWb = generatePurchaseOrderWorkbook(
    {
      id: "po_1",
      poNumber: "RTS/PO-26/27-01",
      jobId: "j_1",
      supplierId: "s_1",
      poDate: "2026-12-10",
      deliverToName: "Reflect",
      deliverToAddress: COMPANY_ADDRESS,
      status: "APPROVED",
      approvalStatus: "APPROVED",
      subTotal: 1000,
      discountAmount: 0,
      totalAfterDiscount: 1000,
      applySscl: false,
      ssclRate: 0,
      ssclAmount: 0,
      totalWithSscl: 1000,
      applyVat: false,
      vatRate: 0,
      vatAmount: 0,
      grandTotal: 1000,
      currency: "LKR",
      hasDepartmentAllocation: false,
      budgetOverrideApproved: false,
      items: [
        {
          id: "i_1",
          purchaseOrderId: "po_1",
          rowNumber: 1,
          particular: "Steel Pipe",
          quantity: 2,
          measure: "Nos",
          unitCost: 500,
          totalAmount: 1000,
          invoicedQuantity: 0,
          invoicedAmount: 0,
          isAdditionalItem: false,
        },
      ],
      createdAt: "2026-12-10",
      updatedAt: "2026-12-10",
    },
    null
  );
  const poSheetText = JSON.stringify(XLSX.utils.sheet_to_json(poWb.Sheets["PURCHASE ORDER"], { header: 1 }));
  assert.ok(poSheetText.includes(COMPANY_ADDRESS));

  const poCsv = generatePoReportCsv([], true);
  assert.ok(poCsv.includes(COMPANY_NAME_UPPER));
  assert.ok(poCsv.includes(COMPANY_ADDRESS));

  const quotWb = generateProcessedQuotationWorkbook({
    id: "j_1",
    jobCode: "JOB-001",
    name: "Test Event",
    date: "2026-12-10",
    totalCost: 5000,
    grandTotal: 5125,
    status: "APPROVED",
    supplierIds: [],
    createdAt: "2026-12-10",
  } as any);
  const quotText = JSON.stringify(XLSX.utils.sheet_to_json(quotWb.Sheets["Quotation Costing"], { header: 1 }));
  assert.ok(quotText.includes(COMPANY_ADDRESS));

  const iouWb = generateIouRequestWorkbook({
    id: "iou_1",
    iouNumber: "IOU-2026-0001",
    jobId: "j_1",
    jobCode: "JOB-001",
    requestedById: "u_1",
    requestedByName: "Emp A",
    iouDate: "2026-12-10",
    purpose: "Site materials",
    currency: "LKR",
    amountRequested: 17000,
    amountApproved: 17000,
    amountIssued: 80000,
    totalSettledAmount: 83000,
    totalReturnedAmount: 0,
    totalReimbursedAmount: 0,
    remainingBalance: 0,
    reimbursementDue: 3000,
    status: "AWAITING_REIMBURSEMENT",
    createdAt: "2026-12-10",
    updatedAt: "2026-12-10",
  });
  const iouText = JSON.stringify(XLSX.utils.sheet_to_json(iouWb.Sheets["IOU Summary"], { header: 1 }));
  assert.ok(iouText.includes(COMPANY_ADDRESS));

  const setWb = generateIouSettlementWorkbook({
    id: "set_1",
    settlementNumber: "SET-2026-0001",
    iouId: "iou_1",
    iouNumber: "IOU-2026-0001",
    jobId: "j_1",
    jobCode: "JOB-001",
    employeeId: "u_1",
    employeeName: "Emp A",
    settlementDate: "2026-12-10",
    status: "APPROVED",
    totalExpenseAmount: 83000,
    companyAdvanceUtilized: 80000,
    employeePersonalContribution: 3000,
    reimbursementPaidAmount: 0,
    employeeReimbursementPayable: 3000,
    reimbursementStatus: "PENDING",
    createdAt: "2026-12-10",
    updatedAt: "2026-12-10",
  });
  const setText = JSON.stringify(XLSX.utils.sheet_to_json(setWb.Sheets["Settlement Summary"], { header: 1 }));
  assert.ok(setText.includes(COMPANY_ADDRESS));

  const customSheet = jsonToSheetWithCompanyHeader([{ Metric: "Net", Value: 100 }], "TEST REPORT");
  const customText = JSON.stringify(XLSX.utils.sheet_to_json(customSheet, { header: 1 }));
  assert.ok(customText.includes(COMPANY_ADDRESS));
});

test("PO Trace helper extracts deterministic unique non-additional cost item IDs", () => {
  const ids = extractLockablePoCostItemIds([
    { jobCostItemId: "ci_b", isAdditionalItem: false },
    { jobCostItemId: "ci_a", isAdditionalItem: false },
    { jobCostItemId: "ci_b", isAdditionalItem: false },
    { jobCostItemId: "ci_c", isAdditionalItem: true },
    { jobCostItemId: null, isAdditionalItem: false },
  ]);
  assert.deepEqual(ids, ["ci_a", "ci_b"]);
});

test("IOU Settlement payment-source split validation enforces exact equality with Decimal precision", () => {
  const advOnly = normalizeExpensePaymentSourceAllocation({
    amount: 5000,
    paymentSource: "COMPANY_ADVANCE",
  });
  assert.equal(advOnly.valid, true);
  assert.equal(advOnly.companyAdvanceAmount.toNumber(), 5000);
  assert.equal(advOnly.personalMoneyAmount.toNumber(), 0);

  const persOnly = normalizeExpensePaymentSourceAllocation({
    amount: 3000,
    paymentSource: "EMPLOYEE_PERSONAL",
  });
  assert.equal(persOnly.valid, true);
  assert.equal(persOnly.companyAdvanceAmount.toNumber(), 0);
  assert.equal(persOnly.personalMoneyAmount.toNumber(), 3000);

  const validSplit = normalizeExpensePaymentSourceAllocation({
    amount: 83000,
    paymentSource: "SPLIT",
    companyAdvanceAmount: 80000,
    personalMoneyAmount: 3000,
  });
  assert.equal(validSplit.valid, true);
  assert.equal(validSplit.companyAdvanceAmount.toNumber(), 80000);
  assert.equal(validSplit.personalMoneyAmount.toNumber(), 3000);

  const mismatchSplit = normalizeExpensePaymentSourceAllocation({
    amount: 83000,
    paymentSource: "SPLIT",
    companyAdvanceAmount: 80000,
    personalMoneyAmount: 2000,
  });
  assert.equal(mismatchSplit.valid, false);
});

test("IOU Settlement Scenario: Requested 17,000, Advance 80,000, Actual Expenses 83,000 (80,000 adv + 3,000 personal) & Partial Payments", () => {
  const items = [
    {
      status: "ACTIVE",
      amount: 83000,
      paymentSource: "SPLIT",
      companyAdvanceAmount: 80000,
      personalMoneyAmount: 3000,
    },
  ];

  const unpaid = computeSettlementReimbursementSummary({
    iouAmountIssued: 80000,
    items,
    employeeReimbursementPayments: [],
  });
  assert.equal(unpaid.totalExpenseAmount, 83000);
  assert.equal(unpaid.companyAdvanceUtilized, 80000);
  assert.equal(unpaid.employeePersonalContribution, 3000);
  assert.equal(unpaid.unusedCompanyAdvance, 0);
  assert.equal(unpaid.employeeReimbursementPayable, 3000);
  assert.equal(unpaid.reimbursementStatus, "PENDING");

  const partialPaid = computeSettlementReimbursementSummary({
    iouAmountIssued: 80000,
    items,
    employeeReimbursementPayments: [{ status: "ACTIVE", amount: 1000 }],
  });
  assert.equal(partialPaid.reimbursementPaidAmount, 1000);
  assert.equal(partialPaid.employeeReimbursementPayable, 2000);
  assert.equal(partialPaid.reimbursementStatus, "PARTIALLY_PAID");

  const fullyPaid = computeSettlementReimbursementSummary({
    iouAmountIssued: 80000,
    items,
    employeeReimbursementPayments: [
      { status: "ACTIVE", amount: 1000 },
      { status: "ACTIVE", amount: 2000 },
    ],
  });
  assert.equal(fullyPaid.reimbursementPaidAmount, 3000);
  assert.equal(fullyPaid.employeeReimbursementPayable, 0);
  assert.equal(fullyPaid.reimbursementStatus, "PAID");

  // Unused advance rule: if employee holds 80,000 advance, uses 40,000 advance and 10,000 personal -> 40,000 unused & 10,000 personal payable
  const splitUnused = computeSettlementReimbursementSummary({
    iouAmountIssued: 80000,
    items: [
      {
        status: "ACTIVE",
        amount: 50000,
        paymentSource: "SPLIT",
        companyAdvanceAmount: 40000,
        personalMoneyAmount: 10000,
      },
    ],
    employeeReimbursementPayments: [],
  });
  assert.equal(splitUnused.companyAdvanceUtilized, 40000);
  assert.equal(splitUnused.employeePersonalContribution, 10000);
  assert.equal(splitUnused.unusedCompanyAdvance, 40000);
  assert.equal(splitUnused.employeeReimbursementPayable, 10000);
});

test("IOU Financial Summary + P&L Invariant: Personal contribution is counted once via settlement, never double-counted on reimbursement payout", () => {
  const iouSummaryBeforePay = computeIouFinancialSummary({
    amountIssued: 80000,
    settlements: [
      {
        status: "APPROVED",
        items: [
          {
            status: "ACTIVE",
            amount: 83000,
            paymentSource: "SPLIT",
            companyAdvanceAmount: 80000,
            personalMoneyAmount: 3000,
          },
        ],
      },
    ],
    employeeReimbursementPayments: [],
  });
  assert.equal(iouSummaryBeforePay.companyAdvanceUtilized, 80000);
  assert.equal(iouSummaryBeforePay.employeePersonalContribution, 3000);
  assert.equal(iouSummaryBeforePay.reimbursementDue, 3000);
  assert.equal(iouSummaryBeforePay.derivedStatus, "AWAITING_REIMBURSEMENT");

  const iouSummaryAfterPay = computeIouFinancialSummary({
    amountIssued: 80000,
    settlements: [
      {
        status: "APPROVED",
        items: [
          {
            status: "ACTIVE",
            amount: 83000,
            paymentSource: "SPLIT",
            companyAdvanceAmount: 80000,
            personalMoneyAmount: 3000,
          },
        ],
      },
    ],
    employeeReimbursementPayments: [{ status: "ACTIVE", amount: 3000 }],
  });
  assert.equal(iouSummaryAfterPay.totalSettledAmount, 83000);
  assert.equal(iouSummaryAfterPay.totalReimbursedAmount, 3000);
  assert.equal(iouSummaryAfterPay.reimbursementDue, 0);
  assert.equal(iouSummaryAfterPay.derivedStatus, "SETTLED");

  // Job P&L counts only the LKR 83,000 settlement expense (reimbursement payout NEVER adds a 2nd LKR 3,000 expense)
  const jobFin = computeJobFinancialAnalysis({
    approvedJobRevenue: 120000,
    iouSettlementExpenses: [
      {
        id: "line_1",
        status: "ACTIVE",
        isUnbudgeted: true,
        componentName: "Additional Event Gear",
        amount: 83000,
        settlement: { id: "set_1", settlementNumber: "SET-1", status: "APPROVED" },
      },
    ],
  });
  assert.equal(jobFin.overview.totalActualCost, 83000);
  assert.equal(jobFin.overview.grossProfit, 37000);
});

test("RBAC & Zod Schemas: new permissions and payment source fields are registered consistently", () => {
  const poMod = PERMISSION_MODULES.find((m) => m.key === "purchaseOrders");
  const iouMod = PERMISSION_MODULES.find((m) => m.key === "ious");
  const setMod = PERMISSION_MODULES.find((m) => m.key === "iouSettlements");

  assert.ok(poMod?.actions.some((a) => a.key === "viewComponentAvailability"));
  assert.ok(iouMod?.actions.some((a) => a.key === "overrideAdvanceAmount"));
  assert.ok(setMod?.actions.some((a) => a.key === "recordPersonalContribution"));
  assert.ok(setMod?.actions.some((a) => a.key === "viewReimbursements"));
  assert.ok(setMod?.actions.some((a) => a.key === "recordReimbursement"));
  assert.ok(setMod?.actions.some((a) => a.key === "reverseReimbursement"));

  assert.equal(DEFAULT_ROLE_PERMISSIONS.admin.iouSettlements?.reverseReimbursement, true);
  assert.equal(DEFAULT_ROLE_PERMISSIONS.employee.iouSettlements?.recordReimbursement, false);

  const parsedLine = iouSettlementLineInputSchema.safeParse({
    expenseDate: "2026-12-10",
    isUnbudgeted: true,
    componentName: "Fasteners",
    description: "Emergency screws",
    amount: 3000,
    paymentSource: "EMPLOYEE_PERSONAL",
    companyAdvanceAmount: 0,
    personalMoneyAmount: 3000,
  });
  assert.equal(parsedLine.success, true);
});

test("Schema compatibility builders strip un-migrated columns/relations when live DB lacks 20261210120000", () => {
  const legacyCaps = {
    hasIouExt: false,
    hasSettlementExt: false,
    hasItemPaymentSource: false,
    hasPoComponentLocks: false,
    hasEmployeeReimbursementPayments: false,
  };
  const iouSel = buildIouSelect(legacyCaps, { employeeReimbursementPayments: true });
  assert.equal("advanceOverrideReason" in iouSel, false);
  assert.equal("companyAdvanceUtilized" in iouSel, false);
  assert.equal("employeePersonalContribution" in iouSel, false);
  assert.equal("employeeReimbursementPayments" in iouSel, false);
  assert.equal(iouSel.iouNumber, true);

  const setSel = buildIouSettlementSelect(legacyCaps, { employeeReimbursementPayments: true });
  assert.equal("employeeReimbursementPayable" in setSel, false);
  assert.equal("reimbursementStatus" in setSel, false);
  assert.equal("employeeReimbursementPayments" in setSel, false);
  assert.equal(setSel.settlementNumber, true);

  const itemSel = buildIouSettlementItemSelect(legacyCaps);
  assert.equal("paymentSource" in itemSel, false);
  assert.equal("personalMoneyAmount" in itemSel, false);
  assert.equal(itemSel.amount, true);

  const cleanIouWrite = sanitizeIouWriteData(
    { status: "ISSUED", advanceOverrideReason: "Emergency", companyAdvanceUtilized: "10.00" },
    legacyCaps
  );
  assert.equal("advanceOverrideReason" in cleanIouWrite, false);
  assert.equal("companyAdvanceUtilized" in cleanIouWrite, false);
  assert.equal(cleanIouWrite.status, "ISSUED");

  const cleanSetWrite = sanitizeSettlementWriteData(
    { totalExpenseAmount: "500.00", employeeReimbursementPayable: "100.00" },
    legacyCaps
  );
  assert.equal("employeeReimbursementPayable" in cleanSetWrite, false);
  assert.equal(cleanSetWrite.totalExpenseAmount, "500.00");

  const cleanItemWrite = sanitizeIouItemWriteData(
    { amount: "500.00", paymentSource: "EMPLOYEE_PERSONAL", personalMoneyAmount: "500.00" },
    legacyCaps
  );
  assert.equal("paymentSource" in cleanItemWrite, false);
  assert.equal("personalMoneyAmount" in cleanItemWrite, false);
  assert.equal(cleanItemWrite.amount, "500.00");
});

test("Employee reimbursement payable only becomes active when IOU Settlement status is APPROVED", () => {
  const baseRow = {
    id: "set_1",
    settlementNumber: "IOU-SET-2026-0001",
    iouId: "iou_1",
    iou: { iouNumber: "IOU-2026-0001", amountIssued: 80000 },
    jobId: "job_1",
    job: { jobCode: "JOB-001", name: "Test Job" },
    employeeId: "emp_1",
    employee: { id: "emp_1", name: "Employee A", email: "a@test.com" },
    settlementDate: "2026-12-10T00:00:00.000Z",
    totalExpenseAmount: 83000,
    items: [
      {
        id: "it_1",
        status: "ACTIVE",
        amount: 83000,
        paymentSource: "SPLIT",
        companyAdvanceAmount: 80000,
        personalMoneyAmount: 3000,
      },
    ],
    employeeReimbursementPayments: [],
  };

  for (const nonApprovedStatus of ["DRAFT", "SUBMITTED", "REJECTED", "CANCELLED"]) {
    const res = serializeIouSettlement({ ...baseRow, status: nonApprovedStatus });
    assert.equal(res.employeePersonalContribution, 3000);
    assert.equal(res.employeeReimbursementPayable, 0);
    assert.equal(res.reimbursementStatus, "NONE");
  }

  const approvedRes = serializeIouSettlement({ ...baseRow, status: "APPROVED" });
  assert.equal(approvedRes.employeePersonalContribution, 3000);
  assert.equal(approvedRes.employeeReimbursementPayable, 3000);
  assert.equal(approvedRes.reimbursementStatus, "PENDING");
});
