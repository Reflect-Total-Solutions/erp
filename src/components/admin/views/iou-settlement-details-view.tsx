"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  CreditCard,
  Download,
  Edit2,
  Eye,
  FileSpreadsheet,
  FileText,
  Loader2,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  Tag,
  Trash2,
  Upload,
  Wallet,
  XCircle,
} from "lucide-react";
import * as XLSX from "xlsx";
import { useAdminData } from "@/context/admin-data-context";
import { ApprovalWorkflowTracker } from "@/components/admin/approvals/approval-workflow-tracker";
import { StatusBadge } from "@/components/admin/ui/badge";
import { CompanyPrintHeader } from "@/components/admin/ui/company-print-header";
import { Modal } from "@/components/admin/ui/modal";
import { generateIouSettlementWorkbook } from "@/lib/iou-excel-generator";
import { IOU_PAYMENT_METHODS } from "@/lib/iou-calculations";
import {
  AttachmentPreviewModal,
  PreviewableAttachment,
} from "@/components/admin/modals/attachment-preview-modal";
import { DashboardSkeleton } from "@/components/ui/loading/dashboard-skeleton";
import { formatCurrency } from "@/lib/financial";
import { getFileCategory } from "@/lib/file-validation";
import { IouSettlement, IouSettlementExpenseLine } from "@/types/admin";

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
  const canRecordReimbursement =
    can("iouSettlements", "recordReimbursement") || can("ious", "recordReimbursement");
  const canReverseReimbursement = can("iouSettlements", "reverseReimbursement");

  const [settlement, setSettlement] = useState<IouSettlement | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busyAction, setBusyAction] = useState(false);

  // Reimbursement Payment & Reversal state
  const [isPayReimbOpen, setIsPayReimbOpen] = useState(false);
  const [targetReimbRecordId, setTargetReimbRecordId] = useState<string | null>(null);
  const [reimbAmt, setReimbAmt] = useState("");
  const [reimbDate, setReimbDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [reimbMethod, setReimbMethod] = useState("Bank Transfer");
  const [reimbRef, setReimbRef] = useState("");
  const [reimbNotes, setReimbNotes] = useState("");
  const [reimbFile, setReimbFile] = useState<File | null>(null);
  const [reversingPaymentId, setReversingPaymentId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState("");

  const [workflowModal, setWorkflowModal] = useState<
    null | "SUBMIT" | "APPROVE" | "REJECT" | "CANCEL"
  >(null);
  const [wfReason, setWfReason] = useState("");
  const [wfNotes, setWfNotes] = useState("");

  const [uploadingForLineId, setUploadingForLineId] = useState<string | null>(null);
  const [previewAttachment, setPreviewAttachment] =
    useState<PreviewableAttachment | null>(null);

  // Individual expense-item approval/rejection modal state
  const [itemDecisionModal, setItemDecisionModal] = useState<{
    item: IouSettlementExpenseLine;
    decision: "APPROVED" | "REJECTED";
  } | null>(null);
  const [itemDecisionComment, setItemDecisionComment] = useState("");
  const [itemHistoryExpandedIds, setItemHistoryExpandedIds] = useState<Record<string, boolean>>({});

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

  const handleItemDecision = async () => {
    if (!settlement || !itemDecisionModal || busyAction) return;
    const { item, decision } = itemDecisionModal;
    const commentTrimmed = itemDecisionComment.trim();
    if (decision === "REJECTED" && commentTrimmed.length < 3) {
      showToast(
        "Validation",
        "A mandatory rejection reason (min 3 characters) is required when rejecting an expense item.",
        "error"
      );
      return;
    }

    setBusyAction(true);
    try {
      const endpoint =
        decision === "APPROVED"
          ? `/api/iou-settlements/${settlement.id}/items/${item.id}/approve`
          : `/api/iou-settlements/${settlement.id}/items/${item.id}/reject`;

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          comment: commentTrimmed || undefined,
          reason: commentTrimmed || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to record expense item decision.");
      }

      if (json.data) {
        setSettlement(json.data);
      } else {
        await fetchSettlement();
      }
      showToast("Expense Item Updated", json.message, "success");
      setItemDecisionModal(null);
      setItemDecisionComment("");
    } catch (err: any) {
      showToast("Decision Failed", err?.message || "Could not process expense item decision.", "error");
    } finally {
      setBusyAction(false);
    }
  };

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

  const handleRecordEmployeeReimbursement = async () => {
    if (!settlement || busyAction) return;
    const amt = Number(reimbAmt);
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast("Validation", "Reimbursement payment amount must be greater than 0.00.", "error");
      return;
    }
    setBusyAction(true);
    try {
      let res: Response;
      if (reimbFile) {
        const fd = new FormData();
        if (targetReimbRecordId) fd.append("employeeReimbursementId", targetReimbRecordId);
        fd.append("settlementId", settlement.id);
        fd.append("paymentDate", reimbDate);
        fd.append("amount", String(amt));
        fd.append("paymentMethod", reimbMethod);
        if (reimbRef.trim()) fd.append("referenceNumber", reimbRef.trim());
        if (reimbNotes.trim()) fd.append("notes", reimbNotes.trim());
        fd.append("receipt", reimbFile);
        res = await fetch("/api/employee-reimbursements", { method: "POST", body: fd });
      } else {
        res = await fetch("/api/employee-reimbursements", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            employeeReimbursementId: targetReimbRecordId,
            settlementId: settlement.id,
            paymentDate: reimbDate,
            amount: amt,
            paymentMethod: reimbMethod,
            referenceNumber: reimbRef.trim() || null,
            notes: reimbNotes.trim() || null,
          }),
        });
      }
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to record reimbursement payment.");
      }
      showToast("Reimbursement Recorded", json.message, "success");
      setIsPayReimbOpen(false);
      setReimbFile(null);
      await fetchSettlement();
    } catch (err: any) {
      showToast("Error", err?.message || "Could not record payment.", "error");
    } finally {
      setBusyAction(false);
    }
  };

  const handleReverseReimbursementPayment = async () => {
    if (!reversingPaymentId || busyAction) return;
    if (reverseReason.trim().length < 3) {
      showToast("Validation", "Reversal reason (min 3 characters) is mandatory.", "error");
      return;
    }
    setBusyAction(true);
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
      await fetchSettlement();
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to reverse payment.", "error");
    } finally {
      setBusyAction(false);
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
  const isFinalizedApproved = st === "APPROVED" || st === "PARTIALLY_APPROVED";
  const actingUserId = activeUserId || currentUserId;
  const dynWf = (settlement as any).dynamicApprovalWorkflow || null;
  const activeWfStage =
    dynWf?.status === "IN_PROGRESS"
      ? (dynWf.stages || []).find((s: any) => s.status === "PENDING") || null
      : null;
  const activeStageApprover =
    activeWfStage && actingUserId
      ? (activeWfStage.approvers || []).find((ap: any) => ap.userId === actingUserId) || null
      : null;
  const isAssignedToActiveStage = Boolean(
    activeWfStage &&
      activeStageApprover &&
      !activeStageApprover.hasApproved &&
      !activeStageApprover.hasRejected
  );

  const activeItems = (settlement.items || []).filter(
    (it) => String(it.status || "ACTIVE").toUpperCase() === "ACTIVE"
  );
  const pendingItemsCount =
    settlement.itemApprovalStats?.pendingCount ??
    activeItems.filter(
      (it) => String(it.approvalStatus || "PENDING").toUpperCase() === "PENDING"
    ).length;
  const approvedItemsCount =
    settlement.itemApprovalStats?.approvedCount ??
    activeItems.filter(
      (it) => String(it.approvalStatus || "").toUpperCase() === "APPROVED"
    ).length;
  const rejectedItemsCount =
    settlement.itemApprovalStats?.rejectedCount ??
    activeItems.filter(
      (it) => String(it.approvalStatus || "").toUpperCase() === "REJECTED"
    ).length;

  const approvedTotalAmt =
    settlement.approvedExpenseAmount ??
    activeItems
      .filter((it) => String(it.approvalStatus || "").toUpperCase() === "APPROVED")
      .reduce((s, it) => s + Number(it.amount || 0), 0);
  const rejectedTotalAmt =
    settlement.rejectedExpenseAmount ??
    activeItems
      .filter((it) => String(it.approvalStatus || "").toUpperCase() === "REJECTED")
      .reduce((s, it) => s + Number(it.amount || 0), 0);
  const pendingTotalAmt =
    settlement.pendingExpenseAmount ??
    activeItems
      .filter((it) => String(it.approvalStatus || "PENDING").toUpperCase() === "PENDING")
      .reduce((s, it) => s + Number(it.amount || 0), 0);

  const canActOnItemApprove =
    st === "SUBMITTED" &&
    (canApprove || can("approvalStages", "approveAssignedStage")) &&
    (!dynWf || dynWf.status !== "IN_PROGRESS" || isAssignedToActiveStage);
  const canActOnItemReject =
    st === "SUBMITTED" &&
    (canReject || can("approvalStages", "rejectAssignedStage")) &&
    (!dynWf || dynWf.status !== "IN_PROGRESS" || isAssignedToActiveStage);

  return (
    <div className="space-y-5">
      <CompanyPrintHeader
        title={`IOU Settlement & Employee Reimbursement Statement — ${settlement.settlementNumber}`}
        subtitle={`IOU: ${settlement.iouNumber} | Job: ${settlement.jobCode} — ${settlement.jobName} | Employee: ${settlement.employeeName} (${settlement.employeeCode || settlement.employeeId})`}
        rightLines={[
          `Settlement Date: ${settlement.settlementDate}`,
          `Status: ${settlement.status}`,
        ]}
      />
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

        <div className="flex items-center gap-2 flex-wrap print:hidden">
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
            onClick={() => {
              const wb = generateIouSettlementWorkbook(settlement);
              XLSX.writeFile(
                wb,
                `${settlement.settlementNumber.replace(/[^a-zA-Z0-9_-]/g, "_")}_Settlement.xlsx`
              );
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 cursor-pointer"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>Excel</span>
          </button>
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
              <span>{isFinalizedApproved ? "Edit (Requires Re-Approval)" : "Edit"}</span>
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

          {st === "SUBMITTED" && pendingItemsCount > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] font-semibold text-amber-900">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
              <span>
                {pendingItemsCount} expense item{pendingItemsCount === 1 ? "" : "s"} pending item review
              </span>
            </span>
          )}

          {canApprove && st === "SUBMITTED" && pendingItemsCount === 0 && approvedItemsCount > 0 && (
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
              <span>
                {activeWfStage
                  ? `Finalize Stage ${activeWfStage.stageOrder}`
                  : rejectedItemsCount > 0
                  ? "Finalize Partial Approval"
                  : "Finalize Settlement"}
              </span>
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
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] text-slate-500 block">Requested / Approved</span>
          <span className="text-sm font-bold font-mono text-slate-800 mt-1 block">
            {formatCurrency(settlement.iouRequestedAmount || 0, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">
            Appr: {formatCurrency(settlement.iouApprovedAmount || 0)}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] text-slate-500 block">Actual Advance Given</span>
          <span className="text-base font-bold font-mono text-blue-700 mt-1 block">
            {formatCurrency(settlement.iouAmountIssued || 0, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">IOU {settlement.iouNumber}</span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] text-slate-500 block">Actual Total Expenses</span>
          <span className="text-base font-bold font-mono text-slate-900 mt-1 block">
            {formatCurrency(settlement.totalExpenseAmount, { showCurrencyPrefix: true })}
          </span>
          <span className="text-[10px] text-slate-400">
            {st === "APPROVED"
              ? "Posted to Job P&L"
              : st === "PARTIALLY_APPROVED"
              ? `Appr: ${formatCurrency(approvedTotalAmt)} posted to P&L`
              : "Pending Finalization"}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] text-slate-500 block">Company Advance Used</span>
          <span className="text-base font-bold font-mono text-indigo-700 mt-1 block">
            {formatCurrency(settlement.companyAdvanceUtilized ?? settlement.totalExpenseAmount, {
              showCurrencyPrefix: true,
            })}
          </span>
          <span className="text-[10px] text-slate-400">
            Unused Adv: {formatCurrency(settlement.unusedCompanyAdvance || 0)}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] text-slate-500 block">Employee Personal Money</span>
          <span className="text-base font-bold font-mono text-rose-700 mt-1 block">
            {formatCurrency(settlement.employeePersonalContribution || 0, {
              showCurrencyPrefix: true,
            })}
          </span>
          <span className="text-[10px] text-slate-400">
            Paid: {formatCurrency(settlement.reimbursementPaidAmount || 0)}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4">
          <span className="text-[11px] text-slate-500 block">Reimbursement Payable</span>
          <span
            className={`text-base font-bold font-mono mt-1 block ${
              (settlement.employeeReimbursementPayable || 0) > 0
                ? "text-rose-700"
                : "text-emerald-700"
            }`}
          >
            {formatCurrency(settlement.employeeReimbursementPayable || 0, {
              showCurrencyPrefix: true,
            })}
          </span>
          <span className="text-[10px] text-slate-400">
            Status: {settlement.reimbursementStatus || "NONE"}
          </span>
        </div>
      </div>

      {/* Prominent Employee Reimbursement Payable Section */}
      <div className="bg-white rounded-xl border border-rose-200 overflow-hidden shadow-2xs">
        <div className="px-4 py-3 bg-rose-50/70 border-b border-rose-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-rose-700" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-rose-950">
              Employee Reimbursement Payable
            </h3>
            <StatusBadge status={settlement.reimbursementStatus || "NONE"} />
          </div>

          {canRecordReimbursement &&
            isFinalizedApproved &&
            ((settlement.employeeReimbursementPayable || 0) > 0 ||
              (settlement.reimbursementPaidAmount || 0) > 0) &&
            ((settlement.employeeReimbursementPayable || 0) > 0 ? (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => {
                  setTargetReimbRecordId(null);
                  setReimbAmt(String(settlement.employeeReimbursementPayable || 0));
                  setReimbDate(new Date().toISOString().split("T")[0]);
                  setReimbMethod("Bank Transfer");
                  setReimbRef("");
                  setReimbNotes("");
                  setReimbFile(null);
                  setIsPayReimbOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white cursor-pointer print:hidden"
              >
                <CreditCard className="h-3.5 w-3.5" />
                <span>Record Reimbursement Payment</span>
              </button>
            ) : (
              <button
                type="button"
                disabled
                title="Reimbursement has already been paid in full"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-400 cursor-not-allowed opacity-75 print:hidden"
              >
                <CreditCard className="h-3.5 w-3.5" />
                <span>Reimbursement Paid</span>
              </button>
            ))}
        </div>

        <div className="p-4 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 text-xs">
          <div>
            <span className="text-[10px] font-semibold uppercase text-slate-400 block">Employee Name</span>
            <span className="font-bold text-slate-900">{settlement.employeeName}</span>
          </div>
          <div>
            <span className="text-[10px] font-semibold uppercase text-slate-400 block">Employee ID</span>
            <span className="font-mono font-bold text-slate-800">
              {settlement.employeeCode || settlement.employeeId}
            </span>
          </div>
          <div>
            <span className="text-[10px] font-semibold uppercase text-slate-400 block">Job Number</span>
            <span className="font-mono font-bold text-slate-800">{settlement.jobCode}</span>
          </div>
          <div>
            <span className="text-[10px] font-semibold uppercase text-slate-400 block">Total Expenses</span>
            <span className="font-mono font-semibold text-slate-900">
              {formatCurrency(settlement.totalExpenseAmount, { showCurrencyPrefix: true })}
            </span>
          </div>
          <div>
            <span className="text-[10px] font-semibold uppercase text-slate-400 block">Advance Used</span>
            <span className="font-mono font-semibold text-blue-700">
              {formatCurrency(settlement.companyAdvanceUtilized || 0, { showCurrencyPrefix: true })}
            </span>
          </div>
          <div>
            <span className="text-[10px] font-semibold uppercase text-slate-400 block">Personal Money</span>
            <span className="font-mono font-bold text-rose-700">
              {formatCurrency(settlement.employeePersonalContribution || 0, { showCurrencyPrefix: true })}
            </span>
          </div>
          <div>
            <span className="text-[10px] font-semibold uppercase text-slate-400 block">Already Reimbursed</span>
            <span className="font-mono font-bold text-emerald-700">
              {formatCurrency(settlement.reimbursementPaidAmount || 0, { showCurrencyPrefix: true })}
            </span>
          </div>
          <div>
            <span className="text-[10px] font-semibold uppercase text-slate-400 block">Outstanding Payable</span>
            <span className="font-mono font-extrabold text-rose-700">
              {formatCurrency(settlement.employeeReimbursementPayable || 0, { showCurrencyPrefix: true })}
            </span>
          </div>
        </div>

        {!isFinalizedApproved && (settlement.employeePersonalContribution || 0) > 0 && (
          <div className="px-4 py-2 bg-amber-50/70 border-t border-amber-200 text-[11px] font-medium text-amber-800">
            Reimbursement payable is generated strictly for approved expense items after final IOU Settlement approval.
          </div>
        )}

        {(settlement.employeeReimbursements || []).length > 0 && (
          <div className="border-t border-rose-200/80 overflow-x-auto">
            <div className="px-4 py-2 bg-rose-50/40 border-b border-rose-100 flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase text-rose-900">
                Auto-Generated Employee Reimbursement Records ({settlement.employeeReimbursements!.length})
              </span>
              <Link
                href="/admin/employee-reimbursements"
                className="text-[11px] font-semibold text-blue-700 hover:underline print:hidden"
              >
                Open Employee Reimbursements →
              </Link>
            </div>
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2">Reimb #</th>
                  <th className="px-4 py-2">Component</th>
                  <th className="px-4 py-2 text-right">Orig. Comp.</th>
                  <th className="px-4 py-2 text-right">Requested</th>
                  <th className="px-4 py-2 text-right">Approved IOU</th>
                  <th className="px-4 py-2 text-right">Fund Issued</th>
                  <th className="px-4 py-2 text-right">Actual Expense</th>
                  <th className="px-4 py-2 text-right">Personal / Reimb.</th>
                  <th className="px-4 py-2 text-right">Paid</th>
                  <th className="px-4 py-2 text-right">Remaining</th>
                  <th className="px-4 py-2 text-center">Status</th>
                  <th className="px-4 py-2 text-right print:hidden">Pay</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {settlement.employeeReimbursements!.map((er) => (
                  <tr key={er.id}>
                    <td className="px-4 py-2 font-mono font-bold text-blue-700">{er.reimbursementNumber}</td>
                    <td className="px-4 py-2 font-medium text-slate-900">{er.componentName}</td>
                    <td className="px-4 py-2 text-right font-mono text-slate-500">
                      {formatCurrency(er.originalComponentAmount)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-slate-600">
                      {formatCurrency(er.requestedIouAmount)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-slate-700 font-semibold">
                      {formatCurrency(er.approvedIouAmount)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-blue-700 font-bold">
                      {formatCurrency(er.actualFundIssued)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-slate-900 font-semibold">
                      {formatCurrency(er.actualSettlementExpense)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-bold text-rose-700">
                      {formatCurrency(er.reimbursementAmount)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-semibold text-emerald-700">
                      {formatCurrency(er.paidAmount)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-extrabold text-rose-700">
                      {formatCurrency(er.outstandingBalance)}
                    </td>
                    <td className="px-4 py-2 text-center">
                      <StatusBadge status={er.paymentStatus} />
                    </td>
                    <td className="px-4 py-2 text-right print:hidden">
                      {canRecordReimbursement &&
                        (er.outstandingBalance > 0 && er.paymentStatus !== "PAID" ? (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => {
                              setTargetReimbRecordId(er.id);
                              setReimbAmt(String(er.outstandingBalance));
                              setReimbDate(new Date().toISOString().split("T")[0]);
                              setReimbMethod("Bank Transfer");
                              setReimbRef("");
                              setReimbNotes("");
                              setReimbFile(null);
                              setIsPayReimbOpen(true);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-[10px] font-bold text-white cursor-pointer"
                          >
                            Pay
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled
                            title="Already paid in full"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-slate-100 text-[10px] font-bold text-slate-400 cursor-not-allowed opacity-75"
                          >
                            Paid
                          </button>
                        ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {(settlement.employeeReimbursementPayments || []).length > 0 && (
          <div className="border-t border-slate-200 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2">Payment #</th>
                  <th className="px-4 py-2">Date</th>
                  <th className="px-4 py-2">Method &amp; Ref</th>
                  <th className="px-4 py-2 text-right">Amount</th>
                  <th className="px-4 py-2 text-center">Status</th>
                  <th className="px-4 py-2">Receipt / Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {settlement.employeeReimbursementPayments!.map((p) => (
                  <tr key={p.id} className={p.status === "REVERSED" ? "bg-rose-50/40" : ""}>
                    <td className="px-4 py-2 font-mono font-bold text-slate-800">{p.paymentNumber}</td>
                    <td className="px-4 py-2 font-mono text-slate-600">{p.paymentDate}</td>
                    <td className="px-4 py-2 text-slate-700">
                      {p.paymentMethod}
                      {p.referenceNumber ? ` • Ref: ${p.referenceNumber}` : ""}
                      {p.reversalReason ? (
                        <div className="text-[10px] text-rose-700">Reversed: {p.reversalReason}</div>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-bold text-emerald-700">
                      {formatCurrency(p.amount, { showCurrencyPrefix: true })}
                    </td>
                    <td className="px-4 py-2 text-center">
                      <StatusBadge status={p.status} />
                    </td>
                    <td className="px-4 py-2 flex items-center gap-2">
                      {p.hasAttachment && (
                        <a
                          href={`/api/employee-reimbursements/payments/${p.id}/receipt?action=download`}
                          className="text-[11px] font-semibold text-blue-600 hover:underline inline-flex items-center gap-1"
                        >
                          <Download className="h-3 w-3" />
                          <span>Receipt</span>
                        </a>
                      )}
                      {canReverseReimbursement && p.status === "ACTIVE" && (
                        <button
                          type="button"
                          onClick={() => {
                            setReversingPaymentId(p.id);
                            setReverseReason("");
                          }}
                          className="text-[11px] font-semibold text-rose-600 hover:underline inline-flex items-center gap-1 cursor-pointer print:hidden"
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

      {/* Individual Expense Approval Breakdown */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
              Individual Expense Item Approval ({settlement.items?.length || 0} item
              {(settlement.items?.length || 0) === 1 ? "" : "s"})
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Review, approve, or reject each expense breakdown item independently. Rejected or pending items never enter Job Actual Cost or Employee Reimbursement.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
            <span className="px-2.5 py-1 rounded-md bg-slate-100 border border-slate-200 text-slate-800 font-semibold">
              Submitted: {formatCurrency(settlement.totalExpenseAmount, { showCurrencyPrefix: true })}
            </span>
            <span className="px-2.5 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold">
              Approved ({approvedItemsCount}): {formatCurrency(approvedTotalAmt, { showCurrencyPrefix: true })}
            </span>
            <span className="px-2.5 py-1 rounded-md bg-rose-50 border border-rose-200 text-rose-800 font-bold">
              Rejected ({rejectedItemsCount}): {formatCurrency(rejectedTotalAmt, { showCurrencyPrefix: true })}
            </span>
            <span className="px-2.5 py-1 rounded-md bg-amber-50 border border-amber-200 text-amber-800 font-bold">
              Pending ({pendingItemsCount}): {formatCurrency(pendingTotalAmt, { showCurrencyPrefix: true })}
            </span>
          </div>
        </div>

        <div className="p-4 space-y-4">
          {(settlement.items || []).map((it) => {
            const itemAppSt = String(
              it.approvalStatus ||
                (isFinalizedApproved ? "APPROVED" : st === "REJECTED" ? "REJECTED" : "PENDING")
            ).toUpperCase();
            const isItemApproved = itemAppSt === "APPROVED";
            const isItemRejected = itemAppSt === "REJECTED";
            const isItemPending = !isItemApproved && !isItemRejected;
            const histories = it.approvalHistories || [];
            const showHistory = Boolean(itemHistoryExpandedIds[it.id]);

            const cardBorder = isItemApproved
              ? "border-emerald-200 bg-emerald-50/15"
              : isItemRejected
              ? "border-rose-200 bg-rose-50/20"
              : "border-amber-200 bg-white";
            const cardHeaderBg = isItemApproved
              ? "bg-emerald-50/70 border-emerald-200"
              : isItemRejected
              ? "bg-rose-50/70 border-rose-200"
              : "bg-slate-50/90 border-slate-200";

            const personalVal = Number(it.personalMoneyAmount ?? 0);
            const itemPayable =
              isItemRejected
                ? 0
                : it.employeeReimbursementPayable !== undefined
                ? Number(it.employeeReimbursementPayable)
                : personalVal;

            return (
              <div
                key={it.id}
                className={`rounded-xl border overflow-hidden transition-colors ${cardBorder}`}
              >
                {/* Card Header */}
                <div
                  className={`px-4 py-3 border-b flex flex-wrap items-center justify-between gap-3 ${cardHeaderBg}`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                        Line #{it.rowNumber}
                      </span>
                      <span className="text-sm font-bold text-slate-900">
                        {it.componentName}
                      </span>
                      <StatusBadge status={itemAppSt} />
                      {it.isUnbudgeted ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-bold">
                          <Tag className="h-2.5 w-2.5" />
                          UNBUDGETED {it.expenseClassification ? `• ${it.expenseClassification}` : ""}
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-800 text-[10px] font-semibold">
                          Category: {it.jobCostCategoryName || "Job Component"}
                        </span>
                      )}
                      <span className="text-[11px] font-mono text-slate-500">
                        Date: {it.expenseDate}
                      </span>
                    </div>
                  </div>

                  {/* Individual Approve / Reject Buttons */}
                  <div className="flex flex-wrap items-center gap-2 print:hidden">
                    {st === "SUBMITTED" && isItemPending && (canActOnItemApprove || canActOnItemReject) ? (
                      <>
                        {canActOnItemApprove && (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => {
                              setItemDecisionComment("");
                              setItemDecisionModal({ item: it, decision: "APPROVED" });
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white shadow-2xs cursor-pointer disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Approve</span>
                          </button>
                        )}
                        {canActOnItemReject && (
                          <button
                            type="button"
                            disabled={busyAction}
                            onClick={() => {
                              setItemDecisionComment("");
                              setItemDecisionModal({ item: it, decision: "REJECTED" });
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 px-3 py-1.5 text-xs font-bold text-white shadow-2xs cursor-pointer disabled:opacity-50"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>Reject</span>
                          </button>
                        )}
                      </>
                    ) : st === "SUBMITTED" && isItemPending && activeWfStage ? (
                      <span className="text-[11px] font-semibold text-amber-800 bg-amber-100/80 border border-amber-200 px-2.5 py-1 rounded-md">
                        Awaiting Stage {activeWfStage.stageOrder} Approver(s)
                      </span>
                    ) : (
                      !isItemPending && (
                        <span
                          className={`text-[11px] font-semibold px-2.5 py-1 rounded-md border ${
                            isItemApproved
                              ? "bg-emerald-100/70 border-emerald-300 text-emerald-900"
                              : "bg-rose-100/70 border-rose-300 text-rose-900"
                          }`}
                        >
                          Decision Locked: {itemAppSt}
                          {it.decidedByName ? ` by ${it.decidedByName}` : ""}
                          {it.decidedAt ? ` (${it.decidedAt.slice(0, 10)})` : ""}
                        </span>
                      )
                    )}
                  </div>
                </div>

                {/* Card Body */}
                <div className="p-4 space-y-3 text-xs">
                  {/* Financial Breakdown Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5 p-3 rounded-lg bg-slate-50/90 border border-slate-200">
                    <div>
                      <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                        Original Comp.
                      </span>
                      <span className="font-mono font-semibold text-slate-700">
                        {it.originalComponentAmount != null
                          ? formatCurrency(it.originalComponentAmount, { showCurrencyPrefix: true })
                          : "—"}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                        Requested IOU
                      </span>
                      <span className="font-mono font-semibold text-slate-700">
                        {it.requestedIouAmount != null
                          ? formatCurrency(it.requestedIouAmount, { showCurrencyPrefix: true })
                          : "—"}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                        Approved IOU
                      </span>
                      <span className="font-mono font-semibold text-slate-800">
                        {it.approvedIouAmount != null
                          ? formatCurrency(it.approvedIouAmount, { showCurrencyPrefix: true })
                          : "—"}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                        Actual Fund Issued
                      </span>
                      <span className="font-mono font-bold text-blue-700">
                        {it.actualFundIssued != null
                          ? formatCurrency(it.actualFundIssued, { showCurrencyPrefix: true })
                          : formatCurrency(settlement.iouAmountIssued || 0, { showCurrencyPrefix: true })}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                        Actual Expense
                      </span>
                      <span className="font-mono font-extrabold text-slate-900">
                        {formatCurrency(it.amount, { showCurrencyPrefix: true })}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                        Personal Contrib.
                      </span>
                      <span className="font-mono font-bold text-rose-700">
                        {formatCurrency(personalVal, { showCurrencyPrefix: true })}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                        Reimb. Payable
                      </span>
                      <span
                        className={`font-mono font-extrabold ${
                          isItemRejected
                            ? "text-slate-400 line-through"
                            : itemPayable > 0
                            ? "text-rose-700"
                            : "text-emerald-700"
                        }`}
                      >
                        {formatCurrency(itemPayable, { showCurrencyPrefix: true })}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] font-semibold uppercase text-slate-400 block">
                        Payment Source
                      </span>
                      <span className="font-semibold text-slate-800">
                        {it.paymentSource === "EMPLOYEE_PERSONAL"
                          ? "Personal Money"
                          : it.paymentSource === "SPLIT"
                          ? `Split (${formatCurrency(it.companyAdvanceAmount || 0)} / ${formatCurrency(
                              it.personalMoneyAmount || 0
                            )})`
                          : "Company Advance"}
                      </span>
                    </div>
                  </div>

                  {/* Description, Metadata & Bills */}
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                    <div className="lg:col-span-2 space-y-1">
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">
                        Expense Description
                      </span>
                      <p className="text-slate-800 font-medium leading-relaxed">{it.description}</p>
                      <div className="flex flex-wrap gap-3 text-[11px] text-slate-500 pt-0.5">
                        {it.vendorName && <span>Vendor: {it.vendorName}</span>}
                        {it.receiptNumber && <span>Receipt #: {it.receiptNumber}</span>}
                        {it.quantity != null && it.unitPrice != null && (
                          <span>
                            Qty × Rate: {it.quantity} × {formatCurrency(it.unitPrice)}
                          </span>
                        )}
                        {it.notes && <span>Notes: {it.notes}</span>}
                      </div>

                      {/* Approver Comments */}
                      {(it.approverComment || !isItemPending) && (
                        <div
                          className={`mt-2 p-2.5 rounded-lg border text-[11px] ${
                            isItemRejected
                              ? "bg-rose-50 border-rose-200 text-rose-900"
                              : isItemApproved
                              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                              : "bg-slate-50 border-slate-200 text-slate-700"
                          }`}
                        >
                          <div className="font-bold">
                            Approver Comment
                            {it.decidedByName ? ` — ${it.decidedByName}` : ""}:
                          </div>
                          <div className="mt-0.5">
                            {it.approverComment || (isItemApproved ? "Approved without remarks." : "—")}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Uploaded Bills / Receipts */}
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase text-slate-500">
                          Uploaded Bills / Receipts ({it.attachments?.length || 0})
                        </span>
                        {canUpload && st !== "CANCELLED" && (
                          <label className="inline-flex items-center gap-1 text-[10px] font-semibold text-blue-700 hover:underline cursor-pointer print:hidden">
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

                      {(it.attachments || []).length === 0 ? (
                        <p className="text-[11px] text-slate-400">No bills attached to this line.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {(it.attachments || []).map((att) => (
                            <div key={att.id} className="flex items-center justify-between gap-1.5">
                              <div className="flex items-center gap-1.5 min-w-0">
                                {canDownload && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handlePreview(att.id, att.fileName, att.fileSize)
                                      }
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 text-[10px] font-semibold cursor-pointer truncate"
                                    >
                                      <Eye className="h-3 w-3 shrink-0" />
                                      <span className="truncate max-w-[140px]">{att.fileName}</span>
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
                              </div>
                              {canDeleteAtt && !isFinalizedApproved && (
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteAttachment(att.id, att.fileName)}
                                  className="p-0.5 text-rose-500 hover:text-rose-700 cursor-pointer print:hidden"
                                  title="Delete attachment"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Per-item Approval History */}
                  {histories.length > 0 && (
                    <div className="pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() =>
                          setItemHistoryExpandedIds((prev) => ({
                            ...prev,
                            [it.id]: !prev[it.id],
                          }))
                        }
                        className="text-[11px] font-semibold text-blue-700 hover:underline cursor-pointer print:hidden"
                      >
                        {showHistory ? "Hide" : "Show"} Item Approval History ({histories.length})
                      </button>
                      {showHistory && (
                        <div className="mt-2 space-y-1.5">
                          {histories.map((h) => (
                            <div
                              key={h.id}
                              className="p-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px] flex flex-wrap items-center justify-between gap-2"
                            >
                              <div>
                                <span className="font-bold text-slate-900">{h.decision}</span>
                                <span className="text-slate-500 ml-1.5">
                                  ({h.previousStatus} → {h.newStatus})
                                </span>
                                <span className="text-slate-600 ml-2">
                                  by <strong>{h.approverName}</strong>
                                </span>
                                {h.workflowStageName && (
                                  <span className="text-blue-700 ml-1.5">
                                    [Stage {h.workflowStageOrder}: {h.workflowStageName}]
                                  </span>
                                )}
                                {h.comment && (
                                  <div className="text-slate-700 mt-0.5">
                                    Comment: &ldquo;{h.comment}&rdquo;
                                  </div>
                                )}
                              </div>
                              <span className="font-mono text-[10px] text-slate-400">
                                {h.createdAt.replace("T", " ").slice(0, 16)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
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
                    {canDeleteAtt && !isFinalizedApproved && (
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
              Finalizing this settlement posts the approved expenses (
              <strong>
                {formatCurrency(approvedTotalAmt, { showCurrencyPrefix: true })}
              </strong>
              ) to Job Actual Cost &amp; Profit &amp; Loss and recalculates IOU {settlement.iouNumber}.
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

      {/* Record Employee Reimbursement Payment Modal */}
      <Modal
        isOpen={isPayReimbOpen}
        onClose={() => !busyAction && setIsPayReimbOpen(false)}
        title={`Record Employee Reimbursement Payment — ${settlement.settlementNumber}`}
        maxWidth="md"
      >
        <div className="space-y-3 text-xs">
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
            <div>
              <strong>Employee:</strong> {settlement.employeeName} (
              {settlement.employeeCode || settlement.employeeId})
            </div>
            <div>
              <strong>Outstanding Payable:</strong>{" "}
              <span className="font-mono font-bold text-rose-700">
                {formatCurrency(settlement.employeeReimbursementPayable || 0, {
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
                value={reimbDate}
                onChange={(e) => setReimbDate(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Amount (LKR) *</label>
              <input
                type="number"
                step="0.01"
                value={reimbAmt}
                onChange={(e) => setReimbAmt(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 font-mono font-bold"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Payment Method *</label>
              <select
                value={reimbMethod}
                onChange={(e) => setReimbMethod(e.target.value)}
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
              <label className="block font-semibold text-slate-700 mb-1">Payment Reference</label>
              <input
                type="text"
                value={reimbRef}
                onChange={(e) => setReimbRef(e.target.value)}
                placeholder="e.g. TXN-2026-009"
                className="h-9 w-full rounded-lg border border-slate-200 px-3"
              />
            </div>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Notes</label>
            <textarea
              rows={2}
              value={reimbNotes}
              onChange={(e) => setReimbNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-200 p-2"
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">
              Payment Receipt / Proof (PDF, JPG, PNG, WebP)
            </label>
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              onChange={(e) => setReimbFile(e.target.files?.[0] || null)}
              className="text-xs"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setIsPayReimbOpen(false)}
              className="h-9 px-3 rounded-lg border border-slate-200 font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleRecordEmployeeReimbursement()}
              className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 font-bold text-white cursor-pointer disabled:opacity-50"
            >
              Save Payment
            </button>
          </div>
        </div>
      </Modal>

      {/* Reverse Employee Reimbursement Payment Modal */}
      <Modal
        isOpen={Boolean(reversingPaymentId)}
        onClose={() => !busyAction && setReversingPaymentId(null)}
        title="Reverse Employee Reimbursement Payment"
        maxWidth="md"
      >
        <div className="space-y-3 text-xs">
          <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-900">
            Reversing this payment will restore the employee&apos;s outstanding reimbursement payable
            and update the payment status accordingly.
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">
              Mandatory Reversal Reason *
            </label>
            <textarea
              rows={2}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Explain why this reimbursement payment is being reversed..."
              className="w-full rounded-lg border border-slate-200 p-2"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setReversingPaymentId(null)}
              className="h-9 px-3 rounded-lg border border-slate-200 font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleReverseReimbursementPayment()}
              className="h-9 px-4 rounded-lg bg-rose-600 hover:bg-rose-700 font-bold text-white cursor-pointer disabled:opacity-50"
            >
              Confirm Reversal
            </button>
          </div>
        </div>
      </Modal>

      {/* Individual Expense Item Approval/Rejection Modal */}
      <Modal
        isOpen={Boolean(itemDecisionModal)}
        onClose={() => !busyAction && setItemDecisionModal(null)}
        title={
          itemDecisionModal
            ? `${
                itemDecisionModal.decision === "APPROVED" ? "Approve" : "Reject"
              } Expense Line #${itemDecisionModal.item.rowNumber} — ${
                itemDecisionModal.item.componentName
              }`
            : "Expense Item Decision"
        }
        maxWidth="md"
      >
        {itemDecisionModal && (
          <div className="space-y-3 text-xs">
            <div
              className={`p-3 rounded-lg border ${
                itemDecisionModal.decision === "APPROVED"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-950"
                  : "bg-rose-50 border-rose-200 text-rose-950"
              }`}
            >
              <div className="font-bold">
                {itemDecisionModal.item.componentName} —{" "}
                {formatCurrency(itemDecisionModal.item.amount, { showCurrencyPrefix: true })}
              </div>
              <div className="text-[11px] mt-1">{itemDecisionModal.item.description}</div>
              {itemDecisionModal.decision === "REJECTED" && (
                <div className="text-[11px] mt-1 font-semibold">
                  Rejected expense items are excluded from Job Actual Cost, Profit &amp; Loss, and Employee Reimbursements.
                </div>
              )}
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                {itemDecisionModal.decision === "REJECTED" ? (
                  <>
                    Mandatory Rejection Reason <span className="text-rose-500">*</span>
                  </>
                ) : (
                  "Approver Comment (Optional)"
                )}
              </label>
              <textarea
                rows={3}
                value={itemDecisionComment}
                onChange={(e) => setItemDecisionComment(e.target.value)}
                placeholder={
                  itemDecisionModal.decision === "REJECTED"
                    ? "Enter reason for rejecting this expense item (min 3 characters)..."
                    : "Optional review notes..."
                }
                className="w-full rounded-lg border border-slate-200 p-2.5 text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                disabled={busyAction}
                onClick={() => setItemDecisionModal(null)}
                className="h-9 px-3 rounded-lg border border-slate-200 font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleItemDecision()}
                className={`h-9 px-4 rounded-lg font-bold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                  itemDecisionModal.decision === "REJECTED"
                    ? "bg-rose-600 hover:bg-rose-700"
                    : "bg-emerald-600 hover:bg-emerald-700"
                }`}
              >
                {busyAction && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  Confirm {itemDecisionModal.decision === "APPROVED" ? "Approval" : "Rejection"}
                </span>
              </button>
            </div>
          </div>
        )}
      </Modal>

      <AttachmentPreviewModal
        isOpen={Boolean(previewAttachment)}
        onClose={() => setPreviewAttachment(null)}
        attachment={previewAttachment}
      />
    </div>
  );
}
