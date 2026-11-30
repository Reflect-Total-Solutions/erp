"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  FileCheck,
  Plus,
  Search,
  Eye,
  Download,
  Calendar,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
  Upload,
  Loader2,
  RotateCcw,
  Ban,
  ExternalLink,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { Modal } from "@/components/admin/ui/modal";
import { StatusBadge } from "@/components/admin/ui/badge";
import { Pagination } from "@/components/admin/ui/pagination";
import { SearchField } from "@/components/admin/ui/search-field";
import { TableSkeleton } from "@/components/ui/loading/table-skeleton";
import { formatCurrency } from "@/lib/financial";
import type { ClientPo, Job } from "@/types/admin";

function formatDaysLeft(days: number | null | undefined, status: string) {
  if (status === "CANCELLED") return "Cancelled";
  if (days === null || days === undefined) return "—";
  if (days < 0) return `Expired ${Math.abs(days)}d ago`;
  if (days === 0) return "Expires today";
  if (days <= 14) return `Expires in ${days}d`;
  return `${days}d left`;
}

export function ClientPosListView({ initialJobId = "" }: { initialJobId?: string }) {
  const { can, jobs, showToast } = useAdminData();
  const canView = can("clientPos", "view");
  const canCreate = can("clientPos", "create");
  const canDownload = can("clientPos", "downloadAttachment") || canView;

  const [clientPos, setClientPos] = useState<ClientPo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState({
    totalCount: 0,
    activeCount: 0,
    expiringSoonCount: 0,
    expiredCount: 0,
    cancelledCount: 0,
    activeTotalValue: 0,
  });

  // Filters
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [jobFilter, setJobFilter] = useState(initialJobId || "all");
  const [expiryFrom, setExpiryFrom] = useState("");
  const [expiryTo, setExpiryTo] = useState("");

  // Register Modal
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [formPoNumber, setFormPoNumber] = useState("");
  const [formJobId, setFormJobId] = useState(initialJobId || "");
  const [jobSearchTerm, setJobSearchTerm] = useState("");
  const [formPoDate, setFormPoDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [formExpiryDate, setFormExpiryDate] = useState("");
  const [formPoValue, setFormPoValue] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formFile, setFormFile] = useState<File | null>(null);
  const [formError, setFormError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  const eligibleJobs = useMemo(
    () =>
      (jobs || []).filter((j: Job) => {
        if (j.deletedAt || j.isDeleted) return false;
        const st = String(j.status || "").toUpperCase();
        return ["APPROVED", "ACTIVE", "INVOICE_GENERATED", "INVOICED"].includes(st);
      }),
    [jobs]
  );

  const filteredModalJobs = useMemo(() => {
    const q = jobSearchTerm.trim().toLowerCase();
    if (!q) return eligibleJobs;
    return eligibleJobs.filter(
      (j) =>
        (j.jobCode || "").toLowerCase().includes(q) ||
        j.name.toLowerCase().includes(q) ||
        (j.clientName || "").toLowerCase().includes(q)
    );
  }, [eligibleJobs, jobSearchTerm]);

  const fetchClientPos = useCallback(async () => {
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
      if (jobFilter && jobFilter !== "all") qs.set("jobId", jobFilter);
      if (expiryFrom) qs.set("expiryFrom", expiryFrom);
      if (expiryTo) qs.set("expiryTo", expiryTo);

      const res = await fetch(`/api/client-pos?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to load Client POs.");
      }
      setClientPos(json.data || []);
      setTotalItems(json.pagination?.totalItems ?? 0);
      setTotalPages(json.pagination?.totalPages ?? 1);
      if (json.summary) setSummary(json.summary);
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to load Client POs.", "error");
    } finally {
      setIsLoading(false);
    }
  }, [canView, page, pageSize, debouncedSearch, statusFilter, jobFilter, expiryFrom, expiryTo, showToast]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchClientPos();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchClientPos]);

  const openCreateModal = () => {
    setFormPoNumber("");
    setFormJobId(initialJobId || (jobFilter !== "all" ? jobFilter : "") || eligibleJobs[0]?.id || "");
    setJobSearchTerm("");
    setFormPoDate(new Date().toISOString().split("T")[0]);
    setFormExpiryDate("");
    setFormPoValue("");
    setFormDescription("");
    setFormFile(null);
    setFormError("");
    setIsCreateOpen(true);
  };

  const handleSubmitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setFormError("");

    if (!formPoNumber.trim() || formPoNumber.trim().length < 2) {
      setFormError("Client PO Number is required (minimum 2 characters).");
      return;
    }
    if (!formJobId) {
      setFormError("Please select an Approved / Active Job.");
      return;
    }
    if (!formExpiryDate) {
      setFormError("PO Expiry Date is required.");
      return;
    }
    const val = Number(formPoValue);
    if (!Number.isFinite(val) || val <= 0) {
      setFormError("PO Value must be greater than 0.00.");
      return;
    }
    if (!formFile) {
      setFormError("Original Client PO Document file is required.");
      return;
    }

    setIsSubmitting(true);
    try {
      const fd = new FormData();
      fd.append(
        "payload",
        JSON.stringify({
          poNumber: formPoNumber.trim(),
          jobId: formJobId,
          poDate: formPoDate || null,
          expiryDate: formExpiryDate,
          poValue: val,
          currency: "LKR",
          description: formDescription.trim() || null,
        })
      );
      fd.append("document", formFile);

      const res = await fetch("/api/client-pos", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to register Client PO.");
      }

      showToast("Client PO Registered", json.message || "Client PO saved.", "success");
      setIsCreateOpen(false);
      await fetchClientPos();
    } catch (err: any) {
      setFormError(err?.message || "Failed to register Client PO.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!canView) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
        <Ban className="h-8 w-8 text-rose-500 mx-auto mb-2" />
        <p className="text-sm font-bold text-slate-900">Access Restricted</p>
        <p className="text-xs text-slate-500 mt-1">
          You do not have permission to view Client POs.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <FileCheck className="h-5 w-5 text-[#2563EB]" />
            <span>Client PO Management</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Track official Purchase Orders received from clients for approved Jobs, store original PO documents, and monitor expiry dates. Distinct from Supplier POs.
          </p>
        </div>

        {canCreate && (
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 h-9 rounded-lg bg-[#2563EB] px-4 text-xs font-semibold text-white hover:bg-[#1d4ed8] shadow-2xs transition-colors cursor-pointer shrink-0"
          >
            <Plus className="h-4 w-4" />
            <span>Register Client PO</span>
          </button>
        )}
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-slate-500 block">
            Total Client POs
          </span>
          <span className="text-xl font-bold text-slate-900 mt-1 block">{summary.totalCount}</span>
        </div>
        <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-emerald-700 flex items-center gap-1">
            <CheckCircle2 className="h-3.5 w-3.5" /> Active
          </span>
          <span className="text-xl font-bold text-emerald-700 mt-1 block">{summary.activeCount}</span>
        </div>
        <div className="bg-white rounded-xl border border-amber-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-amber-700 flex items-center gap-1">
            <AlertTriangle className="h-3.5 w-3.5" /> Expiring Soon (≤14d)
          </span>
          <span className="text-xl font-bold text-amber-700 mt-1 block">
            {summary.expiringSoonCount}
          </span>
        </div>
        <div className="bg-white rounded-xl border border-rose-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-rose-700 flex items-center gap-1">
            <XCircle className="h-3.5 w-3.5" /> Expired
          </span>
          <span className="text-xl font-bold text-rose-700 mt-1 block">{summary.expiredCount}</span>
        </div>
        <div className="bg-white rounded-xl border border-blue-200 p-4 shadow-2xs col-span-2 lg:col-span-1">
          <span className="text-[11px] font-semibold uppercase text-blue-700 block">
            Active Client PO Value
          </span>
          <span className="text-lg font-bold font-mono text-blue-900 mt-1 block">
            {formatCurrency(summary.activeTotalValue, { showCurrencyPrefix: true })}
          </span>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div className="lg:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Search PO Number / Client / Job
            </label>
            <SearchField
              value={search}
              onChange={setSearch}
              placeholder="Search Client PO #, Job code, Client..."
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Linked Job
            </label>
            <select
              value={jobFilter}
              onChange={(e) => {
                setJobFilter(e.target.value);
                setPage(1);
              }}
              className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800"
            >
              <option value="all">All Jobs</option>
              {eligibleJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.jobCode} — {j.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Status
            </label>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="EXPIRING_SOON">Expiring Soon</option>
              <option value="EXPIRED">Expired</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Expiry From
            </label>
            <input
              type="date"
              value={expiryFrom}
              onChange={(e) => {
                setExpiryFrom(e.target.value);
                setPage(1);
              }}
              className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800"
            />
          </div>

          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                Expiry To
              </label>
              <input
                type="date"
                value={expiryTo}
                onChange={(e) => {
                  setExpiryTo(e.target.value);
                  setPage(1);
                }}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setStatusFilter("ALL");
                setJobFilter("all");
                setExpiryFrom("");
                setExpiryTo("");
                setPage(1);
              }}
              className="h-9 px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-600 cursor-pointer"
              title="Reset filters"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        {isLoading ? (
          <TableSkeleton rows={6} columns={7} />
        ) : clientPos.length === 0 ? (
          <div className="p-10 text-center space-y-2 text-slate-500">
            <FileCheck className="h-10 w-10 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-700">No Client POs Found</p>
            <p className="text-xs text-slate-500">
              Register a Client Purchase Order received from your customer to attach it to an approved Job.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Client PO #</th>
                  <th className="px-4 py-3">Linked Job</th>
                  <th className="px-4 py-3">Client</th>
                  <th className="px-4 py-3 text-right">PO Value</th>
                  <th className="px-4 py-3">Expiry Date</th>
                  <th className="px-4 py-3 text-center">Status</th>
                  <th className="px-4 py-3">Original Document</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {clientPos.map((po) => (
                  <tr key={po.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="px-4 py-3 font-mono font-bold text-blue-700 whitespace-nowrap">
                      <Link href={`/admin/client-pos/${po.id}`} className="hover:underline">
                        {po.poNumber}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/jobs/${po.jobId}`}
                        className="font-semibold text-slate-900 hover:text-blue-700 inline-flex items-center gap-1"
                      >
                        <span className="font-mono text-[11px] text-blue-600">{po.jobCode}</span>
                        <span className="truncate max-w-[180px]">— {po.jobName}</span>
                        <ExternalLink className="h-3 w-3 opacity-50" />
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{po.clientName || "—"}</td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                      {formatCurrency(po.poValue, { showCurrencyPrefix: true })}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="font-mono text-slate-800">{po.expiryDate}</div>
                      <div
                        className={`text-[10px] font-semibold ${
                          po.status === "EXPIRED"
                            ? "text-rose-600"
                            : po.status === "EXPIRING_SOON"
                            ? "text-amber-600"
                            : "text-slate-400"
                        }`}
                      >
                        {formatDaysLeft(po.daysUntilExpiry, po.status)}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-center whitespace-nowrap">
                      <StatusBadge status={po.status} />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span
                          className="text-[11px] text-slate-700 truncate max-w-[140px]"
                          title={po.originalFileName}
                        >
                          {po.originalFileName}
                        </span>
                        {canDownload && (
                          <a
                            href={`/api/client-pos/${po.id}/document?action=download`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-[10px] font-semibold text-slate-700"
                            title="Download original Client PO"
                          >
                            <Download className="h-3 w-3" />
                            <span>File</span>
                          </a>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <Link
                        href={`/admin/client-pos/${po.id}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
                      >
                        <Eye className="h-3.5 w-3.5" />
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

      {/* Create Client PO Modal */}
      <Modal
        isOpen={isCreateOpen}
        onClose={() => !isSubmitting && setIsCreateOpen(false)}
        title="Register Client PO"
        description="Upload an official Purchase Order received from the customer and link it to an Approved / Active Job."
        maxWidth="2xl"
      >
        <form onSubmit={handleSubmitCreate} className="space-y-4">
          {formError && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Client PO Number <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={formPoNumber}
                onChange={(e) => setFormPoNumber(e.target.value)}
                placeholder="e.g. CPO-ACME-2026-019"
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                PO Value (LKR) <span className="text-rose-500">*</span>
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={formPoValue}
                onChange={(e) => setFormPoValue(e.target.value)}
                placeholder="0.00"
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Linked Approved / Active Job <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              value={jobSearchTerm}
              onChange={(e) => setJobSearchTerm(e.target.value)}
              placeholder="Search jobs by code, title, or client..."
              className="h-8 w-full rounded-lg border border-slate-200 px-3 text-xs text-slate-800"
            />
            <select
              value={formJobId}
              onChange={(e) => setFormJobId(e.target.value)}
              className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
            >
              <option value="">-- Select Approved Job --</option>
              {filteredModalJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.jobCode} — {j.name} {j.clientName ? `(${j.clientName})` : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                PO Issue Date
              </label>
              <input
                type="date"
                value={formPoDate}
                onChange={(e) => setFormPoDate(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                PO Expiry Date <span className="text-rose-500">*</span>
              </label>
              <input
                type="date"
                value={formExpiryDate}
                onChange={(e) => setFormExpiryDate(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Original Client PO Document (PDF / Word / Image) <span className="text-rose-500">*</span>
            </label>
            <label className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/70 p-4 text-center cursor-pointer hover:border-blue-400 hover:bg-blue-50/30 transition-colors">
              <Upload className="h-5 w-5 text-blue-600 mb-1" />
              <span className="text-xs font-semibold text-slate-700">
                {formFile ? formFile.name : "Click to upload original Client PO document"}
              </span>
              <span className="text-[10px] text-slate-400 mt-0.5">
                Stored securely in private Supabase Storage • PDF, DOC, DOCX, PNG, JPG, WEBP (max 15MB)
              </span>
              <input
                type="file"
                accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.webp"
                onChange={(e) => setFormFile(e.target.files?.[0] || null)}
                className="hidden"
              />
            </label>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Description / Notes
            </label>
            <textarea
              rows={2}
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
              placeholder="Optional scope notes or customer billing terms..."
              className="w-full rounded-lg border border-slate-200 p-2.5 text-xs text-slate-900"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setIsCreateOpen(false)}
              disabled={isSubmitting}
              className="h-9 px-3.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="h-9 px-4 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileCheck className="h-3.5 w-3.5" />}
              <span>Register Client PO</span>
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
