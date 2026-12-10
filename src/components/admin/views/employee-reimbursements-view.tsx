"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import * as XLSX from "xlsx";
import {
  CreditCard,
  FileSpreadsheet,
  Printer,
  RefreshCw,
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
import { IouSettlement } from "@/types/admin";

interface ReimbSummary {
  totalPersonalContribution: number;
  totalAlreadyPaid: number;
  totalOutstandingReimbursements: number;
  pendingCount: number;
  partiallyPaidCount: number;
  paidCount: number;
}

const EMPTY_SUMMARY: ReimbSummary = {
  totalPersonalContribution: 0,
  totalAlreadyPaid: 0,
  totalOutstandingReimbursements: 0,
  pendingCount: 0,
  partiallyPaidCount: 0,
  paidCount: 0,
};

export function EmployeeReimbursementsView() {
  const { can, jobs, showToast, currentRole } = useAdminData();

  const canView =
    can("iouSettlements", "viewReimbursements") ||
    can("iouSettlements", "view") ||
    can("iouSettlements", "recordReimbursement");
  const canRecord =
    can("iouSettlements", "recordReimbursement") || can("ious", "recordReimbursement");

  const [rows, setRows] = useState<IouSettlement[]>([]);
  const [summary, setSummary] = useState<ReimbSummary>(EMPTY_SUMMARY);
  const [isLoading, setIsLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  const [search, setSearch] = useState("");
  const [jobId, setJobId] = useState("all");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  // Quick Record Payment Modal
  const [payTarget, setPayTarget] = useState<IouSettlement | null>(null);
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
      if (statusFilter !== "ALL") qs.set("reimbursementStatus", statusFilter);
      if (dateFrom) qs.set("dateFrom", dateFrom);
      if (dateTo) qs.set("dateTo", dateTo);
      qs.set("page", String(page));
      qs.set("limit", String(pageSize));

      const res = await fetch(`/api/employee-reimbursements?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to load employee reimbursements.");
      }
      setRows(json.data || []);
      setSummary(json.summary || EMPTY_SUMMARY);
      setTotalItems(json.pagination?.totalItems || 0);
      setTotalPages(json.pagination?.totalPages || 1);
    } catch (err: any) {
      showToast("Load Failed", err?.message || "Could not load reimbursements.", "error");
    } finally {
      setIsLoading(false);
    }
  }, [canView, search, jobId, statusFilter, dateFrom, dateTo, page, pageSize, showToast]);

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
      let res: Response;
      if (payFile) {
        const fd = new FormData();
        fd.append("settlementId", payTarget.id);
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
            settlementId: payTarget.id,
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

  const handleExportExcel = () => {
    const wb = XLSX.utils.book_new();
    const ws = jsonToSheetWithCompanyHeader(
      rows.map((r) => ({
        "Employee Name": r.employeeName || "—",
        "Employee ID": r.employeeCode || r.employeeId,
        "Job Number": r.jobCode || "—",
        "Job Name": r.jobName || "—",
        "IOU Reference": r.iouNumber || "—",
        "Settlement Number": r.settlementNumber,
        "Settlement Date": r.settlementDate,
        "Settlement Status": r.status,
        "Total Personal Contribution (LKR)": r.employeePersonalContribution || 0,
        "Amount Already Paid (LKR)": r.reimbursementPaidAmount || 0,
        "Outstanding Payable (LKR)": r.employeeReimbursementPayable || 0,
        "Payment Status": r.reimbursementStatus || "PENDING",
      })),
      "EMPLOYEE REIMBURSEMENTS PAYABLE REGISTER",
      [`Total Outstanding Reimbursements: LKR ${summary.totalOutstandingReimbursements.toFixed(2)}`]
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
    (j) => !j.isDeleted && ["APPROVED", "ACTIVE", "INVOICE_GENERATED", "INVOICED"].includes(String(j.status).toUpperCase())
  );

  return (
    <div className="space-y-5">
      <CompanyPrintHeader
        title="Employee Reimbursement Payable Register"
        subtitle="Tracking personal employee funds spent on Job IOUs, partial repayments, and outstanding payables"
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
            Track employee personal money spent on Job settlements, partial payouts, and outstanding reimbursement balances.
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
            Total Personal Contribution
          </span>
          <span className="text-xl font-bold font-mono text-slate-900 mt-1 block">
            {formatCurrency(summary.totalPersonalContribution, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">Across visible settlements</span>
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

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-2xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 print:hidden">
        <div className="flex items-center gap-2 flex-wrap">
          <SearchField
            value={search}
            onChange={(val) => {
              setSearch(val);
              setPage(1);
            }}
            placeholder="Search employee name, ID, IOU #, Settlement #..."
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
            title="Settlement Date From"
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(1);
            }}
            className="h-8 px-2.5 rounded-lg border border-slate-200 text-xs"
            title="Settlement Date To"
          />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
        {isLoading ? (
          <div className="p-4">
            <TableSkeleton rows={6} columns={8} />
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
                  <th className="px-4 py-3">Employee Name &amp; ID</th>
                  <th className="px-4 py-3">Job Number</th>
                  <th className="px-4 py-3">IOU &amp; Settlement</th>
                  <th className="px-4 py-3">Settlement Date</th>
                  <th className="px-4 py-3 text-right">Personal Contribution</th>
                  <th className="px-4 py-3 text-right">Already Paid</th>
                  <th className="px-4 py-3 text-right">Outstanding Payable</th>
                  <th className="px-4 py-3 text-center">Payment Status</th>
                  <th className="px-4 py-3 text-right print:hidden">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">{r.employeeName}</div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {r.employeeCode || r.employeeId}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/jobs/${r.jobId}`}
                        className="font-mono font-bold text-blue-600 hover:underline block"
                      >
                        {r.jobCode}
                      </Link>
                      <span className="text-[10px] text-slate-500 truncate max-w-[160px] block">
                        {r.jobName}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/iou-settlements/${r.id}`}
                        className="font-mono font-bold text-blue-700 hover:underline block"
                      >
                        {r.settlementNumber}
                      </Link>
                      <Link
                        href={`/admin/ious/${r.iouId}`}
                        className="text-[10px] font-mono text-slate-500 hover:underline"
                      >
                        IOU: {r.iouNumber}
                      </Link>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-700">{r.settlementDate}</td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-slate-900">
                      {formatCurrency(r.employeePersonalContribution || 0, {
                        showCurrencyPrefix: true,
                      })}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700">
                      {formatCurrency(r.reimbursementPaidAmount || 0, {
                        showCurrencyPrefix: true,
                      })}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-extrabold text-rose-700">
                      {formatCurrency(r.employeeReimbursementPayable || 0, {
                        showCurrencyPrefix: true,
                      })}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <div className="flex flex-col items-center gap-0.5">
                        <StatusBadge status={r.reimbursementStatus || "PENDING"} />
                        {r.status !== "APPROVED" && (
                          <span className="text-[9px] font-bold text-amber-700 uppercase">
                            Settlement {r.status}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap print:hidden">
                      <Link
                        href={`/admin/iou-settlements/${r.id}`}
                        className="inline-flex items-center px-2.5 py-1 rounded-md border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Details
                      </Link>
                      {canRecord &&
                        r.status === "APPROVED" &&
                        (r.employeeReimbursementPayable || 0) > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setPayTarget(r);
                              setPayAmount(String(r.employeeReimbursementPayable || 0));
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
                        )}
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

      {/* Quick Record Payment Modal */}
      <Modal
        isOpen={Boolean(payTarget)}
        onClose={() => !busyPay && setPayTarget(null)}
        title={`Pay Employee Reimbursement — ${payTarget?.settlementNumber || ""}`}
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
                <strong>Outstanding Payable:</strong>{" "}
                <span className="font-mono font-bold text-rose-700">
                  {formatCurrency(payTarget.employeeReimbursementPayable || 0, {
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
                disabled={busyPay}
                onClick={() => void handleRecordPayment()}
                className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 font-bold text-white cursor-pointer disabled:opacity-50"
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
