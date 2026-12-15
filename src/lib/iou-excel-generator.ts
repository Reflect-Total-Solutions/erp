import * as XLSX from "xlsx";
import {
  EmployeeReimbursementPaymentItem,
  Iou,
  IouSettlement,
} from "@/types/admin";
import { roundFinancial } from "@/lib/financial";
import { getCompanyBranding, jsonToSheetWithCompanyHeader } from "@/lib/company-info";

/**
 * Builds an Excel (.xlsx) workbook for an individual IOU Request (header,
 * requested components, settlements, returns, and reimbursements) with the
 * centralized company address ("803, ONE GALLE FACE TOWER, COLOMBO 01").
 */
export function generateIouRequestWorkbook(iou: Iou): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const brand = getCompanyBranding();
  const meta = [
    `IOU Number: ${iou.iouNumber} | Status: ${iou.status}`,
    `Job: ${iou.jobCode || "—"} — ${iou.jobName || "—"} | Employee: ${iou.requestedByName || "—"}`,
  ];

  const summaryRows = [
    { Field: "IOU Number", Value: iou.iouNumber },
    { Field: "IOU Date", Value: iou.iouDate },
    { Field: "Job Code", Value: iou.jobCode || "—" },
    { Field: "Job Name", Value: iou.jobName || "—" },
    { Field: "Client", Value: iou.clientName || "—" },
    { Field: "Requested By / Employee", Value: iou.requestedByName || "—" },
    { Field: "Employee Email", Value: iou.requestedByEmail || "—" },
    { Field: "Purpose / Description", Value: iou.purpose },
    { Field: "Currency", Value: iou.currency || "LKR" },
    { Field: "Original Requested Amount", Value: roundFinancial(iou.amountRequested || 0, 2).toNumber() },
    { Field: "Approved Amount", Value: roundFinancial(iou.amountApproved || 0, 2).toNumber() },
    { Field: "Actual Advance Given (Issued)", Value: roundFinancial(iou.amountIssued || 0, 2).toNumber() },
    { Field: "Advance Override Reason", Value: iou.advanceOverrideReason || "—" },
    { Field: "Total Valid Settled Expenses", Value: roundFinancial(iou.totalSettledAmount || 0, 2).toNumber() },
    { Field: "Company Advance Utilized", Value: roundFinancial(iou.companyAdvanceUtilized || 0, 2).toNumber() },
    { Field: "Employee Personal Contribution", Value: roundFinancial(iou.employeePersonalContribution || 0, 2).toNumber() },
    { Field: "Total Cash Returned", Value: roundFinancial(iou.totalReturnedAmount || 0, 2).toNumber() },
    { Field: "Remaining Advance Balance", Value: roundFinancial(iou.remainingBalance || 0, 2).toNumber() },
    { Field: "Total Reimbursed Paid", Value: roundFinancial(iou.totalReimbursedAmount || 0, 2).toNumber() },
    { Field: "Reimbursement Due", Value: roundFinancial(iou.reimbursementDue || 0, 2).toNumber() },
    { Field: "Approved By", Value: iou.approvedByName || "—" },
    { Field: "Issued By", Value: iou.issuedByName || "—" },
  ];

  const wsSummary = jsonToSheetWithCompanyHeader(
    summaryRows,
    `${brand.nameUpper} — IOU ADVANCE VOUCHER`,
    meta
  );
  XLSX.utils.book_append_sheet(wb, wsSummary, "IOU Summary");

  const compRows = (iou.requestedComponents || []).map((rc, idx) => ({
    "#": idx + 1,
    Category: rc.categoryName,
    Component: rc.itemDescription,
    "RC/NRC": rc.rcNrc || "—",
    "Original Estimate (LKR)": roundFinancial(rc.estimatedTotalCost || 0, 2).toNumber(),
    "Requested IOU (LKR)": roundFinancial(rc.requestedAmount || 0, 2).toNumber(),
    "Approved IOU (LKR)": roundFinancial(rc.approvedAmount || 0, 2).toNumber(),
  }));
  const wsComps = jsonToSheetWithCompanyHeader(
    compRows.length > 0 ? compRows : [{ Info: "No component-level allocations recorded." }],
    "REQUESTED JOB COMPONENTS",
    meta
  );
  XLSX.utils.book_append_sheet(wb, wsComps, "Components");

  const settleRows = (iou.settlements || []).map((s) => ({
    "Settlement #": s.settlementNumber,
    Date: s.settlementDate,
    Status: s.status,
    "Total Expense (LKR)": roundFinancial(s.totalExpenseAmount || 0, 2).toNumber(),
    "Company Advance Used": roundFinancial(s.companyAdvanceUtilized || 0, 2).toNumber(),
    "Employee Personal": roundFinancial(s.employeePersonalContribution || 0, 2).toNumber(),
    "Reimbursement Paid": roundFinancial(s.reimbursementPaidAmount || 0, 2).toNumber(),
    "Reimbursement Payable": roundFinancial(s.employeeReimbursementPayable || 0, 2).toNumber(),
  }));
  const wsSettle = jsonToSheetWithCompanyHeader(
    settleRows.length > 0 ? settleRows : [{ Info: "No settlements submitted against this IOU." }],
    "IOU SETTLEMENTS",
    meta
  );
  XLSX.utils.book_append_sheet(wb, wsSettle, "Settlements");

  return wb;
}

