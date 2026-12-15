"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Briefcase,
  CheckCircle2,
  Download,
  Edit2,
  Eye,
  Loader2,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  User,
  Wallet,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { StatusBadge } from "@/components/admin/ui/badge";
import { Pagination } from "@/components/admin/ui/pagination";
import { SearchField } from "@/components/admin/ui/search-field";
import { FilterDate, FilterSelect } from "@/components/admin/ui/filter-controls";
import { Modal } from "@/components/admin/ui/modal";
import { TableSkeleton } from "@/components/ui/loading/table-skeleton";
import { formatCurrency } from "@/lib/financial";
import { Iou } from "@/types/admin";
import {
  JobComponentSelector,
  SelectableJobCategory,
  SelectableJobHeader,
} from "@/components/admin/ious/job-component-selector";

interface MetaJob {
  id: string;
  jobCode: string;
  name: string;
  clientName?: string | null;
  status: string;
}

interface MetaUser {
  id: string;
  name: string;
  email: string;
  department?: string | null;
  jobTitle?: string | null;
  role: string;
}

export function IousListView({
  initialJobId = "",
  initialStatus = "",
}: {
  initialJobId?: string;
  initialStatus?: string;
} = {}) {
  const { can, showToast, currentRole, currentUserId } = useAdminData();

  const canView = can("ious", "view");
  const canCreate = can("ious", "create");
  const canEdit = can("ious", "edit");
  const canSubmit = can("ious", "submit");
  const canExport = can("ious", "export");
  const canCreateSettlement = can("iouSettlements", "create");

  // Filters & Pagination
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [jobFilter, setJobFilter] = useState(initialJobId || "all");
  const [employeeFilter, setEmployeeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState(initialStatus || "all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  // Data
  const [ious, setIous] = useState<Iou[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState({
    totalCount: 0,
    pendingApprovalCount: 0,
    awaitingIssueCount: 0,
    totalIssued: 0,
    totalSettled: 0,
    totalReturned: 0,
    totalRemaining: 0,
    totalReimbursementDue: 0,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [metaJobs, setMetaJobs] = useState<MetaJob[]>([]);
  const [metaUsers, setMetaUsers] = useState<MetaUser[]>([]);

  // Create/Edit Modal
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingIou, setEditingIou] = useState<Iou | null>(null);
  const [jobSearchTerm, setJobSearchTerm] = useState("");
  const [formJobId, setFormJobId] = useState("");
  const [formRequestedById, setFormRequestedById] = useState("");
  const [formIouDate, setFormIouDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [formAmountRequested, setFormAmountRequested] = useState("");
  const [formPurpose, setFormPurpose] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [formError, setFormError] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  // Selected Job Component State
  const [jobComponentsHeader, setJobComponentsHeader] = useState<SelectableJobHeader | null>(null);
  const [jobCategories, setJobCategories] = useState<SelectableJobCategory[]>([]);
  const [selectedCostItemIds, setSelectedCostItemIds] = useState<string[]>([]);
  const [componentAllocations, setComponentAllocations] = useState<Record<string, string>>({});
  const [isLoadingJobComponents, setIsLoadingJobComponents] = useState(false);
  const [jobComponentsError, setJobComponentsError] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  const fetchMeta = useCallback(async () => {
    if (!canView && !canCreate) return;
    try {
      const res = await fetch("/api/ious/meta");
      const json = await res.json();
      if (res.ok && json.success) {
        setMetaJobs(json.jobs || []);
        setMetaUsers(json.users || []);
      }
    } catch {
      // silent fallback
    }
  }, [canView, canCreate]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchMeta();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchMeta]);

  const fetchIous = useCallback(async () => {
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
      if (jobFilter && jobFilter !== "all") qs.set("jobId", jobFilter);
      if (employeeFilter && employeeFilter !== "all") qs.set("requestedById", employeeFilter);
      if (statusFilter && statusFilter !== "all") qs.set("status", statusFilter);
      if (dateFrom) qs.set("dateFrom", dateFrom);
      if (dateTo) qs.set("dateTo", dateTo);

      const res = await fetch(`/api/ious?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to load IOUs.");
      }
      setIous(json.data || []);
      setTotalItems(json.pagination?.totalItems ?? 0);
      setTotalPages(json.pagination?.totalPages ?? 1);
      if (json.summary) setSummary(json.summary);
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to load IOU register.", "error");
    } finally {
      setIsLoading(false);
    }
  }, [
    canView,
    page,
    pageSize,
    debouncedSearch,
    jobFilter,
    employeeFilter,
    statusFilter,
    dateFrom,
    dateTo,
    showToast,
  ]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchIous();
    }, 50);
    return () => clearTimeout(t);
  }, [fetchIous]);

  const filteredModalJobs = useMemo(() => {
    const q = jobSearchTerm.trim().toLowerCase();
    if (!q) return metaJobs;
    return metaJobs.filter(
      (j) =>
        j.jobCode.toLowerCase().includes(q) ||
        j.name.toLowerCase().includes(q) ||
        (j.clientName && j.clientName.toLowerCase().includes(q))
    );
  }, [metaJobs, jobSearchTerm]);

  const loadJobComponents = useCallback(async (jobId: string) => {
    if (!jobId) {
      setJobComponentsHeader(null);
      setJobCategories([]);
      setJobComponentsError("");
      setIsLoadingJobComponents(false);
      return;
    }

    setIsLoadingJobComponents(true);
    setJobComponentsError("");
    try {
      const res = await fetch(`/api/ious/meta?jobId=${encodeURIComponent(jobId)}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to retrieve components for selected Job.");
      }
      setJobComponentsHeader(json.jobComponents?.job || null);
      setJobCategories(json.jobComponents?.categories || []);
    } catch (err: any) {
      setJobComponentsHeader(null);
      setJobCategories([]);
      setJobComponentsError(err?.message || "Unable to load Job cost components.");
    } finally {
      setIsLoadingJobComponents(false);
    }
  }, []);

  const handleSelectFormJob = (nextJobId: string) => {
    setFormJobId(nextJobId);
    // Clear previous Job selections immediately when Job changes
    setSelectedCostItemIds([]);
    setComponentAllocations({});
    setFormAmountRequested("");
    setFormError("");
    void loadJobComponents(nextJobId);
  };

  const recomputeAllocatedTotal = useCallback(
    (nextIds: string[], nextAllocs: Record<string, string>) => {
      if (nextIds.length === 0) return;
      let sum = 0;
      let hasPositive = false;
      for (const id of nextIds) {
        const n = Number(nextAllocs[id] || 0);
        if (Number.isFinite(n) && n > 0) {
          sum += n;
          hasPositive = true;
        }
      }
      if (hasPositive) {
        setFormAmountRequested((Math.round(sum * 100) / 100).toFixed(2));
      } else {
        setFormAmountRequested("0.00");
      }
    },
    []
  );

  const totalJobComponentsCount = useMemo(
    () => jobCategories.reduce((sum, c) => sum + (c.items?.length || 0), 0),
    [jobCategories]
  );

  const componentOriginalAmountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const cat of jobCategories) {
      for (const item of cat.items || []) {
        map.set(item.id, Number(item.originalAmount || 0));
      }
    }
    return map;
  }, [jobCategories]);

  const handleSelectedCostItemsChange = (nextIds: string[]) => {
    setSelectedCostItemIds(nextIds);
    // Automatically retrieve original component amount from JobCostItem for newly selected items
    const nextAllocs: Record<string, string> = { ...componentAllocations };
    for (const cid of nextIds) {
      if (!nextAllocs[cid] || Number(nextAllocs[cid]) <= 0) {
        const orig = componentOriginalAmountMap.get(cid) ?? 0;
        if (orig > 0) nextAllocs[cid] = orig.toFixed(2);
      }
    }
    for (const existingKey of Object.keys(nextAllocs)) {
      if (!nextIds.includes(existingKey)) delete nextAllocs[existingKey];
    }
    setComponentAllocations(nextAllocs);
    if (totalJobComponentsCount > 0) {
      recomputeAllocatedTotal(nextIds, nextAllocs);
    }
  };

  const handleComponentAllocationChange = (itemId: string, amountStr: string) => {
    const nextAllocs = { ...componentAllocations, [itemId]: amountStr };
    setComponentAllocations(nextAllocs);
    recomputeAllocatedTotal(selectedCostItemIds, nextAllocs);
  };

  const openCreateModal = () => {
    const initialSelectedJobId =
      initialJobId || (jobFilter !== "all" ? jobFilter : "") || metaJobs[0]?.id || "";
    setEditingIou(null);
    setJobSearchTerm("");
    setFormJobId(initialSelectedJobId);
    setSelectedCostItemIds([]);
    setComponentAllocations({});
    setFormRequestedById(currentUserId || metaUsers[0]?.id || "");
    setFormIouDate(new Date().toISOString().split("T")[0]);
    setFormAmountRequested("");
    setFormPurpose("");
    setFormNotes("");
    setFormError("");
    setIsFormOpen(true);
    void loadJobComponents(initialSelectedJobId);
  };

  const openEditModal = (iou: Iou) => {
    setEditingIou(iou);
    setJobSearchTerm("");
    setFormJobId(iou.jobId);
    setSelectedCostItemIds(
      Array.from(new Set((iou.requestedComponents || []).map((rc) => rc.jobCostItemId)))
    );
    const allocInit: Record<string, string> = {};
    for (const rc of iou.requestedComponents || []) {
      const val =
        Number(rc.requestedAmount || 0) > 0
          ? Number(rc.requestedAmount).toFixed(2)
          : "";
      if (val) allocInit[rc.jobCostItemId] = val;
    }
    setComponentAllocations(allocInit);
    setFormRequestedById(iou.requestedById);
    setFormIouDate(iou.iouDate || new Date().toISOString().split("T")[0]);
    setFormAmountRequested(String(iou.amountRequested));
    setFormPurpose(iou.purpose);
    setFormNotes(iou.notes || "");
    setFormError("");
    setIsFormOpen(true);
    void loadJobComponents(iou.jobId);
  };

  const handleSaveIou = async (submitImmediately: boolean) => {
    if (isSaving) return;
    setFormError("");

    const amt = Number(formAmountRequested);
    if (!formJobId) {
      setFormError("Please select a Job.");
      return;
    }
    if (totalJobComponentsCount > 0 && selectedCostItemIds.length === 0) {
      setFormError("Please select at least one component from the selected Approved Job.");
      return;
    }
    const allocPayload: Array<{ jobCostItemId: string; requestedAmount: number }> = [];
    if (totalJobComponentsCount > 0 && selectedCostItemIds.length > 0) {
      for (const cid of selectedCostItemIds) {
        const n = Number(componentAllocations[cid] || 0);
        if (!Number.isFinite(n) || n <= 0) {
          setFormError("Each selected Job component must have a Requested IOU Amount greater than 0.00.");
          return;
        }
        allocPayload.push({
          jobCostItemId: cid,
          requestedAmount: Math.round(n * 100) / 100,
        });
      }
    }
    const effectiveTotalAmt =
      allocPayload.length > 0
        ? Math.round(allocPayload.reduce((s, a) => s + a.requestedAmount, 0) * 100) / 100
        : amt;
    if (!formRequestedById) {
      setFormError("Please select the requesting employee.");
      return;
    }
    if (!formIouDate) {
      setFormError("Please select the IOU date.");
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      setFormError("Amount requested must be greater than 0.00.");
      return;
    }
    if (formPurpose.trim().length < 3) {
      setFormError("Please describe why the money is required (min 3 characters).");
      return;
    }

    setIsSaving(true);
    try {
      const url = editingIou ? `/api/ious/${editingIou.id}` : "/api/ious";
      const method = editingIou ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: formJobId,
          requestedById: formRequestedById,
          iouDate: formIouDate,
          amountRequested: effectiveTotalAmt,
          purpose: formPurpose.trim(),
          notes: formNotes.trim() || null,
          selectedCostItemIds,
          componentAllocations: allocPayload.length > 0 ? allocPayload : undefined,
          submitImmediately: !editingIou ? submitImmediately : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to save IOU.");
      }

      // If editing and user clicked "Save & Submit"
      if (editingIou && submitImmediately) {
        const wfRes = await fetch(`/api/ious/${editingIou.id}/workflow`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "SUBMIT" }),
        });
        const wfJson = await wfRes.json();
        if (!wfRes.ok || !wfJson.success) {
          throw new Error(wfJson?.error || "Saved changes, but failed to submit IOU.");
        }
      }

      showToast(
        editingIou ? "IOU Updated" : submitImmediately ? "IOU Submitted" : "Draft Saved",
        json.message || "IOU saved successfully.",
        "success"
      );
      setIsFormOpen(false);
      await fetchIous();
    } catch (err: any) {
      setFormError(err?.message || "Unable to save IOU.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportCsv = () => {
    const qs = new URLSearchParams({ export: "csv" });
    if (debouncedSearch) qs.set("search", debouncedSearch);
    if (jobFilter && jobFilter !== "all") qs.set("jobId", jobFilter);
    if (employeeFilter && employeeFilter !== "all") qs.set("requestedById", employeeFilter);
    if (statusFilter && statusFilter !== "all") qs.set("status", statusFilter);
    if (dateFrom) qs.set("dateFrom", dateFrom);
    if (dateTo) qs.set("dateTo", dateTo);
    window.open(`/api/ious?${qs.toString()}`, "_blank");
  };

  const handleResetFilters = () => {
    setSearch("");
    setDebouncedSearch("");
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
          You do not have permission to view IOU Management ({currentRole}).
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
            <Wallet className="h-5 w-5 text-[#2563EB]" />
            <span>IOU Management</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Issue and track employee Job cash advances (IOUs). Advances are accounted for only through approved settlements.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void fetchIous()}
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
              disabled={ious.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export CSV</span>
            </button>
          )}

          {canCreate && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Create IOU</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 block">Total Issued Advances</span>
          <span className="text-lg font-bold font-mono text-slate-900 mt-1 block">
            {formatCurrency(summary.totalIssued, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">
            {summary.pendingApprovalCount} awaiting approval • {summary.awaitingIssueCount} awaiting issue
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 block">Approved Settled Expenses</span>
          <span className="text-lg font-bold font-mono text-emerald-700 mt-1 block">
            {formatCurrency(summary.totalSettled, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">Posted to Job P&amp;L</span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 block">Cash Returned</span>
          <span className="text-lg font-bold font-mono text-blue-700 mt-1 block">
            {formatCurrency(summary.totalReturned, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">Unused advance refunded</span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 block">Unaccounted Balance</span>
          <span className="text-lg font-bold font-mono text-amber-700 mt-1 block">
            {formatCurrency(summary.totalRemaining, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">Pending settlement or return</span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-medium text-slate-500 block">Reimbursement Due</span>
          <span className="text-lg font-bold font-mono text-rose-700 mt-1 block">
            {formatCurrency(summary.totalReimbursementDue, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">Excess spent by employees</span>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-2xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div className="lg:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Search IOU # / Job / Employee / Purpose
            </label>
            <SearchField
              value={search}
              onChange={setSearch}
              placeholder="Search IOU-2026-..., Job code, employee..."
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
              ...metaJobs.map((j) => ({
                value: j.id,
                label: `${j.jobCode} — ${j.name}`,
              })),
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
              ...metaUsers.map((u) => ({
                value: u.id,
                label: u.name,
              })),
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
              { value: "ISSUED", label: "Issued" },
              { value: "PARTIALLY_SETTLED", label: "Partially Settled" },
              { value: "AWAITING_REIMBURSEMENT", label: "Awaiting Reimbursement" },
              { value: "SETTLED", label: "Settled" },
              { value: "REJECTED", label: "Rejected" },
              { value: "CANCELLED", label: "Cancelled" },
            ]}
          />

          <div className="flex items-end gap-2">
            <button
              type="button"
              onClick={handleResetFilters}
              className="h-9 px-3 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer w-full justify-center"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <FilterDate
            label="IOU Date From"
            value={dateFrom}
            onChange={(v) => {
              setDateFrom(v);
              setPage(1);
            }}
          />
          <FilterDate
            label="IOU Date To"
            value={dateTo}
            onChange={(v) => {
              setDateTo(v);
              setPage(1);
            }}
          />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
        {isLoading ? (
          <TableSkeleton rows={6} columns={9} />
        ) : ious.length === 0 ? (
          <div className="p-12 text-center space-y-2.5">
            <Wallet className="h-10 w-10 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-800">No IOU Records Found</p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Create an IOU request linked to an Approved Job to issue advances and track expenses via IOU Settlement.
            </p>
            {canCreate && (
              <button
                type="button"
                onClick={openCreateModal}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create First IOU</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">IOU Number</th>
                  <th className="px-4 py-3">Job</th>
                  <th className="px-4 py-3">Requested By</th>
                  <th className="px-4 py-3">Issued By</th>
                  <th className="px-4 py-3">IOU Date</th>
                  <th className="px-4 py-3 text-right">Amount Issued</th>
                  <th className="px-4 py-3 text-right">Settled</th>
                  <th className="px-4 py-3 text-right">Remaining</th>
                  <th className="px-4 py-3 text-center">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ious.map((iou) => {
                  const st = String(iou.status).toUpperCase();
                  const isSettleable = [
                    "ISSUED",
                    "PARTIALLY_SETTLED",
                    "AWAITING_REIMBURSEMENT",
                  ].includes(st);
                  return (
                    <tr key={iou.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <Link
                          href={`/admin/ious/${iou.id}`}
                          className="font-mono font-bold text-[#2563EB] hover:underline"
                        >
                          {iou.iouNumber}
                        </Link>
                        <div className="text-[10px] text-slate-400 truncate max-w-[160px]" title={iou.purpose}>
                          {iou.purpose}
                        </div>
                        {(iou.requestedComponents?.length || 0) > 0 && (
                          <span className="mt-0.5 inline-block px-1.5 py-0.2 rounded bg-indigo-50 border border-indigo-200 text-[10px] font-semibold text-indigo-700">
                            {iou.requestedComponents?.length} component
                            {iou.requestedComponents?.length === 1 ? "" : "s"}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Link
                          href={`/admin/jobs/${iou.jobId}`}
                          className="font-semibold text-slate-900 hover:text-blue-700 hover:underline block"
                        >
                          {iou.jobName}
                        </Link>
                        <span className="font-mono text-[10px] text-blue-700 bg-blue-50 px-1.5 py-0.2 rounded border border-blue-200">
                          {iou.jobCode}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 font-medium text-slate-800">
                          <User className="h-3.5 w-3.5 text-slate-400" />
                          <span>{iou.requestedByName}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                        {iou.issuedByName ? (
                          <div>
                            <div className="font-medium text-slate-800">{iou.issuedByName}</div>
                            {iou.issuedAt && (
                              <div className="text-[10px] text-slate-400 font-mono">
                                {iou.issuedAt.split("T")[0]}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">Not issued</span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700 whitespace-nowrap">
                        {iou.iouDate}
                      </td>
                      <td className="px-4 py-3 text-right font-mono whitespace-nowrap">
                        {iou.amountIssued > 0 ? (
                          <span className="font-bold text-slate-900">
                            {formatCurrency(iou.amountIssued)}
                          </span>
                        ) : (
                          <span className="text-slate-400" title="Requested amount (not yet issued)">
                            Req: {formatCurrency(iou.amountRequested)}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-emerald-700 whitespace-nowrap">
                        {formatCurrency(iou.totalSettledAmount)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono whitespace-nowrap">
                        {iou.reimbursementDue > 0 ? (
                          <span className="font-bold text-rose-700" title="Reimbursement due">
                            +{formatCurrency(iou.reimbursementDue)} Reimb.
                          </span>
                        ) : (
                          <span
                            className={`font-bold ${
                              iou.remainingBalance > 0 ? "text-amber-700" : "text-slate-500"
                            }`}
                          >
                            {formatCurrency(iou.remainingBalance)}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        <StatusBadge status={iou.status} />
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <Link
                            href={`/admin/ious/${iou.id}`}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 text-[11px] font-semibold"
                          >
                            <Eye className="h-3 w-3" />
                            <span>View</span>
                          </Link>
                          {canEdit && ["DRAFT", "REJECTED"].includes(st) && (
                            <button
                              type="button"
                              onClick={() => openEditModal(iou)}
                              className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 hover:text-blue-700 cursor-pointer"
                              title="Edit IOU"
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {canCreateSettlement && isSettleable && (
                            <Link
                              href={`/admin/iou-settlements/create?iouId=${iou.id}`}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-semibold"
                              title="Settle expenses for this IOU"
                            >
                              <Receipt className="h-3 w-3" />
                              <span>Settle</span>
                            </Link>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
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

      {/* Create / Edit IOU Modal */}
      <Modal
        isOpen={isFormOpen}
        onClose={() => !isSaving && setIsFormOpen(false)}
        title={editingIou ? `Edit IOU — ${editingIou.iouNumber}` : "Create New IOU Request"}
        description="Select an Approved Job, choose the individual components required, and enter the requested cash advance amount."
        maxWidth="5xl"
      >
        <div className="space-y-4 max-h-[82vh] overflow-y-auto pr-1">
          {formError && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
              {formError}
            </div>
          )}

          {/* Job Search & Selection */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Select Approved Job <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              value={jobSearchTerm}
              onChange={(e) => setJobSearchTerm(e.target.value)}
              placeholder="Filter Approved Jobs by code, name, or client..."
              className="h-8 w-full rounded-lg border border-slate-200 px-3 text-xs text-slate-800 focus:border-blue-500 focus:outline-none"
            />
            <select
              value={formJobId}
              onChange={(e) => handleSelectFormJob(e.target.value)}
              className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
            >
              <option value="">-- Select an Approved Job --</option>
              {filteredModalJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.jobCode} — {j.name} {j.clientName ? `(${j.clientName})` : ""}
                </option>
              ))}
            </select>
          </div>

          {/* Interactive Individual Job Component Selection */}
          <JobComponentSelector
            jobInfo={jobComponentsHeader}
            categories={jobCategories}
            selectedItemIds={selectedCostItemIds}
            onChangeSelectedItemIds={handleSelectedCostItemsChange}
            componentAllocations={componentAllocations}
            onChangeComponentAllocation={handleComponentAllocationChange}
            allowCustomAllocation={
              currentRole?.toLowerCase() === "admin" || can("ious", "overrideAdvanceAmount")
            }
            isLoading={isLoadingJobComponents}
            loadError={jobComponentsError}
          />

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Requested By / Assigned Employee <span className="text-rose-500">*</span>
              </label>
              <select
                value={formRequestedById}
                onChange={(e) => setFormRequestedById(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              >
                <option value="">-- Select Employee --</option>
                {metaUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.role})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                IOU Date <span className="text-rose-500">*</span>
              </label>
              <input
                type="date"
                value={formIouDate}
                onChange={(e) => setFormIouDate(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Total Amount Requested (LKR) <span className="text-rose-500">*</span>
              </label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={formAmountRequested}
                readOnly={totalJobComponentsCount > 0 && selectedCostItemIds.length > 0}
                onChange={(e) => setFormAmountRequested(e.target.value)}
                placeholder="e.g. 50000.00"
                className={`h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono text-slate-900 focus:border-blue-500 focus:outline-none ${
                  totalJobComponentsCount > 0 && selectedCostItemIds.length > 0
                    ? "bg-slate-50 font-bold"
                    : "bg-white"
                }`}
              />
              {totalJobComponentsCount > 0 && selectedCostItemIds.length > 0 && (
                <span className="text-[10px] text-blue-600 mt-0.5 block">
                  Auto-summed from selected component IOU amounts above
                </span>
              )}
            </div>
          </div>

          <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
            <strong>Summary:</strong> {selectedCostItemIds.length} Job component
            {selectedCostItemIds.length === 1 ? "" : "s"} selected • Requested Advance:{" "}
            <strong className="font-mono text-slate-900">
              {Number(formAmountRequested) > 0
                ? formatCurrency(Number(formAmountRequested), { showCurrencyPrefix: true })
                : "LKR 0.00"}
            </strong>
            . Original estimated costs are for reference only; a requested IOU never modifies quotation estimates or Job actual costs until settled.
          </p>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Purpose / Why Money is Required <span className="text-rose-500">*</span>
            </label>
            <textarea
              rows={2}
              value={formPurpose}
              onChange={(e) => setFormPurpose(e.target.value)}
              placeholder="e.g. Purchase electrical cables, switches, and site hardware for Job execution"
              className="w-full rounded-lg border border-slate-200 bg-white p-2.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Additional Notes
            </label>
            <textarea
              rows={2}
              value={formNotes}
              onChange={(e) => setFormNotes(e.target.value)}
              placeholder="Optional remarks or breakdown notes..."
              className="w-full rounded-lg border border-slate-200 bg-white p-2.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setIsFormOpen(false)}
              disabled={isSaving}
              className="h-9 px-3.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>

            <button
              type="button"
              onClick={() => void handleSaveIou(false)}
              disabled={isSaving}
              className="h-9 px-4 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              <span>Save as Draft</span>
            </button>

            {canSubmit && (
              <button
                type="button"
                onClick={() => void handleSaveIou(true)}
                disabled={isSaving}
                className="h-9 px-4 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                <span>Save &amp; Submit for Approval</span>
              </button>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}
