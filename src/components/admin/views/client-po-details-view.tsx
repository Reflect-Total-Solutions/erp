"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  FileCheck,
  Download,
  Edit2,
  XCircle,
  RotateCcw,
  ExternalLink,
  History,
  Loader2,
  Eye,
  FileText,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { Modal } from "@/components/admin/ui/modal";
import { StatusBadge } from "@/components/admin/ui/badge";
import { formatCurrency } from "@/lib/financial";
import type { ClientPo } from "@/types/admin";

export function ClientPoDetailsView({ clientPoId }: { clientPoId: string }) {
  const { can, showToast } = useAdminData();
  const canView = can("clientPos", "view");
  const canEdit = can("clientPos", "edit");
  const canCancel = can("clientPos", "cancel");
  const canDownload = can("clientPos", "downloadAttachment") || canView;

  const [po, setPo] = useState<ClientPo | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [signedPreviewUrl, setSignedPreviewUrl] = useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);

  // Edit / Cancel modal state
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [editPoNumber, setEditPoNumber] = useState("");
  const [editExpiryDate, setEditExpiryDate] = useState("");
  const [editPoValue, setEditPoValue] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [isCancelOpen, setIsCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const fetchDetails = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch(`/api/client-pos/${clientPoId}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to load Client PO.");
      }
      setPo(json.data);
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to load Client PO details.", "error");
    } finally {
      setIsLoading(false);
    }
  }, [clientPoId, showToast]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchDetails();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchDetails]);

  const handleOpenPreview = async () => {
    if (!po) return;
    try {
      const res = await fetch(`/api/client-pos/${po.id}/document?action=signed-url`);
      const json = await res.json();
      if (!res.ok || !json.success || !json.signedUrl) {
        throw new Error(json?.error || "Could not generate preview URL.");
      }
      setSignedPreviewUrl(json.signedUrl);
      setIsPreviewOpen(true);
    } catch (err: any) {
      showToast("Preview Error", err?.message || "Unable to preview document.", "error");
    }
  };

  const handleOpenEdit = () => {
    if (!po) return;
    setEditPoNumber(po.poNumber);
    setEditExpiryDate(po.expiryDate);
    setEditPoValue(String(po.poValue));
    setEditDescription(po.description || "");
    setIsEditOpen(true);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!po || isSaving) return;
    setIsSaving(true);
    try {
      const res = await fetch(`/api/client-pos/${po.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "UPDATE",
          poNumber: editPoNumber.trim(),
          expiryDate: editExpiryDate,
          poValue: Number(editPoValue),
          description: editDescription.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json?.error || "Update failed.");
      showToast("Client PO Updated", json.message, "success");
      setIsEditOpen(false);
      await fetchDetails();
    } catch (err: any) {
      showToast("Update Failed", err?.message || "Failed to update Client PO.", "error");
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancelOrRestore = async (action: "CANCEL" | "RESTORE") => {
    if (!po || isSaving) return;
    setIsSaving(true);
    try {
      const res = await fetch(`/api/client-pos/${po.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          reason: action === "CANCEL" ? cancelReason.trim() : "Restored from cancelled state",
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json?.error || "Action failed.");
      showToast("Status Updated", json.message, "success");
      setIsCancelOpen(false);
      setCancelReason("");
      await fetchDetails();
    } catch (err: any) {
      showToast("Action Failed", err?.message || "Operation failed.", "error");
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="p-12 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
        <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
        <span>Loading Client PO Details...</span>
      </div>
    );
  }

  if (!po) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center space-y-2">
        <p className="text-sm font-bold text-slate-900">Client PO Not Found</p>
        <Link href="/admin/client-pos" className="text-xs font-semibold text-blue-600 hover:underline">
          Return to Client PO List
        </Link>
      </div>
    );
  }

  const isCancelled = po.status === "CANCELLED";

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/admin/client-pos"
            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-xl font-bold text-slate-900 font-mono flex items-center gap-2">
                <FileCheck className="h-5 w-5 text-blue-600" />
                <span>{po.poNumber}</span>
              </h1>
              <StatusBadge status={po.status} />
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Client Purchase Order • Linked to Job{" "}
              <Link href={`/admin/jobs/${po.jobId}`} className="font-semibold text-blue-700 hover:underline">
                {po.jobCode} — {po.jobName}
              </Link>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {canDownload && (
            <>
              <button
                type="button"
                onClick={handleOpenPreview}
                className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Eye className="h-3.5 w-3.5 text-blue-600" />
                <span>Preview Document</span>
              </button>
              <a
                href={`/api/client-pos/${po.id}/document?action=download`}
                className="h-8 px-3 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] text-xs font-semibold text-white inline-flex items-center gap-1.5"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download Original File</span>
              </a>
            </>
          )}
          {canEdit && !isCancelled && (
            <button
              type="button"
              onClick={handleOpenEdit}
              className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Edit2 className="h-3.5 w-3.5" />
              <span>Edit Details</span>
            </button>
          )}
          {canCancel && !isCancelled && (
            <button
              type="button"
              onClick={() => setIsCancelOpen(true)}
              className="h-8 px-3 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-semibold text-rose-700 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <XCircle className="h-3.5 w-3.5" />
              <span>Cancel PO</span>
            </button>
          )}
          {canEdit && isCancelled && (
            <button
              type="button"
              onClick={() => void handleCancelOrRestore("RESTORE")}
              disabled={isSaving}
              className="h-8 px-3 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-xs font-semibold text-emerald-700 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Restore PO</span>
            </button>
          )}
        </div>
      </div>

      {/* Info Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-5 space-y-4 shadow-2xs">
          <h2 className="text-sm font-bold text-slate-900 border-b border-slate-100 pb-2">
            Client PO Information
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
            <div>
              <span className="text-[11px] text-slate-400 block">Client Name</span>
              <span className="font-semibold text-slate-900">{po.clientName || "—"}</span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">Client PO Value</span>
              <span className="font-mono font-bold text-blue-700 text-sm">
                {formatCurrency(po.poValue, { showCurrencyPrefix: true })}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">Expiry Date</span>
              <span className="font-mono font-bold text-slate-900">{po.expiryDate}</span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">PO Issue Date</span>
              <span className="font-mono text-slate-700">{po.poDate || "—"}</span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">Linked Job Value (Quotation)</span>
              <span className="font-mono font-semibold text-slate-800">
                {po.jobGrandTotal != null
                  ? formatCurrency(po.jobGrandTotal, { showCurrencyPrefix: true })
                  : "—"}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">Uploaded By</span>
              <span className="font-medium text-slate-800">{po.createdByName || "—"}</span>
            </div>
          </div>

          {po.description && (
            <div className="pt-2 border-t border-slate-100 text-xs">
              <span className="text-[11px] text-slate-400 block mb-1">Description / Notes</span>
              <p className="text-slate-700 whitespace-pre-wrap">{po.description}</p>
            </div>
          )}

          {po.cancellationReason && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
              <strong>Cancellation Reason:</strong> {po.cancellationReason}
            </div>
          )}
        </div>

        {/* Original File Card */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3 shadow-2xs">
          <h2 className="text-sm font-bold text-slate-900 border-b border-slate-100 pb-2 flex items-center gap-1.5">
            <FileText className="h-4 w-4 text-blue-600" />
            <span>Original Client PO File</span>
          </h2>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
            <p className="font-semibold text-slate-900 break-all">{po.originalFileName}</p>
            <p className="text-[11px] text-slate-500">
              Type: {po.fileType.toUpperCase()} • Size: {po.fileSize || "—"}
            </p>
            <p className="text-[10px] text-slate-400 font-mono break-all">
              Bucket: {po.bucketName}
            </p>
          </div>
          <Link
            href={`/admin/jobs/${po.jobId}`}
            className="w-full h-9 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-700 inline-flex items-center justify-center gap-1.5"
          >
            <span>Open Linked Job ({po.jobCode})</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>

      {/* Audit History */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
          <History className="h-4 w-4 text-slate-500" />
          <span>Audit Trail ({po.auditLogs?.length || 0})</span>
        </div>
        <div className="divide-y divide-slate-100 text-xs">
          {(po.auditLogs || []).map((log) => (
            <div key={log.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
              <div>
                <span className="font-bold text-slate-900 mr-2">{log.action}</span>
                <span className="text-slate-600">by {log.userName || "System"}</span>
                {log.reason && <span className="text-slate-500 ml-2">— {log.reason}</span>}
              </div>
              <span className="text-[11px] font-mono text-slate-400">
                {new Date(log.createdAt).toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Preview Modal */}
      <Modal
        isOpen={isPreviewOpen}
        onClose={() => setIsPreviewOpen(false)}
        title={`Document Preview — ${po.originalFileName}`}
        maxWidth="5xl"
      >
        {signedPreviewUrl ? (
          po.mimeType?.startsWith("image/") ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={signedPreviewUrl}
              alt={po.originalFileName}
              className="max-h-[75vh] mx-auto rounded-lg border border-slate-200"
            />
          ) : (
            <iframe
              src={signedPreviewUrl}
              title={po.originalFileName}
              className="w-full h-[75vh] rounded-lg border border-slate-200"
            />
          )
        ) : null}
      </Modal>

      {/* Edit Modal */}
      <Modal isOpen={isEditOpen} onClose={() => setIsEditOpen(false)} title="Edit Client PO Details" maxWidth="md">
        <form onSubmit={handleSaveEdit} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Client PO Number</label>
            <input
              type="text"
              value={editPoNumber}
              onChange={(e) => setEditPoNumber(e.target.value)}
              className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Expiry Date</label>
              <input
                type="date"
                value={editExpiryDate}
                onChange={(e) => setEditExpiryDate(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">PO Value (LKR)</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={editPoValue}
                onChange={(e) => setEditPoValue(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Description / Notes</label>
            <textarea
              rows={2}
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              className="w-full rounded-lg border border-slate-200 p-2.5 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setIsEditOpen(false)}
              className="h-8 px-3 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="h-8 px-4 rounded-lg bg-[#2563EB] text-xs font-semibold text-white"
            >
              Save Changes
            </button>
          </div>
        </form>
      </Modal>

      {/* Cancel Modal */}
      <Modal isOpen={isCancelOpen} onClose={() => setIsCancelOpen(false)} title="Cancel Client PO" maxWidth="md">
        <div className="space-y-3">
          <p className="text-xs text-slate-600">
            Provide a reason to cancel Client PO <strong>{po.poNumber}</strong>. Original files and audit logs remain archived.
          </p>
          <textarea
            rows={2}
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="Mandatory cancellation reason..."
            className="w-full rounded-lg border border-slate-200 p-2.5 text-xs"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsCancelOpen(false)}
              className="h-8 px-3 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700"
            >
              Back
            </button>
            <button
              type="button"
              disabled={isSaving || cancelReason.trim().length < 3}
              onClick={() => void handleCancelOrRestore("CANCEL")}
              className="h-8 px-4 rounded-lg bg-rose-600 text-xs font-semibold text-white disabled:opacity-50"
            >
              Confirm Cancel
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