/**
 * Builds an Excel (.xlsx) workbook for an IOU Settlement including payment-source
 * splits and Employee Reimbursement Payable summary with company header & address.
 */
export function generateIouSettlementWorkbook(s: IouSettlement): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const meta = [
    `Settlement: ${s.settlementNumber} | IOU: ${s.iouNumber || "—"} | Status: ${s.status}`,
    `Employee: ${s.employeeName || "—"} (${s.employeeCode || s.employeeId}) | Job: ${
      s.jobCode || "—"
    } — ${s.jobName || "—"}`,
  ];

  const summaryRows = [
    { Field: "Settlement Number", Value: s.settlementNumber },
    { Field: "Settlement Date", Value: s.settlementDate },
    { Field: "Status", Value: s.status },
    { Field: "IOU Reference", Value: s.iouNumber || "—" },
    { Field: "Job Code", Value: s.jobCode || "—" },
    { Field: "Job Name", Value: s.jobName || "—" },
    { Field: "Employee Name", Value: s.employeeName || "—" },
    { Field: "Employee ID / Code", Value: s.employeeCode || s.employeeId },
    { Field: "Original Requested Amount", Value: roundFinancial(s.iouRequestedAmount || 0, 2).toNumber() },
    { Field: "Approved IOU Amount", Value: roundFinancial(s.iouApprovedAmount || 0, 2).toNumber() },
    { Field: "Actual Advance Given", Value: roundFinancial(s.iouAmountIssued || 0, 2).toNumber() },
    { Field: "Total Actual Expenses (Submitted)", Value: roundFinancial(s.totalExpenseAmount || 0, 2).toNumber() },
    { Field: "Approved Expenses Total", Value: roundFinancial(s.approvedExpenseAmount ?? s.totalExpenseAmount ?? 0, 2).toNumber() },
    { Field: "Rejected Expenses Total", Value: roundFinancial(s.rejectedExpenseAmount ?? 0, 2).toNumber() },
    { Field: "Pending Expenses Total", Value: roundFinancial(s.pendingExpenseAmount ?? 0, 2).toNumber() },
    { Field: "Company Advance Utilized", Value: roundFinancial(s.companyAdvanceUtilized || 0, 2).toNumber() },
    { Field: "Employee Personal Contribution", Value: roundFinancial(s.employeePersonalContribution || 0, 2).toNumber() },
    { Field: "Already Reimbursed", Value: roundFinancial(s.reimbursementPaidAmount || 0, 2).toNumber() },
    { Field: "Employee Reimbursement Payable", Value: roundFinancial(s.employeeReimbursementPayable || 0, 2).toNumber() },
    { Field: "Reimbursement Status", Value: s.reimbursementStatus || "NONE" },
    { Field: "Unused Company Advance", Value: roundFinancial(s.unusedCompanyAdvance || 0, 2).toNumber() },
  ];
  const wsSummary = jsonToSheetWithCompanyHeader(
    summaryRows,
    "IOU SETTLEMENT & EMPLOYEE REIMBURSEMENT STATEMENT",
    meta
  );
  XLSX.utils.book_append_sheet(wb, wsSummary, "Settlement Summary");

  const lineRows = (s.items || []).map((it, idx) => ({
    "#": it.rowNumber || idx + 1,
    Date: it.expenseDate,
    Component: it.componentName,
    Type: it.isUnbudgeted ? "Unbudgeted / Additional" : "Existing Job Component",
    Description: it.description,
    "Vendor / Shop": it.vendorName || "—",
    "Receipt #": it.receiptNumber || "—",
    "Payment Source": it.paymentSource || "COMPANY_ADVANCE",
    "Company Advance (LKR)": roundFinancial(it.companyAdvanceAmount ?? it.amount ?? 0, 2).toNumber(),
    "Personal Money (LKR)": roundFinancial(it.personalMoneyAmount ?? 0, 2).toNumber(),
    "Total Amount (LKR)": roundFinancial(it.amount || 0, 2).toNumber(),
    "Approval Status": it.approvalStatus || "PENDING",
    "Approver Comment": it.approverComment || "—",
    Status: it.status,
  }));
  const wsLines = jsonToSheetWithCompanyHeader(
    lineRows.length > 0 ? lineRows : [{ Info: "No expense lines." }],
    "EXPENSE LINES & PAYMENT SOURCES",
    meta
  );
  XLSX.utils.book_append_sheet(wb, wsLines, "Expense Lines");

  const payRows = (s.employeeReimbursementPayments || []).map((p: EmployeeReimbursementPaymentItem) => ({
    "Payment #": p.paymentNumber,
    "Payment Date": p.paymentDate,
    Employee: p.employeeName || s.employeeName || "—",
    "Employee ID": p.employeeCode || s.employeeCode || p.employeeId,
    Method: p.paymentMethod,
    Reference: p.referenceNumber || "—",
    "Amount (LKR)": roundFinancial(p.amount || 0, 2).toNumber(),
    Status: p.status,
    "Reversal Reason": p.reversalReason || "—",
  }));
  const wsPay = jsonToSheetWithCompanyHeader(
    payRows.length > 0 ? payRows : [{ Info: "No reimbursement payments recorded yet." }],
    "EMPLOYEE REIMBURSEMENT PAYMENTS",
    meta
  );
  XLSX.utils.book_append_sheet(wb, wsPay, "Reimbursement Payments");

  if ((s.employeeReimbursements || []).length > 0) {
    const autoRows = (s.employeeReimbursements || []).map((er) => ({
      "Reimbursement #": er.reimbursementNumber,
      "Employee Name": er.employeeName || s.employeeName || "—",
      "Job Number": er.jobCode || s.jobCode || "—",
      "Job Name": er.jobName || s.jobName || "—",
      Component: er.componentName,
      "Original Component (LKR)": roundFinancial(er.originalComponentAmount || 0, 2).toNumber(),
      "Requested IOU (LKR)": roundFinancial(er.requestedIouAmount || 0, 2).toNumber(),
      "Approved IOU (LKR)": roundFinancial(er.approvedIouAmount || 0, 2).toNumber(),
      "Actual Fund Issued (LKR)": roundFinancial(er.actualFundIssued || 0, 2).toNumber(),
      "Actual Expense (LKR)": roundFinancial(er.actualSettlementExpense || 0, 2).toNumber(),
      "Personal Contribution (LKR)": roundFinancial(
        er.employeePersonalContribution ?? er.reimbursementAmount ?? 0,
        2
      ).toNumber(),
      "Reimbursement (LKR)": roundFinancial(er.reimbursementAmount || 0, 2).toNumber(),
      "Paid (LKR)": roundFinancial(er.paidAmount || 0, 2).toNumber(),
      "Outstanding (LKR)": roundFinancial(er.outstandingBalance || 0, 2).toNumber(),
      "Approval Date": er.settlementApprovalDate?.slice(0, 10) || "—",
      "Payment Status": er.paymentStatus,
    }));
    const wsAuto = jsonToSheetWithCompanyHeader(
      autoRows,
      "AUTO-GENERATED EMPLOYEE REIMBURSEMENTS",
      meta
    );
    XLSX.utils.book_append_sheet(wb, wsAuto, "Auto Reimbursements");
  }

  return wb;
}
