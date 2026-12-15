"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import * as XLSX from "xlsx";
import {
  CreditCard,
  Download,
  FileSpreadsheet,
  History,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { StatusBadge } from "@/components/admin/ui/badge";
import { CompanyPrintHeader } from "@/components/admin/ui/company-print-header";
import { Pagination } from "@/components/admin/ui/pagination";
import { SearchField } from "@/components/admin/ui/search-field";
import { FilterSelect } from "@/components/admin/ui/filter-controls";
import { Modal } from "@/components/admin/ui/modal";
import { TableSkeleton } from "@/components/ui/loading/table-skeleton";
import { formatCurrency } from "@/lib/financial";
import { IOU_PAYMENT_METHODS } from "@/lib/iou-calculations";
import { jsonToSheetWithCompanyHeader } from "@/lib/company-info";
import { EmployeeReimbursementRecord } from "@/types/admin";

interface ReimbSummary {
  totalRecords?: number;
  totalPersonalContribution: number;
  totalAlreadyPaid: number;
  totalOutstandingReimbursements: number;
  pendingCount: number;
  partiallyPaidCount: number;
  paidCount: number;
}

interface EmployeeFilterSummary {
  id: string;
  name: string;
  employeeCode: string;
  totalAmount: number;
  outstandingAmount: number;
  count: number;
}

const EMPTY_SUMMARY: ReimbSummary = {
  totalRecords: 0,
  totalPersonalContribution: 0,
  totalAlreadyPaid: 0,
  totalOutstandingReimbursements: 0,
  pendingCount: 0,
  partiallyPaidCount: 0,
  paidCount: 0,
};

function mapLegacySettlementToRecord(r: any): EmployeeReimbursementRecord {
  const paid = Number(r.reimbursementPaidAmount || 0);
  const out = Number(r.employeeReimbursementPayable || 0);
  const total = Number(r.employeePersonalContribution || 0);
  return {
    id: r.id,
    reimbursementNumber: r.settlementNumber,
    settlementId: r.id,
    settlementNumber: r.settlementNumber,
    iouId: r.iouId,
    iouNumber: r.iouNumber || null,
    jobId: r.jobId,
    jobCode: r.jobCode || "NO-CODE",
    jobName: r.jobName || "",
    clientName: r.clientName || null,
    componentName:
      (r.items || []).map((i: any) => i.componentName).filter(Boolean).join(", ") || "Settlement",
    employeeId: r.employeeId,
    employeeCode: r.employeeCode || r.employeeId,
    employeeName: r.employeeName || "Employee",
    employeeEmail: r.employeeEmail || null,
    originalComponentAmount: 0,
    requestedIouAmount: Number(r.iouRequestedAmount || 0),
    approvedIouAmount: Number(r.iouApprovedAmount || 0),
    actualFundIssued: Number(r.iouAmountIssued || 0),
    actualSettlementExpense: Number(r.totalExpenseAmount || 0),
    employeePersonalContribution: total,
    reimbursementAmount: total,
    paidAmount: paid,
    outstandingBalance: out,
    paymentStatus: r.reimbursementStatus || "PENDING",
    settlementApprovalDate: r.approvedAt || r.settlementDate || "",
    payments: r.employeeReimbursementPayments || [],
    createdAt: r.createdAt || "",
  };
}

export function EmployeeReimbursementsView() {
  const { can, jobs, showToast, currentRole } = useAdminData();

  const canView =
    can("iouSettlements", "viewReimbursements") ||
    can("iouSettlements", "view") ||
    can("iouSettlements", "recordReimbursement");
  const canRecord =
    can("iouSettlements", "recordReimbursement") || can("ious", "recordReimbursement");
  const canReverse = can("iouSettlements", "reverseReimbursement");

  const [mode, setMode] = useState<"records" | "legacy_settlements">("records");
  const [rows, setRows] = useState<EmployeeReimbursementRecord[]>([]);
  const [employees, setEmployees] = useState<EmployeeFilterSummary[]>([]);
  const [summary, setSummary] = useState<ReimbSummary>(EMPTY_SUMMARY);
  const [isLoading, setIsLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  const [search, setSearch] = useState("");
  const [jobId, setJobId] = useState("all");
  const [employeeIdFilter, setEmployeeIdFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  // Payment History Modal
  const [historyTarget, setHistoryTarget] = useState<EmployeeReimbursementRecord | null>(null);
  const [reversingPaymentId, setReversingPaymentId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [busyReverse, setBusyReverse] = useState(false);

  // Quick Record Payment Modal
  const [payTarget, setPayTarget] = useState<EmployeeReimbursementRecord | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [payMethod, setPayMethod] = useState("Bank Transfer");
  const [payRef, setPayRef] = useState("");
  const [payNotes, setPayNotes] = useState("");
  const [payFile, setPayFile] = useState<File | null>(null);
  const [busyPay, setBusyPay] = useState(false);

  const fetchData = useCallback(async () => {
    if (!canView) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set("search", search.trim());
      if (jobId !== "all") qs.set("jobId", jobId);
      if (employeeIdFilter !== "all") qs.set("employeeId", employeeIdFilter);
      if (statusFilter !== "ALL") qs.set("paymentStatus", statusFilter);
      if (dateFrom) qs.set("dateFrom", dateFrom);
      if (dateTo) qs.set("dateTo", dateTo);
      qs.set("page", String(page));
      qs.set("limit", String(pageSize));

      const res = await fetch(`/api/employee-reimbursements?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to load employee reimbursements.");
      }
      const nextMode = json.mode === "legacy_settlements" ? "legacy_settlements" : "records";
      setMode(nextMode);
      const rawData = Array.isArray(json.data) ? json.data : [];
      const normalizedRows: EmployeeReimbursementRecord[] =
        nextMode === "legacy_settlements"
          ? rawData.map(mapLegacySettlementToRecord)
          : rawData;
      setRows(normalizedRows);
      setEmployees(Array.isArray(json.employees) ? json.employees : []);
      setSummary(json.summary || EMPTY_SUMMARY);
      setTotalItems(json.pagination?.totalItems || 0);
      setTotalPages(json.pagination?.totalPages || 1);

      setHistoryTarget((prev) =>
        prev ? normalizedRows.find((r) => r.id === prev.id) || prev : null
      );
    } catch (err: any) {
      showToast("Load Failed", err?.message || "Could not load reimbursements.", "error");
    } finally {
      setIsLoading(false);
    }
  }, [
    canView,
    search,
    jobId,
    employeeIdFilter,
    statusFilter,
    dateFrom,
    dateTo,
    page,
    pageSize,
    showToast,
  ]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchData();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchData, refreshTick]);

  const handleRecordPayment = async () => {
    if (!payTarget || busyPay) return;
    const amt = Number(payAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast("Validation", "Payment amount must be greater than 0.00.", "error");
      return;
    }
    setBusyPay(true);
    try {
      const targetIdPayload =
        mode === "records"
          ? { employeeReimbursementId: payTarget.id, settlementId: payTarget.settlementId }
          : { settlementId: payTarget.settlementId };

      let res: Response;
      if (payFile) {
        const fd = new FormData();
        if (targetIdPayload.employeeReimbursementId) {
          fd.append("employeeReimbursementId", targetIdPayload.employeeReimbursementId);
        }
        fd.append("settlementId", targetIdPayload.settlementId);
        fd.append("paymentDate", payDate);
        fd.append("amount", String(amt));
        fd.append("paymentMethod", payMethod);
        if (payRef.trim()) fd.append("referenceNumber", payRef.trim());
        if (payNotes.trim()) fd.append("notes", payNotes.trim());
        fd.append("receipt", payFile);
        res = await fetch("/api/employee-reimbursements", { method: "POST", body: fd });
      } else {
        res = await fetch("/api/employee-reimbursements", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...targetIdPayload,
            paymentDate: payDate,
            amount: amt,
            paymentMethod: payMethod,
            referenceNumber: payRef.trim() || null,
            notes: payNotes.trim() || null,
          }),
        });
      }
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to record payment.");
      }
      showToast("Payment Recorded", json.message, "success");
      setPayTarget(null);
      setPayFile(null);
      setRefreshTick((n) => n + 1);
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to record reimbursement payment.", "error");
    } finally {
      setBusyPay(false);
    }
  };

  const handleReversePayment = async () => {
    if (!reversingPaymentId || busyReverse) return;
    if (reverseReason.trim().length < 3) {
      showToast("Validation", "Reversal reason (min 3 characters) is mandatory.", "error");
      return;
    }
    setBusyReverse(true);
    try {
      const res = await fetch(
        `/api/employee-reimbursements/payments/${reversingPaymentId}/reverse`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: reverseReason.trim() }),
        }
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to reverse payment.");
      }
      showToast("Payment Reversed", json.message, "success");
      setReversingPaymentId(null);
      setReverseReason("");
      setRefreshTick((n) => n + 1);
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to reverse reimbursement payment.", "error");
    } finally {
      setBusyReverse(false);
    }
  };

  const handleExportExcel = () => {
    const wb = XLSX.utils.book_new();
    const ws = jsonToSheetWithCompanyHeader(
      rows.map((r) => ({
        "Reimbursement #": r.reimbursementNumber,
        "Employee Name": r.employeeName || "—",
        "Employee ID": r.employeeCode || r.employeeId,
        "Job Number": r.jobCode || "—",
        "Job Name": r.jobName || "—",
        "Component Name": r.componentName,
        "Original Component Amount (LKR)": r.originalComponentAmount || 0,
        "Requested IOU Amount (LKR)": r.requestedIouAmount || 0,
        "Approved IOU Amount (LKR)": r.approvedIouAmount || 0,
        "Actual Fund Issued (LKR)": r.actualFundIssued || 0,
        "Actual Settlement Expense (LKR)": r.actualSettlementExpense || 0,
        "Employee Personal Contribution (LKR)":
          r.employeePersonalContribution ?? r.reimbursementAmount ?? 0,
        "Reimbursement Payable Amount (LKR)": r.reimbursementAmount || 0,
        "Amount Already Paid (LKR)": r.paidAmount || 0,
        "Outstanding Balance (LKR)": r.outstandingBalance || 0,
        "IOU Settlement Reference": r.settlementNumber || "—",
        "IOU Number": r.iouNumber || "—",
        "Settlement Approval Date": r.settlementApprovalDate
          ? r.settlementApprovalDate.slice(0, 10)
          : "—",
        "Created Date": r.createdAt ? r.createdAt.slice(0, 10) : "—",
        "Payment Status": r.paymentStatus || "PENDING",
      })),
      "EMPLOYEE REIMBURSEMENTS PAYABLE REGISTER",
      [
        `Total Outstanding Reimbursements: LKR ${summary.totalOutstandingReimbursements.toFixed(2)}`,
      ]
    );
    XLSX.utils.book_append_sheet(wb, ws, "Employee Reimbursements");
    XLSX.writeFile(
      wb,
      `Employee_Reimbursements_${new Date().toISOString().split("T")[0]}.xlsx`
    );
  };

  if (!canView) {
    return (
      <div className="p-10 bg-white rounded-2xl border border-slate-200 text-center max-w-lg mx-auto mt-8">
        <ShieldAlert className="h-10 w-10 text-rose-500 mx-auto mb-3" />
        <h2 className="text-base font-bold text-slate-900">Access Restricted</h2>
        <p className="text-xs text-slate-500 mt-1">
          You lack permission to view Employee Reimbursements ({currentRole}).
        </p>
      </div>
    );
  }

  const eligibleJobs = jobs.filter(
    (j) =>
      !j.isDeleted &&
      ["APPROVED", "ACTIVE", "INVOICE_GENERATED", "INVOICED"].includes(
        String(j.status).toUpperCase()
      )
  );

  return (
    <div className="space-y-5">
      <CompanyPrintHeader
        title="Employee Reimbursement Payable Register"
        subtitle="Auto-generated employee reimbursements upon approved IOU Settlements (Actual Expense minus Approved IOU Amount)"
        rightLines={[
          `Printed: ${new Date().toLocaleString()}`,
          `Total Outstanding: ${formatCurrency(summary.totalOutstandingReimbursements, {
            showCurrencyPrefix: true,
          })}`,
        ]}
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-2 border-b border-slate-200 print:hidden">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Wallet className="h-5 w-5 text-rose-600" />
            <span>Employee Reimbursements</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Automatically generated upon final IOU Settlement approval when Actual Expense exceeds Approved IOU Amount. Track employee-wise payouts &amp; payment history.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setRefreshTick((n) => n + 1)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin text-blue-600" : ""}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="h-3.5 w-3.5 text-slate-500" />
            <span>Print / PDF</span>
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>Export Excel</span>
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-xl border border-rose-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-rose-700 block">
            Total Outstanding Reimbursements
          </span>
          <span className="text-xl font-extrabold font-mono text-rose-700 mt-1 block">
            {formatCurrency(summary.totalOutstandingReimbursements, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">Approved &amp; awaiting payout</span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-slate-500 block">
            Total Reimbursement Approved
          </span>
          <span className="text-xl font-bold font-mono text-slate-900 mt-1 block">
            {formatCurrency(summary.totalPersonalContribution, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">
            {summary.totalRecords ?? rows.length} auto-generated record(s)
          </span>
        </div>

        <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-emerald-700 block">
            Amount Already Paid
          </span>
          <span className="text-xl font-bold font-mono text-emerald-700 mt-1 block">
            {formatCurrency(summary.totalAlreadyPaid, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">{summary.paidCount} fully paid</span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-slate-500 block">
            Payment Queue Breakdown
          </span>
          <div className="mt-1.5 flex items-center gap-3 text-xs font-mono">
            <span className="text-amber-700 font-bold">{summary.pendingCount} Pending</span>
            <span className="text-blue-700 font-bold">{summary.partiallyPaidCount} Partial</span>
            <span className="text-emerald-700 font-bold">{summary.paidCount} Paid</span>
          </div>
        </div>
      </div>

      {/* Employee-wise Quick Summary Chips */}
      {employees.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1 print:hidden">
          <button
            type="button"
            onClick={() => {
              setEmployeeIdFilter("all");
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold border shrink-0 cursor-pointer ${
              employeeIdFilter === "all"
                ? "bg-slate-900 text-white border-slate-900"
                : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
            }`}
          >
            All Employees ({employees.length})
          </button>
          {employees.map((emp) => (
            <button
              key={emp.id}
              type="button"
              onClick={() => {
                setEmployeeIdFilter(emp.id);
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border shrink-0 cursor-pointer flex items-center gap-1.5 ${
                employeeIdFilter === emp.id
                  ? "bg-blue-600 text-white border-blue-600"
                  : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
              }`}
            >
              <span>{emp.name}</span>
              <span
                className={`font-mono text-[10px] ${
                  employeeIdFilter === emp.id ? "text-blue-100" : "text-rose-700 font-bold"
                }`}
              >
                {formatCurrency(emp.outstandingAmount, { showCurrencyPrefix: true })}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-2xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 print:hidden">
        <div className="flex items-center gap-2 flex-wrap">
          <SearchField
            value={search}
            onChange={(val) => {
              setSearch(val);
              setPage(1);
            }}
            placeholder="Search employee, component, ERB #, IOU #, Settlement #..."
          />

          <FilterSelect
            label="Employee"
            value={employeeIdFilter}
            onChange={(val) => {
              setEmployeeIdFilter(val);
              setPage(1);
            }}
            options={[
              { label: "All Employees", value: "all" },
              ...employees.map((e) => ({
                label: `${e.name} (${e.employeeCode})`,
                value: e.id,
              })),
            ]}
          />

          <FilterSelect
            label="Job"
            value={jobId}
            onChange={(val) => {
              setJobId(val);
              setPage(1);
            }}
            options={[
              { label: "All Jobs", value: "all" },
              ...eligibleJobs.map((j) => ({ label: `${j.jobCode || "JOB"} - ${j.name}`, value: j.id })),
            ]}
          />

          <FilterSelect
            label="Payment Status"
            value={statusFilter}
            onChange={(val) => {
              setStatusFilter(val);
              setPage(1);
            }}
            options={[
              { label: "All Statuses", value: "ALL" },
              { label: "Pending", value: "PENDING" },
              { label: "Partially Paid", value: "PARTIALLY_PAID" },
              { label: "Paid", value: "PAID" },
            ]}
          />

          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(1);
            }}
            className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs"
            title="Approval Date From"
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(1);
            }}
            className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs"
            title="Approval Date To"
          />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
        {isLoading ? (
          <div className="p-4">
            <TableSkeleton rows={6} columns={11} />
          </div>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">
            No employee reimbursement records match the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-3.5 py-3">Employee Name &amp; ID</th>
                  <th className="px-3.5 py-3">Job Number &amp; Name</th>
                  <th className="px-3.5 py-3">Component</th>
                  <th className="px-3.5 py-3 text-right">Orig. Comp.</th>
                  <th className="px-3.5 py-3 text-right">Req. / Appr.</th>
                  <th className="px-3.5 py-3 text-right">Fund Issued</th>
                  <th className="px-3.5 py-3 text-right">Actual Expense</th>
                  <th className="px-3.5 py-3 text-right">Personal / Reimb.</th>
                  <th className="px-3.5 py-3 text-right">Paid</th>
                  <th className="px-3.5 py-3 text-right">Outstanding</th>
                  <th className="px-3.5 py-3">Settlement Ref &amp; Dates</th>
                  <th className="px-3.5 py-3 text-center">Payment Status</th>
                  <th className="px-3.5 py-3 text-right print:hidden">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/70">
                    <td className="px-3.5 py-3">
                      <div className="font-bold text-slate-900">{r.employeeName}</div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {r.employeeCode || r.employeeId}
                      </div>
                    </td>
                    <td className="px-3.5 py-3">
                      <Link
                        href={`/admin/jobs/${r.jobId}`}
                        className="font-mono font-bold text-blue-600 hover:underline block"
                      >
                        {r.jobCode}
                      </Link>
                      <span className="text-[10px] text-slate-500 truncate max-w-[150px] block">
                        {r.jobName}
                      </span>
                    </td>
                    <td className="px-3.5 py-3">
                      <div className="font-semibold text-slate-900">{r.componentName}</div>
                      <div className="text-[10px] font-mono text-slate-400">
                        {r.reimbursementNumber}
                      </div>
                    </td>
                    <td className="px-3.5 py-3 text-right font-mono text-slate-500 whitespace-nowrap">
                      {formatCurrency(r.originalComponentAmount || 0, { showCurrencyPrefix: true })}
                    </td>
                    <td className="px-3.5 py-3 text-right font-mono text-slate-700 whitespace-nowrap">
                      <div>{formatCurrency(r.requestedIouAmount || 0, { showCurrencyPrefix: true })}</div>
                      <div className="text-[10px] text-slate-500">
                        Appr: {formatCurrency(r.approvedIouAmount || 0, { showCurrencyPrefix: true })}
                      </div>
                    </td>
                    <td className="px-3.5 py-3 text-right font-mono font-bold text-blue-700 whitespace-nowrap">
                      {formatCurrency(r.actualFundIssued || 0, { showCurrencyPrefix: true })}
                    </td>
                    <td className="px-3.5 py-3 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                      {formatCurrency(r.actualSettlementExpense || 0, { showCurrencyPrefix: true })}
                    </td>
                    <td className="px-3.5 py-3 text-right font-mono font-bold text-rose-700 whitespace-nowrap">
                      {formatCurrency(r.reimbursementAmount || 0, { showCurrencyPrefix: true })}
                    </td>
                    <td className="px-3.5 py-3 text-right font-mono font-bold text-emerald-700 whitespace-nowrap">
                      {formatCurrency(r.paidAmount || 0, { showCurrencyPrefix: true })}
                    </td>
                    <td className="px-3.5 py-3 text-right font-mono font-extrabold text-rose-700 whitespace-nowrap">
                      {formatCurrency(r.outstandingBalance || 0, { showCurrencyPrefix: true })}
                    </td>
                    <td className="px-3.5 py-3">
                      <Link
                        href={`/admin/iou-settlements/${r.settlementId}`}
                        className="font-mono font-bold text-blue-700 hover:underline block"
                      >
                        {r.settlementNumber}
                      </Link>
                      <span className="text-[10px] font-mono text-slate-500 block">
                        Appr: {r.settlementApprovalDate ? r.settlementApprovalDate.slice(0, 10) : "—"}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400 block">
                        Created: {r.createdAt ? r.createdAt.slice(0, 10) : "—"}
                      </span>
                    </td>
                    <td className="px-3.5 py-3 text-center">
                      <StatusBadge status={r.paymentStatus || "PENDING"} />
                    </td>
                    <td className="px-3.5 py-3 text-right space-x-1.5 whitespace-nowrap print:hidden">
                      <button
                        type="button"
                        onClick={() => setHistoryTarget(r)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="View Payment History"
                      >
                        <History className="h-3 w-3" />
                        <span>History ({r.payments?.length || 0})</span>
                      </button>
                      <Link
                        href={`/admin/iou-settlements/${r.settlementId}`}
                        className="inline-flex items-center px-2 py-1 rounded-md border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Settlement
                      </Link>
                      {canRecord &&
                        ((r.outstandingBalance || 0) > 0 && r.paymentStatus !== "PAID" ? (
                          <button
                            type="button"
                            onClick={() => {
                              setPayTarget(r);
                              setPayAmount(String(r.outstandingBalance || 0));
                              setPayDate(new Date().toISOString().split("T")[0]);
                              setPayMethod("Bank Transfer");
                              setPayRef("");
                              setPayNotes("");
                              setPayFile(null);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-[11px] font-bold text-white cursor-pointer"
                          >
                            <CreditCard className="h-3 w-3" />
                            <span>Pay</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled
                            title="Reimbursement has already been paid in full"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-100 text-[11px] font-bold text-slate-400 cursor-not-allowed opacity-75"
                          >
                            <CreditCard className="h-3 w-3" />
                            <span>Paid</span>
                          </button>
                        ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Pagination
        currentPage={page}
        totalPages={totalPages}
        totalItems={totalItems}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(n) => {
          setPageSize(n);
          setPage(1);
        }}
      />

      {/* Payment History Modal */}
      <Modal
        isOpen={Boolean(historyTarget)}
        onClose={() => {
          setHistoryTarget(null);
          setReversingPaymentId(null);
          setReverseReason("");
        }}
        title={`Payment History — ${historyTarget?.reimbursementNumber || ""}`}
        maxWidth="lg"
      >
        {historyTarget && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div>
                <span className="text-[10px] text-slate-500 block">Employee</span>
                <span className="font-bold text-slate-900">{historyTarget.employeeName}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 block">Component</span>
                <span className="font-semibold text-slate-900">{historyTarget.componentName}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 block">Total Reimbursement</span>
                <span className="font-mono font-bold text-slate-900">
                  {formatCurrency(historyTarget.reimbursementAmount, { showCurrencyPrefix: true })}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 block">Remaining Balance</span>
                <span className="font-mono font-extrabold text-rose-700">
                  {formatCurrency(historyTarget.outstandingBalance, { showCurrencyPrefix: true })}
                </span>
              </div>
            </div>

            {(historyTarget.payments || []).length === 0 ? (
              <div className="p-6 text-center text-slate-400 border border-dashed border-slate-200 rounded-lg">
                No reimbursement payments have been recorded for this item yet.
              </div>
            ) : (
              <div className="border border-slate-200 rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2">Payment #</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Method &amp; Ref</th>
                      <th className="px-3 py-2 text-right">Amount</th>
                      <th className="px-3 py-2 text-center">Status</th>
                      <th className="px-3 py-2">Receipt / Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {historyTarget.payments!.map((p) => (
                      <tr key={p.id} className={p.status === "REVERSED" ? "bg-rose-50/40" : ""}>
                        <td className="px-3 py-2 font-mono font-bold text-slate-800">
                          {p.paymentNumber}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-600">{p.paymentDate}</td>
                        <td className="px-3 py-2 text-slate-700">
                          {p.paymentMethod}
                          {p.referenceNumber ? ` • Ref: ${p.referenceNumber}` : ""}
                          {p.reversalReason ? (
                            <div className="text-[10px] text-rose-700">
                              Reversed: {p.reversalReason}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-emerald-700">
                          {formatCurrency(p.amount, { showCurrencyPrefix: true })}
                        </td>
                        <td className="px-3 py-2 text-center">
                          <StatusBadge status={p.status} />
                        </td>
                        <td className="px-3 py-2 flex items-center gap-2">
                          {p.hasAttachment && (
                            <a
                              href={`/api/employee-reimbursements/payments/${p.id}/receipt?action=download`}
                              className="text-[11px] font-semibold text-blue-600 hover:underline inline-flex items-center gap-1"
                            >
                              <Download className="h-3 w-3" />
                              <span>Receipt</span>
                            </a>
                          )}
                          {canReverse && p.status === "ACTIVE" && (
                            <button
                              type="button"
                              onClick={() => {
                                setReversingPaymentId(p.id);
                                setReverseReason("");
                              }}
                              className="text-[11px] font-semibold text-rose-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>Reverse</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {reversingPaymentId && (
              <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 space-y-2">
                <label className="block font-bold text-rose-900">
                  Mandatory Reversal Reason *
                </label>
                <input
                  type="text"
                  value={reverseReason}
                  onChange={(e) => setReverseReason(e.target.value)}
                  placeholder="Enter reason for reversing payment..."
                  className="h-8 w-full rounded border border-rose-300 bg-white px-2.5 text-xs"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setReversingPaymentId(null);
                      setReverseReason("");
                    }}
                    className="h-8 px-3 rounded border border-slate-200 bg-white font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busyReverse}
                    onClick={() => void handleReversePayment()}
                    className="h-8 px-3 rounded bg-rose-600 hover:bg-rose-700 font-bold text-white cursor-pointer disabled:opacity-50"
                  >
                    Confirm Reversal
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Quick Record Payment Modal */}
      <Modal
        isOpen={Boolean(payTarget)}
        onClose={() => !busyPay && setPayTarget(null)}
        title={`Pay Employee Reimbursement — ${payTarget?.reimbursementNumber || payTarget?.settlementNumber || ""}`}
        maxWidth="md"
      >
        {payTarget && (
          <div className="space-y-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div>
                <strong>Employee:</strong> {payTarget.employeeName} (
                {payTarget.employeeCode || payTarget.employeeId})
              </div>
              <div>
                <strong>Component:</strong> {payTarget.componentName} ({payTarget.jobCode})
              </div>
              <div>
                <strong>Approved IOU:</strong>{" "}
                {formatCurrency(payTarget.approvedIouAmount, { showCurrencyPrefix: true })} •{" "}
                <strong>Actual Expense:</strong>{" "}
                {formatCurrency(payTarget.actualSettlementExpense, { showCurrencyPrefix: true })}
              </div>
              <div>
                <strong>Outstanding Balance:</strong>{" "}
                <span className="font-mono font-bold text-rose-700">
                  {formatCurrency(payTarget.outstandingBalance || 0, {
                    showCurrencyPrefix: true,
                  })}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Payment Date *</label>
                <input
                  type="date"
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Amount (LKR) *</label>
                <input
                  type="number"
                  step="0.01"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 font-mono font-bold"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Method *</label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 bg-white"
                >
                  {IOU_PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Reference #</label>
                <input
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3"
                />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">Notes</label>
              <textarea
                rows={2}
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-200 p-2"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Receipt / Proof (PDF, JPG, PNG, WebP)
              </label>
              <input
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                onChange={(e) => setPayFile(e.target.files?.[0] || null)}
                className="text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="h-9 px-3 rounded-lg border border-slate-200 font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyPay || (payTarget?.outstandingBalance || 0) <= 0}
                onClick={() => void handleRecordPayment()}
                className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 font-bold text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Save Payment
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
