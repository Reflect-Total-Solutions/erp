"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Download,
  Eye,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  User,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { StatusBadge } from "@/components/admin/ui/badge";
import { Pagination } from "@/components/admin/ui/pagination";
import { SearchField } from "@/components/admin/ui/search-field";
import { FilterDate, FilterSelect } from "@/components/admin/ui/filter-controls";
import { TableSkeleton } from "@/components/ui/loading/table-skeleton";
import { formatCurrency } from "@/lib/financial";
import { IouSettlement } from "@/types/admin";

interface MetaJob {
  id: string;
  jobCode: string;
  name: string;
}

interface MetaUser {
  id: string;
  name: string;
}

export function IouSettlementsListView({
  initialIouId = "",
  initialJobId = "",
}: {
  initialIouId?: string;
  initialJobId?: string;
} = {}) {
  const { can, showToast, currentRole } = useAdminData();

  const canView = can("iouSettlements", "view");
  const canCreate = can("iouSettlements", "create");
  const canExport = can("iouSettlements", "export");

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [iouFilter, setIouFilter] = useState(initialIouId || "all");
  const [jobFilter, setJobFilter] = useState(initialJobId || "all");
  const [employeeFilter, setEmployeeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  const [settlements, setSettlements] = useState<IouSettlement[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState({
    totalCount: 0,
    draftCount: 0,
    submittedCount: 0,
    approvedCount: 0,
    approvedExpenseTotal: 0,
    submittedExpenseTotal: 0,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [metaJobs, setMetaJobs] = useState<MetaJob[]>([]);
  const [metaUsers, setMetaUsers] = useState<MetaUser[]>([]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!canView) return;
    fetch("/api/ious/meta")
      .then((r) => r.json())
      .then((j) => {
        if (j?.success) {
          setMetaJobs(j.jobs || []);
          setMetaUsers(j.users || []);
        }
      })
      .catch(() => {});
  }, [canView]);

  const fetchSettlements = useCallback(async () => {
    if (!canView) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        limit: String(pageSize),
      });
      if (debouncedSearch) qs.set("search", debouncedSearch);
      if (iouFilter && iouFilter !== "all") qs.set("iouId", iouFilter);
      if (jobFilter && jobFilter !== "all") qs.set("jobId", jobFilter);
      if (employeeFilter && employeeFilter !== "all") qs.set("employeeId", employeeFilter);
      if (statusFilter && statusFilter !== "all") qs.set("status", statusFilter);
      if (dateFrom) qs.set("dateFrom", dateFrom);
      if (dateTo) qs.set("dateTo", dateTo);

      const res = await fetch(`/api/iou-settlements?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to load IOU settlements.");
      }
      setSettlements(json.data || []);
      setTotalItems(json.pagination?.totalItems ?? 0);
      setTotalPages(json.pagination?.totalPages ?? 1);
      if (json.summary) setSummary(json.summary);
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to load settlements.", "error");
    } finally {
      setIsLoading(false);
    }
  }, [
    canView,
    page,
    pageSize,
    debouncedSearch,
    iouFilter,
    jobFilter,
    employeeFilter,
    statusFilter,
    dateFrom,
    dateTo,
    showToast,
  ]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchSettlements();
    }, 50);
    return () => clearTimeout(t);
  }, [fetchSettlements]);

  const handleExportCsv = () => {
    const qs = new URLSearchParams({ export: "csv" });
    if (debouncedSearch) qs.set("search", debouncedSearch);
    if (iouFilter && iouFilter !== "all") qs.set("iouId", iouFilter);
    if (jobFilter && jobFilter !== "all") qs.set("jobId", jobFilter);
    if (employeeFilter && employeeFilter !== "all") qs.set("employeeId", employeeFilter);
    if (statusFilter && statusFilter !== "all") qs.set("status", statusFilter);
    if (dateFrom) qs.set("dateFrom", dateFrom);
    if (dateTo) qs.set("dateTo", dateTo);
    window.open(`/api/iou-settlements?${qs.toString()}`, "_blank");
  };

  const handleResetFilters = () => {
    setSearch("");
    setDebouncedSearch("");
    setIouFilter("all");
    setJobFilter("all");
    setEmployeeFilter("all");
    setStatusFilter("all");
    setDateFrom("");
    setDateTo("");
    setPage(1);
  };

  if (!canView) {
    return (
      <div className="flex flex-col items-center justify-center p-10 bg-white rounded-2xl border border-slate-200 text-center max-w-lg mx-auto mt-8 shadow-xs">
        <div className="h-14 w-14 rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 mb-4">
          <ShieldAlert className="h-7 w-7" />
        </div>
        <h2 className="text-lg font-bold text-slate-900">Access Restricted</h2>
        <p className="text-xs text-slate-500 mt-2">
          You do not have permission to view IOU Settlements ({currentRole}).
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-2 border-b border-slate-200">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Receipt className="h-5 w-5 text-[#2563EB]" />
            <span>IOU Settlement</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Record actual expenses against issued IOUs, link existing or unbudgeted Job components, and attach verified bills/receipts.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void fetchSettlements()}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin text-blue-600" : ""}`} />
            <span>Refresh</span>
          </button>

          {canExport && (
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={settlements.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export CSV</span>
            </button>
          )}

          {canCreate && (
            <Link
              href="/admin/iou-settlements/create"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Settlement</span>
            </Link>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 block">Approved Expenses Total</span>
          <span className="text-lg font-bold font-mono text-emerald-700 mt-1 block">
            {formatCurrency(summary.approvedExpenseTotal, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">
            {summary.approvedCount} approved settlement(s) posted to P&amp;L
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 block">Pending Approval</span>
          <span className="text-lg font-bold font-mono text-amber-700 mt-1 block">
            {formatCurrency(summary.submittedExpenseTotal, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">
            {summary.submittedCount} submitted settlement(s) excluded from P&amp;L
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 block">Draft Settlements</span>
          <span className="text-lg font-bold font-mono text-slate-800 mt-1 block">
            {summary.draftCount}
          </span>
          <span className="text-[10px] text-slate-400">Not yet submitted</span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 block">Total Records</span>
          <span className="text-lg font-bold font-mono text-slate-900 mt-1 block">
            {summary.totalCount}
          </span>
          <span className="text-[10px] text-slate-400">Scoped to your visibility policy</span>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-2xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
          <div className="lg:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Search Settlement # / IOU # / Job / Employee
            </label>
            <SearchField
              value={search}
              onChange={setSearch}
              placeholder="Search SET-2026-..., IOU-2026-..., Job..."
            />
          </div>

          <FilterSelect
            label="Job"
            value={jobFilter}
            onChange={(v) => {
              setJobFilter(v);
              setPage(1);
            }}
            options={[
              { value: "all", label: "All Jobs" },
              ...metaJobs.map((j) => ({ value: j.id, label: `${j.jobCode} — ${j.name}` })),
            ]}
          />

          <FilterSelect
            label="Employee"
            value={employeeFilter}
            onChange={(v) => {
              setEmployeeFilter(v);
              setPage(1);
            }}
            options={[
              { value: "all", label: "All Employees" },
              ...metaUsers.map((u) => ({ value: u.id, label: u.name })),
            ]}
          />

          <FilterSelect
            label="Status"
            value={statusFilter}
            onChange={(v) => {
              setStatusFilter(v);
              setPage(1);
            }}
            options={[
              { value: "all", label: "All Statuses" },
              { value: "DRAFT", label: "Draft" },
              { value: "SUBMITTED", label: "Submitted" },
              { value: "APPROVED", label: "Approved" },
              { value: "PARTIALLY_APPROVED", label: "Partially Approved" },
              { value: "REJECTED", label: "Rejected" },
              { value: "CANCELLED", label: "Cancelled" },
            ]}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <FilterDate
            label="Settlement Date From"
            value={dateFrom}
            onChange={(v) => {
              setDateFrom(v);
              setPage(1);
            }}
          />
          <FilterDate
            label="Settlement Date To"
            value={dateTo}
            onChange={(v) => {
              setDateTo(v);
              setPage(1);
            }}
          />
          <button
            type="button"
            onClick={handleResetFilters}
            className="h-9 px-3 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer justify-center"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Filters</span>
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
        {isLoading ? (
          <TableSkeleton rows={6} columns={9} />
        ) : settlements.length === 0 ? (
          <div className="p-12 text-center space-y-2.5">
            <Receipt className="h-10 w-10 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-800">No IOU Settlements Found</p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Select an eligible issued IOU to submit expense lines and upload bills/receipts.
            </p>
            {canCreate && (
              <Link
                href="/admin/iou-settlements/create"
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] px-3.5 py-2 text-xs font-semibold text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create First Settlement</span>
              </Link>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Settlement #</th>
                  <th className="px-4 py-3">IOU #</th>
                  <th className="px-4 py-3">Job</th>
                  <th className="px-4 py-3">Employee</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3 text-right">Actual Expense</th>
                  <th className="px-4 py-3 text-right">Amount Returned</th>
                  <th className="px-4 py-3 text-right">Reimb. Due</th>
                  <th className="px-4 py-3 text-center">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {settlements.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <Link
                        href={`/admin/iou-settlements/${s.id}`}
                        className="font-mono font-bold text-[#2563EB] hover:underline"
                      >
                        {s.settlementNumber}
                      </Link>
                      <div className="text-[10px] text-slate-400">
                        {s.itemCount ?? s.items?.length ?? 0} line(s)
                        {(s.unbudgetedItemCount ?? 0) > 0 && (
                          <span className="ml-1 text-amber-700 font-semibold">
                            • {s.unbudgetedItemCount} unbudgeted
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono whitespace-nowrap">
                      <Link href={`/admin/ious/${s.iouId}`} className="text-slate-800 hover:underline font-semibold">
                        {s.iouNumber}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/jobs/${s.jobId}`}
                        className="font-semibold text-slate-900 hover:text-blue-700 hover:underline block"
                      >
                        {s.jobName}
                      </Link>
                      <span className="font-mono text-[10px] text-blue-700 bg-blue-50 px-1.5 py-0.2 rounded border border-blue-200">
                        {s.jobCode}
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5 text-slate-800 font-medium">
                        <User className="h-3.5 w-3.5 text-slate-400" />
                        <span>{s.employeeName}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">
                      {s.settlementDate}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                      {formatCurrency(s.totalExpenseAmount)}
                      {String(s.status).toUpperCase() === "PARTIALLY_APPROVED" && (
                        <div className="text-[10px] font-semibold text-emerald-700">
                          Appr: {formatCurrency(s.approvedExpenseAmount ?? 0)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-indigo-700 whitespace-nowrap">
                      {formatCurrency(s.amountReturnedOnIou || 0)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono whitespace-nowrap">
                      {(s.reimbursementDueOnIou || 0) > 0 ? (
                        <span className="font-bold text-rose-700">
                          {formatCurrency(s.reimbursementDueOnIou || 0)}
                        </span>
                      ) : (
                        <span className="text-slate-400">0.00</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center whitespace-nowrap">
                      <StatusBadge status={s.status} />
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <Link
                        href={`/admin/iou-settlements/${s.id}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 text-[11px] font-semibold"
                      >
                        <Eye className="h-3 w-3" />
                        <span>View</span>
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pagination
          currentPage={page}
          totalPages={totalPages}
          totalItems={totalItems}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(s) => {
            setPageSize(s);
            setPage(1);
          }}
        />
      </div>
    </div>
  );
}
