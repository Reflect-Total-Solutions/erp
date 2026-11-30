"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  History,
  FileText,
  Download,
  ExternalLink,
  Loader2,
  ShieldAlert,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { ApprovalWorkflowTracker } from "@/components/admin/approvals/approval-workflow-tracker";
import { StatusBadge } from "@/components/admin/ui/badge";
import { formatCurrency } from "@/lib/financial";
import type { AdditionalCostApprovalItem } from "@/types/admin";

export function AdditionalApprovalDetailsView({ requestId }: { requestId: string }) {
  const { can, currentUserId, activeUserId, showToast } = useAdminData();
  const canApprove = can("additionalApprovals", "approve");
  const canPartial = can("additionalApprovals", "partiallyApprove") || canApprove;
  const canReject = can("additionalApprovals", "reject");

  const [item, setItem] = useState<AdditionalCostApprovalItem | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [mode, setMode] = useState<"APPROVE" | "PARTIAL_APPROVE" | "REJECT">("APPROVE");
  const [partialAmt, setPartialAmt] = useState("");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchItem = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch(`/api/additional-approvals/${requestId}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json?.error || "Request not found.");
      setItem(json.data);
      setPartialAmt((Number(json.data.additionalAmountRequested || 0) / 2).toFixed(2));
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to load details.", "error");
    } finally {
      setIsLoading(false);
    }
  }, [requestId, showToast]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchItem();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchItem]);

  const handleDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const payload: Record<string, any> = {
        action: mode,
        rejectionReason: reason.trim() || undefined,
        decisionNotes: notes.trim() || undefined,
      };
      if (mode === "PARTIAL_APPROVE") {
        payload.approvedAdditionalAmount = Number(partialAmt);
      }

      const res = await fetch(`/api/additional-approvals/${item.id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json?.error || "Failed to save decision.");
      showToast("Decision Recorded", json.message, "success");
      setReason("");
      setNotes("");
      await fetchItem();
    } catch (err: any) {
      showToast("Decision Error", err?.message || "Failed to process decision.", "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="p-12 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
        <Loader2 className="h-6 w-6 animate-spin text-amber-600" />
        <span>Loading Additional Cost Approval Request...</span>
      </div>
    );
  }

  if (!item) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center space-y-2">
        <p className="text-sm font-bold text-slate-900">Overrun Request Not Found</p>
        <Link href="/admin/additional-approvals" className="text-xs font-semibold text-blue-600 hover:underline">
          Back to Additional Approvals
        </Link>
      </div>
    );
  }

  const isOwnRequest = item.employeeId === currentUserId;
  const isPending = item.status === "PENDING";

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/admin/additional-approvals"
            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-xl font-bold text-slate-900 font-mono flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-600" />
                <span>{item.requestNumber}</span>
              </h1>
              <StatusBadge status={item.status} />
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Job{" "}
              <Link href={`/admin/jobs/${item.jobId}`} className="font-semibold text-blue-700 hover:underline">
                {item.jobCode} — {item.jobName}
              </Link>{" "}
              • IOU{" "}
              <Link href={`/admin/ious/${item.iouId}`} className="font-mono font-semibold text-blue-700 hover:underline">
                {item.iouNumber}
              </Link>{" "}
              • Settlement{" "}
              <Link href={`/admin/iou-settlements/${item.settlementId}`} className="font-mono font-semibold text-blue-700 hover:underline">
                {item.settlementNumber}
              </Link>
            </p>
          </div>
        </div>
      </div>

      {/* Metrics Comparison */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-slate-500 block">
            Approved IOU Baseline
          </span>
          <span className="text-lg font-bold font-mono text-slate-800 mt-1 block">
            {formatCurrency(item.approvedIouAmount, { showCurrencyPrefix: true })}
          </span>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-slate-500 block">
            Actual Settlement Expense
          </span>
          <span className="text-lg font-bold font-mono text-slate-900 mt-1 block">
            {formatCurrency(item.actualExpenseAmount, { showCurrencyPrefix: true })}
          </span>
        </div>
        <div className="bg-white rounded-xl border border-amber-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-amber-700 block">
            Overrun Requested
          </span>
          <span className="text-lg font-bold font-mono text-amber-700 mt-1 block">
            +{formatCurrency(item.additionalAmountRequested, { showCurrencyPrefix: true })}
          </span>
        </div>
        <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-emerald-700 block">
            Approved Overrun
          </span>
          <span className="text-lg font-bold font-mono text-emerald-700 mt-1 block">
            {formatCurrency(item.approvedAdditionalAmount, { showCurrencyPrefix: true })}
          </span>
        </div>
        <div className="bg-white rounded-xl border border-rose-200 p-4 shadow-2xs">
          <span className="text-[11px] font-semibold uppercase text-rose-700 block">
            Rejected Overrun
          </span>
          <span className="text-lg font-bold font-mono text-rose-700 mt-1 block">
            {formatCurrency(item.rejectedAdditionalAmount, { showCurrencyPrefix: true })}
          </span>
        </div>
      </div>

      {(item as any).dynamicApprovalWorkflow && (
        <ApprovalWorkflowTracker
          workflow={(item as any).dynamicApprovalWorkflow}
          currentUserId={activeUserId || currentUserId}
          canApprovePerm={
            canApprove || can("approvalStages", "approveAssignedStage")
          }
          canRejectPerm={
            canReject || can("approvalStages", "rejectAssignedStage")
          }
          onActionCompleted={() => {
            showToast("Additional Approval Updated", "Stage decision recorded.", "success");
            void fetchItem();
          }}
          showRecordLink={false}
          title={`Overrun Approval — ${(item as any).dynamicApprovalWorkflow.templateName}`}
        />
      )}

      {/* Component Info & Supporting Bills + Decision Form */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-5 space-y-4 shadow-2xs">
          <h2 className="text-sm font-bold text-slate-900 border-b border-slate-100 pb-2">
            Expense Line &amp; Overrun Details
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
            <div>
              <span className="text-[11px] text-slate-400 block">Component / Item</span>
              <span className="font-bold text-slate-900">{item.componentName}</span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">Employee</span>
              <span className="font-semibold text-slate-800">{item.employeeName || "—"}</span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">Expense Date</span>
              <span className="font-mono text-slate-700">{item.expenseDate || "—"}</span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">Vendor / Shop</span>
              <span className="text-slate-700">{item.vendorName || "—"}</span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">Receipt #</span>
              <span className="font-mono text-slate-700">{item.receiptNumber || "—"}</span>
            </div>
            <div>
              <span className="text-[11px] text-slate-400 block">Budget Classification</span>
              <span className="font-semibold text-slate-800">
                {item.isUnbudgeted ? "Unbudgeted Item" : "Budgeted Job Component"}
              </span>
            </div>
          </div>

          {item.expenseDescription && (
            <div className="text-xs pt-2 border-t border-slate-100">
              <span className="text-[11px] text-slate-400 block mb-1">Expense Description</span>
              <p className="text-slate-700">{item.expenseDescription}</p>
            </div>
          )}

          {(item.attachments || []).length > 0 && (
            <div className="pt-2 border-t border-slate-100 space-y-2">
              <span className="text-[11px] font-bold uppercase text-slate-500 block">
                Supporting Bills / Receipts ({item.attachments!.length})
              </span>
              <div className="flex flex-wrap gap-2">
                {item.attachments!.map((att) => (
                  <a
                    key={att.id}
                    href={`${att.fileUrl}?action=download`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-800"
                  >
                    <FileText className="h-3.5 w-3.5 text-blue-600" />
                    <span>{att.originalFileName || att.fileName}</span>
                    <Download className="h-3 w-3 text-slate-500" />
                  </a>
                ))}
              </div>
            </div>
          )}

          {item.rejectionReason && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
              <strong>Decision Reason:</strong> {item.rejectionReason}
            </div>
          )}
          {item.decisionNotes && (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
              <strong>Decision Notes:</strong> {item.decisionNotes}
            </div>
          )}
        </div>

        {/* Decision Panel */}
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3 shadow-2xs">
          <h2 className="text-sm font-bold text-slate-900 border-b border-slate-100 pb-2">
            Approval Decision
          </h2>
          {!isPending ? (
            <div className="space-y-2 text-xs text-slate-600">
              <p>
                Decided by <strong className="text-slate-900">{item.decidedByName || "System"}</strong>
              </p>
              {item.decidedAt && (
                <p className="font-mono text-[11px] text-slate-400">
                  {new Date(item.decidedAt).toLocaleString()}
                </p>
              )}
              <Link
                href={`/admin/iou-settlements/${item.settlementId}`}
                className="inline-flex items-center gap-1 text-blue-700 font-semibold hover:underline pt-2"
              >
                <span>View Full Settlement</span>
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          ) : isOwnRequest ? (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Segregation of Duties: You cannot approve, partially approve, or reject your own additional cost request.
              </span>
            </div>
          ) : !canApprove && !canPartial && !canReject ? (
            <p className="text-xs text-slate-500">
              You have read-only access and cannot authorize overrun requests.
            </p>
          ) : (
            <form onSubmit={handleDecision} className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-1.5">
                {canApprove && (
                  <button
                    type="button"
                    onClick={() => setMode("APPROVE")}
                    className={`py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer ${
                      mode === "APPROVE"
                        ? "bg-emerald-600 text-white border-emerald-600"
                        : "bg-white text-slate-700 border-slate-200"
                    }`}
                  >
                    Approve Full
                  </button>
                )}
                {canPartial && (
                  <button
                    type="button"
                    onClick={() => setMode("PARTIAL_APPROVE")}
                    className={`py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer ${
                      mode === "PARTIAL_APPROVE"
                        ? "bg-blue-600 text-white border-blue-600"
                        : "bg-white text-slate-700 border-slate-200"
                    }`}
                  >
                    Partial
                  </button>
                )}
                {canReject && (
                  <button
                    type="button"
                    onClick={() => setMode("REJECT")}
                    className={`py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer ${
                      mode === "REJECT"
                        ? "bg-rose-600 text-white border-rose-600"
                        : "bg-white text-slate-700 border-slate-200"
                    }`}
                  >
                    Reject
                  </button>
                )}
              </div>

              {mode === "PARTIAL_APPROVE" && (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Approved Overrun Amount (LKR)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    max={item.additionalAmountRequested - 0.01}
                    value={partialAmt}
                    onChange={(e) => setPartialAmt(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono font-bold"
                  />
                </div>
              )}

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                  {mode === "APPROVE" ? "Approval Notes" : "Mandatory Reason *"}
                </label>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Enter reason or comments..."
                  className="w-full rounded-lg border border-slate-200 p-2 text-xs"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className={`w-full h-9 rounded-lg text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                  mode === "APPROVE"
                    ? "bg-emerald-600 hover:bg-emerald-700"
                    : mode === "PARTIAL_APPROVE"
                    ? "bg-blue-600 hover:bg-blue-700"
                    : "bg-rose-600 hover:bg-rose-700"
                }`}
              >
                {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Submit Decision</span>
              </button>
            </form>
          )}
        </div>
      </div>

      {/* History Timeline */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
          <History className="h-4 w-4 text-slate-500" />
          <span>Overrun Decision History ({item.history?.length || 0})</span>
        </div>
        <div className="divide-y divide-slate-100 text-xs">
          {(item.history || []).map((h) => (
            <div key={h.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
              <div>
                <span className="font-bold text-slate-900 mr-2">{h.action}</span>
                <span className="text-slate-600">
                  {h.previousStatus} → <strong>{h.newStatus}</strong> by {h.userName || "System"}
                </span>
                {(h.reason || h.notes) && (
                  <p className="text-[11px] text-slate-500 mt-0.5">{h.reason || h.notes}</p>
                )}
              </div>
              <span className="text-[11px] font-mono text-slate-400">
                {new Date(h.createdAt).toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
