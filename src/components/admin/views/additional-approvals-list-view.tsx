"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
  Eye,
  RotateCcw,
  Ban,
  ExternalLink,
  Loader2,
  Sliders,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { Modal } from "@/components/admin/ui/modal";
import { StatusBadge } from "@/components/admin/ui/badge";
import { Pagination } from "@/components/admin/ui/pagination";
import { SearchField } from "@/components/admin/ui/search-field";
import { TableSkeleton } from "@/components/ui/loading/table-skeleton";
import { formatCurrency } from "@/lib/financial";
import type { AdditionalCostApprovalItem } from "@/types/admin";

export function AdditionalApprovalsListView() {
  const { can, currentUserId, showToast } = useAdminData();
  const canView = can("additionalApprovals", "view");
  const canApprove = can("additionalApprovals", "approve");
  const canPartial = can("additionalApprovals", "partiallyApprove") || canApprove;
  const canReject = can("additionalApprovals", "reject");

  const [items, setItems] = useState<AdditionalCostApprovalItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState({
    totalCount: 0,
    pendingCount: 0,
    pendingAmount: 0,
    approvedAdditionalTotal: 0,
    rejectedAdditionalTotal: 0,
  });

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");

  // Decision Modal
  const [activeItem, setActiveItem] = useState<AdditionalCostApprovalItem | null>(null);
  const [decisionMode, setDecisionMode] = useState<"APPROVE" | "PARTIAL_APPROVE" | "REJECT">("APPROVE");
  const [partialAmount, setPartialAmount] = useState("");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [isDeciding, setIsDeciding] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  const fetchItems = useCallback(async () => {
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
      if (statusFilter !== "ALL") qs.set("status", statusFilter);

      const res = await fetch(`/api/additional-approvals?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to load additional cost approvals.");
      }
      setItems(json.data || []);
      setTotalItems(json.pagination?.totalItems ?? 0);
      setTotalPages(json.pagination?.totalPages ?? 1);
      if (json.summary) setSummary(json.summary);
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to load Additional Approvals.", "error");
    } finally {
      setIsLoading(false);
    }
  }, [canView, page, pageSize, debouncedSearch, statusFilter, showToast]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchItems();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchItems]);

  const openDecisionModal = (
    item: AdditionalCostApprovalItem,
    mode: "APPROVE" | "PARTIAL_APPROVE" | "REJECT"
  ) => {
    setActiveItem(item);
    setDecisionMode(mode);
    setPartialAmount(
      mode === "PARTIAL_APPROVE"
        ? (item.additionalAmountRequested / 2).toFixed(2)
        : String(item.additionalAmountRequested)
    );
    setReason("");
    setNotes("");
  };

  const submitDecision = async () => {
    if (!activeItem || isDeciding) return;
    setIsDeciding(true);
    try {
      const payload: Record<string, any> = {
        action: decisionMode,
        rejectionReason: reason.trim() || undefined,
        decisionNotes: notes.trim() || undefined,
      };
      if (decisionMode === "PARTIAL_APPROVE") {
        payload.approvedAdditionalAmount = Number(partialAmount);
      }

      const res = await fetch(`/api/additional-approvals/${activeItem.id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to submit decision.");
      }
      showToast("Decision Saved", json.message, "success");
      setActiveItem(null);
      await fetchItems();
    } catch (err: any) {
      showToast("Action Failed", err?.message || "Decision failed.", "error");
    } finally {
      setIsDeciding(false);
    }
  };

  if (!canView) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
        <Ban className="h-8 w-8 text-rose-500 mx-auto mb-2" />
        <p className="text-sm font-bold text-slate-900">Access Restricted</p>
        <p className="text-xs text-slate-500 mt-1">
          You do not have permission to view Additional Cost Approvals.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div>
        <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
          <AlertTriangle className="h-5 w-5 text-amber-600" />
          <span>Additional Approval (IOU Settlement Overruns)</span>
        </h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Automatic exception approval queue for IOU settlement expenses exceeding component-wise approved IOU allocations. Actual incurred amounts remain preserved cleanly in Job P&amp;L without double counting.
        </p>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-amber-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-amber-700 flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" /> Pending Requests
          </span>
          <span className="text-xl font-bold text-amber-700 mt-1 block">{summary.pendingCount}</span>
          <span className="text-[11px] font-mono text-amber-800 block mt-0.5">
            {formatCurrency(summary.pendingAmount, { showCurrencyPrefix: true })}
          </span>
        </div>
        <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-emerald-700 flex items-center gap-1">
            <CheckCircle2 className="h-3.5 w-3.5" /> Approved Additional Cost
          </span>
          <span className="text-lg font-bold font-mono text-emerald-700 mt-1 block">
            {formatCurrency(summary.approvedAdditionalTotal, { showCurrencyPrefix: true })}
          </span>
        </div>
        <div className="bg-white rounded-xl border border-rose-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-rose-700 flex items-center gap-1">
            <XCircle className="h-3.5 w-3.5" /> Rejected Additional Cost
          </span>
          <span className="text-lg font-bold font-mono text-rose-700 mt-1 block">
            {formatCurrency(summary.rejectedAdditionalTotal, { showCurrencyPrefix: true })}
          </span>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-slate-500 block">
            Total Overrun Records
          </span>
          <span className="text-xl font-bold text-slate-900 mt-1 block">{summary.totalCount}</span>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Search Request # / Job / IOU / Component / Employee
            </label>
            <SearchField
              value={search}
              onChange={setSearch}
              placeholder="Search ACA-2026-..., IOU-..., component..."
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Status</label>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800"
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING">Pending Approval</option>
              <option value="APPROVED">Approved</option>
              <option value="PARTIALLY_APPROVED">Partially Approved</option>
              <option value="REJECTED">Rejected</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>
          <div>
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setStatusFilter("ALL");
                setPage(1);
              }}
              className="h-9 w-full px-3 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        {isLoading ? (
          <TableSkeleton rows={6} columns={8} />
        ) : items.length === 0 ? (
          <div className="p-10 text-center space-y-2 text-slate-500">
            <CheckCircle2 className="h-10 w-10 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-700">
              No Additional Cost Overrun Requests
            </p>
            <p className="text-xs text-slate-500">
              Overrun approval requests are created automatically when submitted IOU settlements exceed approved IOU component allocations.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Request #</th>
                  <th className="px-4 py-3">Job / IOU / Settlement</th>
                  <th className="px-4 py-3">Component</th>
                  <th className="px-4 py-3">Employee</th>
                  <th className="px-4 py-3 text-right">Approved IOU</th>
                  <th className="px-4 py-3 text-right">Actual Spent</th>
                  <th className="px-4 py-3 text-right">Overrun Requested</th>
                  <th className="px-4 py-3 text-center">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((it) => {
                  const isOwnRequest = it.employeeId === currentUserId;
                  const canAct = it.status === "PENDING" && !isOwnRequest && (canApprove || canPartial || canReject);
                  return (
                    <tr key={it.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-4 py-3 font-mono font-bold text-blue-700 whitespace-nowrap">
                        <Link href={`/admin/additional-approvals/${it.id}`} className="hover:underline">
                          {it.requestNumber}
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">
                          <Link href={`/admin/jobs/${it.jobId}`} className="hover:text-blue-700">
                            {it.jobCode}
                          </Link>{" "}
                          •{" "}
                          <Link href={`/admin/ious/${it.iouId}`} className="font-mono text-blue-700 hover:underline">
                            {it.iouNumber}
                          </Link>
                        </div>
                        <Link
                          href={`/admin/iou-settlements/${it.settlementId}`}
                          className="text-[11px] font-mono text-slate-500 hover:text-blue-700 inline-flex items-center gap-1"
                        >
                          <span>{it.settlementNumber}</span>
                          <ExternalLink className="h-2.5 w-2.5" />
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{it.componentName}</div>
                        {it.isUnbudgeted && (
                          <span className="inline-block px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                            Unbudgeted Item
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{it.employeeName || "—"}</td>
                      <td className="px-4 py-3 text-right font-mono text-slate-600 whitespace-nowrap">
                        {formatCurrency(it.approvedIouAmount)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                        {formatCurrency(it.actualExpenseAmount)}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="font-mono font-bold text-amber-700">
                          +{formatCurrency(it.additionalAmountRequested)}
                        </div>
                        {it.approvedAdditionalAmount > 0 && it.status === "PARTIALLY_APPROVED" && (
                          <div className="text-[10px] font-mono text-emerald-700">
                            Appr: {formatCurrency(it.approvedAdditionalAmount)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        <StatusBadge status={it.status} />
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <Link
                            href={`/admin/additional-approvals/${it.id}`}
                            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
                            title="Inspect Details & Receipt"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </Link>
                          {canAct && canApprove && (
                            <button
                              type="button"
                              onClick={() => openDecisionModal(it, "APPROVE")}
                              className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Approve
                            </button>
                          )}
                          {canAct && canPartial && (
                            <button
                              type="button"
                              onClick={() => openDecisionModal(it, "PARTIAL_APPROVE")}
                              className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Partial
                            </button>
                          )}
                          {canAct && canReject && (
                            <button
                              type="button"
                              onClick={() => openDecisionModal(it, "REJECT")}
                              className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold cursor-pointer"
                            >
                              Reject
                            </button>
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

      {/* Decision Modal */}
      <Modal
        isOpen={Boolean(activeItem)}
        onClose={() => !isDeciding && setActiveItem(null)}
        title={
          activeItem
            ? `${
                decisionMode === "APPROVE"
                  ? "Approve"
                  : decisionMode === "PARTIAL_APPROVE"
                  ? "Partially Approve"
                  : "Reject"
              } Overrun — ${activeItem.requestNumber}`
            : ""
        }
        maxWidth="md"
      >
        {activeItem && (
          <div className="space-y-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="font-semibold text-slate-900">{activeItem.componentName}</div>
              <div className="font-mono text-[11px] text-slate-600">
                Approved IOU: {formatCurrency(activeItem.approvedIouAmount)} • Actual Expense:{" "}
                {formatCurrency(activeItem.actualExpenseAmount)} • Requested Overrun:{" "}
                <strong className="text-amber-700">
                  {formatCurrency(activeItem.additionalAmountRequested)}
                </strong>
              </div>
            </div>

            {decisionMode === "PARTIAL_APPROVE" && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Approved Additional Amount (LKR) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={activeItem.additionalAmountRequested - 0.01}
                  value={partialAmount}
                  onChange={(e) => setPartialAmount(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono font-bold"
                />
                <p className="text-[10px] text-slate-500 mt-1">
                  Rejected remainder will be{" "}
                  {formatCurrency(
                    Math.max(0, activeItem.additionalAmountRequested - (Number(partialAmount) || 0)),
                    { showCurrencyPrefix: true }
                  )}
                  .
                </p>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {decisionMode === "APPROVE" ? "Approval Notes (Optional)" : "Mandatory Reason *"}
              </label>
              <textarea
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={
                  decisionMode === "REJECT"
                    ? "Explain why the overrun cost is rejected..."
                    : decisionMode === "PARTIAL_APPROVE"
                    ? "Explain why only part of the overrun is approved..."
                    : "Optional approval comments..."
                }
                className="w-full rounded-lg border border-slate-200 p-2.5 text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setActiveItem(null)}
                disabled={isDeciding}
                className="h-8 px-3 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeciding}
                onClick={() => void submitDecision()}
                className={`h-8 px-4 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                  decisionMode === "APPROVE"
                    ? "bg-emerald-600 hover:bg-emerald-700"
                    : decisionMode === "PARTIAL_APPROVE"
                    ? "bg-blue-600 hover:bg-blue-700"
                    : "bg-rose-600 hover:bg-rose-700"
                }`}
              >
                {isDeciding && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Confirm Decision</span>
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
