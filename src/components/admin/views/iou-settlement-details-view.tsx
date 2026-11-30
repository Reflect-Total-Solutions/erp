"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  Download,
  Edit2,
  Eye,
  FileText,
  Loader2,
  Plus,
  Receipt,
  RefreshCw,
  Send,
  ShieldAlert,
  Tag,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { ApprovalWorkflowTracker } from "@/components/admin/approvals/approval-workflow-tracker";
import { StatusBadge } from "@/components/admin/ui/badge";
import { Modal } from "@/components/admin/ui/modal";
import {
  AttachmentPreviewModal,
  PreviewableAttachment,
} from "@/components/admin/modals/attachment-preview-modal";
import { DashboardSkeleton } from "@/components/ui/loading/dashboard-skeleton";
import { formatCurrency } from "@/lib/financial";
import { getFileCategory } from "@/lib/file-validation";
import { IouSettlement } from "@/types/admin";

export function IouSettlementDetailsView({ settlementId }: { settlementId: string }) {
  const { can, showToast, currentRole, currentUserId, activeUserId } = useAdminData();

  const canView = can("iouSettlements", "view");
  const canEdit = can("iouSettlements", "edit");
  const canSubmit = can("iouSettlements", "submit");
  const canApprove = can("iouSettlements", "approve");
  const canReject = can("iouSettlements", "reject");
  const canCancel = can("iouSettlements", "cancel");
  const canUpload = can("iouSettlements", "uploadAttachment");
  const canDownload = can("iouSettlements", "downloadAttachment");
  const canDeleteAtt = can("iouSettlements", "deleteAttachment");

  const [settlement, setSettlement] = useState<IouSettlement | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busyAction, setBusyAction] = useState(false);

  const [workflowModal, setWorkflowModal] = useState<
    null | "SUBMIT" | "APPROVE" | "REJECT" | "CANCEL"
  >(null);
  const [wfReason, setWfReason] = useState("");
  const [wfNotes, setWfNotes] = useState("");

  const [uploadingForLineId, setUploadingForLineId] = useState<string | null>(null);
  const [previewAttachment, setPreviewAttachment] =
    useState<PreviewableAttachment | null>(null);

  const fetchSettlement = useCallback(async () => {
    if (!canView || !settlementId) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setLoadError("");
    try {
      const res = await fetch(`/api/iou-settlements/${settlementId}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to load settlement.");
      }
      setSettlement(json.data);
    } catch (err: any) {
      setLoadError(err?.message || "Unable to load settlement.");
    } finally {
      setIsLoading(false);
    }
  }, [canView, settlementId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchSettlement();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchSettlement]);

  const handleWorkflow = async () => {
    if (!settlement || !workflowModal || busyAction) return;
    if ((workflowModal === "REJECT" || workflowModal === "CANCEL") && wfReason.trim().length < 3) {
      showToast("Validation", "A reason (min 3 characters) is mandatory.", "error");
      return;
    }

    setBusyAction(true);
    try {
      const res = await fetch(`/api/iou-settlements/${settlement.id}/workflow`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: workflowModal,
          reason: wfReason.trim() || undefined,
          notes: wfNotes.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Workflow action failed.");
      }
      showToast("Settlement Updated", json.message, "success");
      setWorkflowModal(null);
      await fetchSettlement();
    } catch (err: any) {
      showToast("Action Failed", err?.message || "Could not update settlement.", "error");
    } finally {
      setBusyAction(false);
    }
  };

  const handleUploadAttachment = async (files: FileList | null, expenseItemId?: string) => {
    if (!settlement || !files || files.length === 0) return;
    setUploadingForLineId(expenseItemId || "settlement");
    try {
      const fd = new FormData();
      if (expenseItemId) fd.append("expenseItemId", expenseItemId);
      Array.from(files).forEach((f) => fd.append("files", f));
      const res = await fetch(`/api/iou-settlements/${settlement.id}/attachments`, {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to upload bill.");
      }
      showToast("Uploaded", json.message, "success");
      await fetchSettlement();
    } catch (err: any) {
      showToast("Upload Failed", err?.message || "Failed to upload bill.", "error");
    } finally {
      setUploadingForLineId(null);
    }
  };

  const handleDeleteAttachment = async (attId: string, fileName: string) => {
    if (!window.confirm(`Delete attachment "${fileName}"?`)) return;
    try {
      const res = await fetch(`/api/iou-settlements/attachments/${attId}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to delete attachment.");
      }
      showToast("Deleted", json.message, "success");
      await fetchSettlement();
    } catch (err: any) {
      showToast("Delete Blocked", err?.message || "Could not delete attachment.", "error");
    }
  };

  const handlePreview = async (attId: string, fileName: string, fileSize?: string) => {
    try {
      const res = await fetch(`/api/iou-settlements/attachments/${attId}?action=signed-url`);
      const json = await res.json();
      if (!res.ok || !json.success || !json.signedUrl) {
        showToast("Preview Error", json?.error || "Unable to preview file.", "error");
        return;
      }
      setPreviewAttachment({
        name: json.fileName || fileName,
        url: json.signedUrl,
        category: getFileCategory(json.fileName || fileName),
        size: json.fileSize || fileSize,
      });
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to open preview.", "error");
    }
  };

  if (!canView) {
    return (
      <div className="p-10 bg-white rounded-2xl border border-slate-200 text-center max-w-lg mx-auto mt-8">
        <ShieldAlert className="h-10 w-10 text-rose-500 mx-auto mb-3" />
        <h2 className="text-base font-bold text-slate-900">Access Restricted</h2>
        <p className="text-xs text-slate-500 mt-1">
          You lack permission to view IOU Settlements ({currentRole}).
        </p>
      </div>
    );
  }

  if (isLoading) return <DashboardSkeleton cardCount={4} />;

  if (loadError || !settlement) {
    return (
      <div className="p-10 bg-white rounded-2xl border border-slate-200 text-center max-w-lg mx-auto mt-8 space-y-3">
        <AlertCircle className="h-10 w-10 text-rose-500 mx-auto" />
        <h2 className="text-base font-bold text-slate-900">Unable to Load Settlement</h2>
        <p className="text-xs text-slate-500">{loadError || "Settlement not found."}</p>
        <Link
          href="/admin/iou-settlements"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 text-xs font-semibold text-slate-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to IOU Settlements</span>
        </Link>
      </div>
    );
  }

  const st = String(settlement.status).toUpperCase();

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-3 border-b border-slate-200">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <Link
              href="/admin/iou-settlements"
              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <h1 className="text-xl font-bold text-slate-900 font-mono">
              {settlement.settlementNumber}
            </h1>
            <StatusBadge status={settlement.status} />
            {settlement.requiresReapproval && (
              <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-bold">
                Re-Approval Required
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">
            IOU:{" "}
            <Link
              href={`/admin/ious/${settlement.iouId}`}
              className="font-mono font-bold text-blue-600 hover:underline"
            >
              {settlement.iouNumber}
            </Link>{" "}
            • Job:{" "}
            <Link
              href={`/admin/jobs/${settlement.jobId}`}
              className="font-semibold text-blue-600 hover:underline"
            >
              {settlement.jobCode} — {settlement.jobName}
            </Link>{" "}
            • Employee: <strong className="text-slate-800">{settlement.employeeName}</strong>
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void fetchSettlement()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>

          {canEdit && st !== "CANCELLED" && (
            <Link
              href={`/admin/iou-settlements/${settlement.id}/edit`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700"
            >
              <Edit2 className="h-3.5 w-3.5" />
              <span>{st === "APPROVED" ? "Edit (Requires Re-Approval)" : "Edit"}</span>
            </Link>
          )}

          {canSubmit && ["DRAFT", "REJECTED"].includes(st) && (
            <button
              type="button"
              onClick={() => {
                setWfReason("");
                setWfNotes("");
                setWorkflowModal("SUBMIT");
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Submit for Approval</span>
            </button>
          )}

          {canApprove && st === "SUBMITTED" && (
            <button
              type="button"
              onClick={() => {
                setWfReason("");
                setWfNotes("");
                setWorkflowModal("APPROVE");
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Approve Settlement</span>
            </button>
          )}

          {canReject && st === "SUBMITTED" && (
            <button
              type="button"
              onClick={() => {
                setWfReason("");
                setWfNotes("");
                setWorkflowModal("REJECT");
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              <XCircle className="h-3.5 w-3.5" />
              <span>Reject</span>
            </button>
          )}

          {canCancel && st !== "CANCELLED" && (
            <button
              type="button"
              onClick={() => {
                setWfReason("");
                setWfNotes("");
                setWorkflowModal("CANCEL");
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 cursor-pointer"
            >
              <Ban className="h-3.5 w-3.5" />
              <span>Cancel</span>
            </button>
          )}
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] text-slate-500 block">This Settlement Total</span>
          <span className="text-lg font-bold font-mono text-slate-900 mt-1 block">
            {formatCurrency(settlement.totalExpenseAmount, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">
            {st === "APPROVED"
              ? "Included in Job P&L"
              : "Excluded from Job P&L until Approved"}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] text-slate-500 block">IOU Amount Issued</span>
          <span className="text-lg font-bold font-mono text-blue-700 mt-1 block">
            {formatCurrency(settlement.iouAmountIssued || 0, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">IOU {settlement.iouNumber}</span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] text-slate-500 block">IOU Returned Cash</span>
          <span className="text-lg font-bold font-mono text-indigo-700 mt-1 block">
            {formatCurrency(settlement.amountReturnedOnIou || 0, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">
            Rem. Balance: {formatCurrency(settlement.iouRemainingBalance || 0)}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] text-slate-500 block">Reimbursement Due</span>
          <span
            className={`text-lg font-bold font-mono mt-1 block ${
              (settlement.reimbursementDueOnIou || 0) > 0 ? "text-rose-700" : "text-emerald-700"
            }`}
          >
            {formatCurrency(settlement.reimbursementDueOnIou || 0, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">
            Date: {settlement.settlementDate}
          </span>
        </div>
      </div>

      {/* Notices */}
      {settlement.rejectionReason && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
          <strong>Rejection Reason:</strong> {settlement.rejectionReason}
        </div>
      )}
      {settlement.cancellationReason && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
          <strong>Cancellation Reason:</strong> {settlement.cancellationReason}
        </div>
      )}
      {settlement.reapprovalReason && (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
          <strong>Edit / Re-Approval Reason:</strong> {settlement.reapprovalReason}
        </div>
      )}

      {(settlement as any).dynamicApprovalWorkflow && (
        <ApprovalWorkflowTracker
          workflow={(settlement as any).dynamicApprovalWorkflow}
          currentUserId={activeUserId || currentUserId}
          canApprovePerm={
            canApprove || can("approvalStages", "approveAssignedStage")
          }
          canRejectPerm={
            canReject || can("approvalStages", "rejectAssignedStage")
          }
          onActionCompleted={() => {
            showToast("Settlement Workflow Updated", "Stage decision recorded.", "success");
            void fetchSettlement();
          }}
          showRecordLink={false}
        />
      )}

      {(settlement.additionalApprovals || []).length > 0 && (
        <div className="bg-white rounded-xl border border-amber-200 overflow-hidden shadow-2xs">
          <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex items-center justify-between">
            <span className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              Additional Cost Overrun Approvals ({settlement.additionalApprovals!.length})
            </span>
            <Link
              href="/admin/additional-approvals"
              className="text-[11px] font-semibold text-blue-700 hover:underline"
            >
              Open Additional Approval Queue →
            </Link>
          </div>
          <div className="divide-y divide-amber-100 text-xs">
            {settlement.additionalApprovals!.map((aa) => (
              <div
                key={aa.id}
                className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <Link
                    href={`/admin/additional-approvals/${aa.id}`}
                    className="font-mono font-bold text-blue-700 hover:underline mr-2"
                  >
                    {aa.requestNumber}
                  </Link>
                  <span className="font-semibold text-slate-900">{aa.componentName}</span>
                  <span className="text-[11px] text-slate-500 ml-2 font-mono">
                    Approved Baseline: {formatCurrency(aa.approvedIouAmount)} | Actual:{" "}
                    {formatCurrency(aa.actualExpenseAmount)} | Overrun:{" "}
                    <strong className="text-amber-700">
                      {formatCurrency(aa.additionalAmountRequested)}
                    </strong>
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {aa.approvedAdditionalAmount > 0 && (
                    <span className="text-[11px] font-mono font-bold text-emerald-700">
                      Approved: {formatCurrency(aa.approvedAdditionalAmount)}
                    </span>
                  )}
                  <StatusBadge status={aa.status} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Expense Lines Table */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Expense Breakdown ({settlement.items?.length || 0} line items)
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">#</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Component &amp; Type</th>
                <th className="px-4 py-3">Description &amp; Vendor</th>
                <th className="px-4 py-3 text-right">Qty × Rate</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3">Bills / Receipts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(settlement.items || []).map((it) => (
                <tr key={it.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-slate-500">{it.rowNumber}</td>
                  <td className="px-4 py-3 font-mono text-slate-700 whitespace-nowrap">
                    {it.expenseDate}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900">{it.componentName}</div>
                    <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                      {it.isUnbudgeted ? (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-bold">
                          <Tag className="h-2.5 w-2.5" />
                          UNBUDGETED {it.expenseClassification ? `• ${it.expenseClassification}` : ""}
                        </span>
                      ) : (
                        <span className="px-1.5 py-0.2 rounded bg-blue-50 border border-blue-200 text-blue-800 text-[10px] font-semibold">
                          Budgeted: {it.jobCostCategoryName || "Job Item"}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 max-w-xs">
                    <div className="font-medium text-slate-800">{it.description}</div>
                    {(it.vendorName || it.receiptNumber) && (
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {it.vendorName ? `Vendor: ${it.vendorName}` : ""}{" "}
                        {it.receiptNumber ? `• Receipt #${it.receiptNumber}` : ""}
                      </div>
                    )}
                    {it.notes && <div className="text-[10px] text-slate-400 mt-0.5">{it.notes}</div>}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-slate-600 whitespace-nowrap">
                    {it.quantity != null && it.unitPrice != null
                      ? `${it.quantity} × ${formatCurrency(it.unitPrice)}`
                      : "—"}
                  </td>
                  <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                    {formatCurrency(it.amount, { showCurrencyPrefix: true })}
                  </td>
                  <td className="px-4 py-3">
                    <div className="space-y-1">
                      {(it.attachments || []).map((att) => (
                        <div key={att.id} className="flex items-center gap-1.5">
                          {canDownload && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  void handlePreview(att.id, att.fileName, att.fileSize)
                                }
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 text-[10px] font-semibold cursor-pointer"
                              >
                                <Eye className="h-3 w-3" />
                                <span className="truncate max-w-[110px]">{att.fileName}</span>
                              </button>
                              <a
                                href={`/api/iou-settlements/attachments/${att.id}?action=download`}
                                className="p-0.5 text-slate-500 hover:text-emerald-700"
                                title="Download"
                              >
                                <Download className="h-3 w-3" />
                              </a>
                            </>
                          )}
                          {canDeleteAtt && st !== "APPROVED" && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteAttachment(att.id, att.fileName)}
                              className="p-0.5 text-rose-500 hover:text-rose-700 cursor-pointer"
                              title="Delete attachment"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      ))}

                      {canUpload && st !== "CANCELLED" && (
                        <label className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-600 hover:text-blue-700 cursor-pointer">
                          {uploadingForLineId === it.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Upload className="h-3 w-3" />
                          )}
                          <span>Attach Bill</span>
                          <input
                            type="file"
                            multiple
                            accept=".pdf,.jpg,.jpeg,.png,.webp"
                            onChange={(e) => void handleUploadAttachment(e.target.files, it.id)}
                            className="hidden"
                          />
                        </label>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Settlement-Level Supporting Documents & Audit History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold uppercase text-slate-700">
              Settlement-Level Documents ({settlement.attachments?.length || 0})
            </h4>
            {canUpload && st !== "CANCELLED" && (
              <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold text-slate-700 cursor-pointer">
                {uploadingForLineId === "settlement" ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Plus className="h-3 w-3" />
                )}
                <span>Upload Doc</span>
                <input
                  type="file"
                  multiple
                  accept=".pdf,.jpg,.jpeg,.png,.webp"
                  onChange={(e) => void handleUploadAttachment(e.target.files)}
                  className="hidden"
                />
              </label>
            )}
          </div>

          {(settlement.attachments || []).length === 0 ? (
            <p className="text-xs text-slate-400">No settlement-level documents uploaded.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {(settlement.attachments || []).map((att) => (
                <div key={att.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-800 truncate">{att.fileName}</p>
                    <p className="text-[10px] text-slate-400">{att.fileSize}</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {canDownload && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handlePreview(att.id, att.fileName, att.fileSize)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 text-blue-700 text-[11px] font-semibold cursor-pointer"
                        >
                          <Eye className="h-3 w-3" />
                          <span>Preview</span>
                        </button>
                        <a
                          href={`/api/iou-settlements/attachments/${att.id}?action=download`}
                          className="p-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-50"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </a>
                      </>
                    )}
                    {canDeleteAtt && st !== "APPROVED" && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteAttachment(att.id, att.fileName)}
                        className="p-1 rounded text-rose-500 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
          <h4 className="text-xs font-bold uppercase text-slate-700">
            Settlement Audit History ({settlement.auditLogs?.length || 0})
          </h4>
          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {(settlement.auditLogs || []).map((l) => (
              <div key={l.id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900">{l.action}</span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {l.createdAt.replace("T", " ").slice(0, 16)}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 mt-0.5">Actor: {l.userName || "System"}</p>
                {l.reason && <p className="text-[11px] text-rose-700 mt-1">Reason: {l.reason}</p>}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Workflow Confirmation Modal */}
      <Modal
        isOpen={Boolean(workflowModal)}
        onClose={() => !busyAction && setWorkflowModal(null)}
        title={
          workflowModal === "APPROVE"
            ? `Approve Settlement ${settlement.settlementNumber}`
            : workflowModal === "REJECT"
            ? `Reject Settlement ${settlement.settlementNumber}`
            : workflowModal === "CANCEL"
            ? `Cancel Settlement ${settlement.settlementNumber}`
            : `Submit Settlement ${settlement.settlementNumber}`
        }
        maxWidth="md"
      >
        <div className="space-y-3">
          {workflowModal === "APPROVE" && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
              Approving this settlement posts{" "}
              <strong>
                {formatCurrency(settlement.totalExpenseAmount, { showCurrencyPrefix: true })}
              </strong>{" "}
              to Job Actual Cost &amp; Profit &amp; Loss and recalculates IOU {settlement.iouNumber}.
            </div>
          )}

          {(workflowModal === "REJECT" || workflowModal === "CANCEL") && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Reason <span className="text-rose-500">*</span>
              </label>
              <textarea
                rows={2}
                value={wfReason}
                onChange={(e) => setWfReason(e.target.value)}
                placeholder="Mandatory reason..."
                className="w-full rounded-lg border border-slate-200 p-2.5 text-xs"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
            <textarea
              rows={2}
              value={wfNotes}
              onChange={(e) => setWfNotes(e.target.value)}
              placeholder="Optional remarks..."
              className="w-full rounded-lg border border-slate-200 p-2.5 text-xs"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setWorkflowModal(null)}
              className="h-9 px-3 rounded-lg border border-slate-200 text-xs font-semibold cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleWorkflow()}
              className={`h-9 px-4 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                workflowModal === "REJECT" || workflowModal === "CANCEL"
                  ? "bg-rose-600 hover:bg-rose-700"
                  : "bg-[#2563EB] hover:bg-[#1d4ed8]"
              }`}
            >
              {busyAction && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Confirm</span>
            </button>
          </div>
        </div>
      </Modal>

      <AttachmentPreviewModal
        isOpen={Boolean(previewAttachment)}
        onClose={() => setPreviewAttachment(null)}
        attachment={previewAttachment}
      />
    </div>
  );
}
