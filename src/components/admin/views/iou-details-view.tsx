"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  Ban,
  Banknote,
  Briefcase,
  Calendar,
  CheckCircle2,
  Clock,
  DollarSign,
  Download,
  Eye,
  FileText,
  History,
  Loader2,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  User,
  Wallet,
  XCircle,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { ApprovalWorkflowTracker } from "@/components/admin/approvals/approval-workflow-tracker";
import { StatusBadge } from "@/components/admin/ui/badge";
import { CompanyPrintHeader } from "@/components/admin/ui/company-print-header";
import { Modal } from "@/components/admin/ui/modal";
import * as XLSX from "xlsx";
import { generateIouRequestWorkbook } from "@/lib/iou-excel-generator";
import { Printer, FileSpreadsheet } from "lucide-react";
import {
  AttachmentPreviewModal,
  PreviewableAttachment,
} from "@/components/admin/modals/attachment-preview-modal";
import { DashboardSkeleton } from "@/components/ui/loading/dashboard-skeleton";
import { formatCurrency } from "@/lib/financial";
import { getFileCategory } from "@/lib/file-validation";
import { IOU_PAYMENT_METHODS } from "@/lib/iou-calculations";
import { Iou } from "@/types/admin";

export function IouDetailsView({ iouId }: { iouId: string }) {
  const { can, showToast, currentRole, currentUserId, activeUserId } = useAdminData();

  const canView = can("ious", "view");
  const canSubmit = can("ious", "submit");
  const canApprove = can("ious", "approve");
  const canReject = can("ious", "reject");
  const canIssue = can("ious", "issue");
  const canCancel = can("ious", "cancel");
  const canRecordReturn = can("ious", "recordReturn");
  const canRecordReimbursement = can("ious", "recordReimbursement");
  const canCreateSettlement = can("iouSettlements", "create");
  const canDownloadAttachment = can("iouSettlements", "downloadAttachment");

  const [iou, setIou] = useState<Iou | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [activeTab, setActiveTab] = useState<
    "settlements" | "returns" | "documents" | "audit"
  >("settlements");
  const [busyAction, setBusyAction] = useState(false);

  // Workflow Modals
  const [workflowModal, setWorkflowModal] = useState<
    null | "SUBMIT" | "APPROVE" | "REJECT" | "ISSUE" | "CANCEL" | "RETURN_TO_DRAFT"
  >(null);
  const [wfReason, setWfReason] = useState("");
  const [wfNotes, setWfNotes] = useState("");
  const [wfAmountApproved, setWfAmountApproved] = useState("");
  const [wfCompApprovedMap, setWfCompApprovedMap] = useState<Record<string, string>>({});
  const [wfAmountIssued, setWfAmountIssued] = useState("");
  const [wfCompIssuedMap, setWfCompIssuedMap] = useState<Record<string, string>>({});
  const [wfAdvanceOverrideReason, setWfAdvanceOverrideReason] = useState("");
  const [wfIssueMethod, setWfIssueMethod] = useState("Cash");
  const [wfIssueRef, setWfIssueRef] = useState("");
  const [wfIssueDate, setWfIssueDate] = useState(() => new Date().toISOString().split("T")[0]);

  // Return Cash Modal
  const [isReturnOpen, setIsReturnOpen] = useState(false);
  const [retDate, setRetDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [retAmount, setRetAmount] = useState("");
  const [retMethod, setRetMethod] = useState("Cash");
  const [retRef, setRetRef] = useState("");
  const [retNotes, setRetNotes] = useState("");

  // Cancel Return Modal
  const [cancellingReturnId, setCancellingReturnId] = useState<string | null>(null);
  const [cancelReturnReason, setCancelReturnReason] = useState("");

  // Reimbursement Modal
  const [isReimburseOpen, setIsReimburseOpen] = useState(false);
  const [rmbAmount, setRmbAmount] = useState("");
  const [rmbDate, setRmbDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [rmbMethod, setRmbMethod] = useState("Bank Transfer");
  const [rmbRef, setRmbRef] = useState("");
  const [rmbNotes, setRmbNotes] = useState("");
  const [rmbFile, setRmbFile] = useState<File | null>(null);

  // Attachment preview
  const [previewAttachment, setPreviewAttachment] =
    useState<PreviewableAttachment | null>(null);

  const fetchIou = useCallback(async () => {
    if (!canView || !iouId) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setLoadError("");
    try {
      const res = await fetch(`/api/ious/${iouId}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to load IOU details.");
      }
      setIou(json.data);
    } catch (err: any) {
      setLoadError(err?.message || "Unable to load IOU.");
    } finally {
      setIsLoading(false);
    }
  }, [canView, iouId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchIou();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchIou]);

  const openWorkflow = (
    type: "SUBMIT" | "APPROVE" | "REJECT" | "ISSUE" | "CANCEL" | "RETURN_TO_DRAFT"
  ) => {
    if (!iou) return;
    setWfReason("");
    setWfNotes("");
    setWfAmountApproved(String(iou.amountRequested || 0));
    const compMap: Record<string, string> = {};
    for (const rc of iou.requestedComponents || []) {
      const baseline =
        Number(rc.requestedAmount || 0) > 0
          ? Number(rc.requestedAmount)
          : (iou.requestedComponents?.length || 0) === 1
          ? Number(iou.amountRequested || 0)
          : 0;
      compMap[rc.jobCostItemId] = baseline.toFixed(2);
    }
    setWfCompApprovedMap(compMap);
    const issuedMap: Record<string, string> = {};
    for (const rc of iou.requestedComponents || []) {
      const baseline =
        Number(rc.approvedAmount || 0) > 0
          ? Number(rc.approvedAmount)
          : Number(rc.requestedAmount || 0) > 0
          ? Number(rc.requestedAmount)
          : (iou.requestedComponents?.length || 0) === 1
          ? Number(iou.amountApproved || iou.amountRequested || 0)
          : 0;
      issuedMap[rc.jobCostItemId] = baseline.toFixed(2);
    }
    setWfCompIssuedMap(issuedMap);
    setWfAmountIssued(String(iou.amountApproved || iou.amountRequested || 0));
    setWfAdvanceOverrideReason(iou.advanceOverrideReason || "");
    setWfIssueMethod("Cash");
    setWfIssueRef("");
    setWfIssueDate(new Date().toISOString().split("T")[0]);
    setWorkflowModal(type);
  };

  const handleWorkflowSubmit = async () => {
    if (!iou || !workflowModal || busyAction) return;
    if ((workflowModal === "REJECT" || workflowModal === "CANCEL") && wfReason.trim().length < 3) {
      showToast("Validation", "Please provide a reason (minimum 3 characters).", "error");
      return;
    }

    setBusyAction(true);
    try {
      const payload: Record<string, any> = {
        action: workflowModal,
        reason: wfReason.trim() || undefined,
        notes: wfNotes.trim() || undefined,
      };
      if (workflowModal === "APPROVE") {
        payload.amountApproved = Number(wfAmountApproved);
        const comps = iou.requestedComponents || [];
        if (comps.length > 0) {
          payload.componentApprovedAmounts = comps.map((rc) => ({
            jobCostItemId: rc.jobCostItemId,
            approvedAmount: Math.max(0, Number(wfCompApprovedMap[rc.jobCostItemId] || 0)),
          }));
        }
      }
      if (workflowModal === "ISSUE") {
        payload.amountIssued = Number(wfAmountIssued);
        const comps = iou.requestedComponents || [];
        if (comps.length > 0) {
          payload.componentIssuedAmounts = comps.map((rc) => ({
            jobCostItemId: rc.jobCostItemId,
            issuedAmount: Math.max(0, Number(wfCompIssuedMap[rc.jobCostItemId] || 0)),
          }));
        }
        payload.issueMethod = wfIssueMethod;
        payload.issueReference = wfIssueRef.trim() || undefined;
        payload.issueDate = wfIssueDate;
        if (wfAdvanceOverrideReason.trim()) {
          payload.advanceOverrideReason = wfAdvanceOverrideReason.trim();
        }
      }

      const res = await fetch(`/api/ious/${iou.id}/workflow`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Workflow action failed.");
      }
      showToast("Status Updated", json.message || "IOU updated.", "success");
      setWorkflowModal(null);
      await fetchIou();
    } catch (err: any) {
      showToast("Action Failed", err?.message || "Could not update IOU.", "error");
    } finally {
      setBusyAction(false);
    }
  };

  const handleRecordReturn = async () => {
    if (!iou || busyAction) return;
    const amt = Number(retAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast("Validation", "Return amount must be greater than 0.00.", "error");
      return;
    }
    setBusyAction(true);
    try {
      const res = await fetch(`/api/ious/${iou.id}/returns`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          returnDate: retDate,
          amount: amt,
          paymentMethod: retMethod,
          referenceNumber: retRef.trim() || null,
          notes: retNotes.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to record return.");
      }
      showToast("Return Recorded", json.message, "success");
      setIsReturnOpen(false);
      await fetchIou();
    } catch (err: any) {
      showToast("Error", err?.message || "Could not record cash return.", "error");
    } finally {
      setBusyAction(false);
    }
  };

  const handleCancelReturn = async () => {
    if (!iou || !cancellingReturnId || busyAction) return;
    if (cancelReturnReason.trim().length < 3) {
      showToast("Validation", "Cancellation reason is mandatory.", "error");
      return;
    }
    setBusyAction(true);
    try {
      const res = await fetch(`/api/ious/${iou.id}/returns/${cancellingReturnId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: cancelReturnReason.trim() }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to cancel return.");
      }
      showToast("Return Cancelled", json.message, "success");
      setCancellingReturnId(null);
      setCancelReturnReason("");
      await fetchIou();
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to cancel return.", "error");
    } finally {
      setBusyAction(false);
    }
  };

  const handleRecordReimbursement = async () => {
    if (!iou || busyAction) return;
    const amt = Number(rmbAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast("Validation", "Reimbursement amount must be greater than 0.00.", "error");
      return;
    }
    setBusyAction(true);
    try {
      let res: Response;
      if (rmbFile) {
        const fd = new FormData();
        fd.append("amount", String(amt));
        fd.append("paymentDate", rmbDate);
        fd.append("paymentMethod", rmbMethod);
        if (rmbRef.trim()) fd.append("referenceNumber", rmbRef.trim());
        if (rmbNotes.trim()) fd.append("notes", rmbNotes.trim());
        fd.append("markAsPaid", "true");
        fd.append("attachment", rmbFile);
        res = await fetch(`/api/ious/${iou.id}/reimbursements`, {
          method: "POST",
          body: fd,
        });
      } else {
        res = await fetch(`/api/ious/${iou.id}/reimbursements`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            amount: amt,
            paymentDate: rmbDate,
            paymentMethod: rmbMethod,
            referenceNumber: rmbRef.trim() || null,
            notes: rmbNotes.trim() || null,
            markAsPaid: true,
          }),
        });
      }
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to record reimbursement.");
      }
      showToast("Reimbursement Paid", json.message, "success");
      setIsReimburseOpen(false);
      await fetchIou();
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to record reimbursement.", "error");
    } finally {
      setBusyAction(false);
    }
  };

  const handlePreviewAttachment = async (url: string, name: string, size?: string, desc?: string) => {
    try {
      const res = await fetch(`${url}?action=signed-url`);
      const json = await res.json();
      if (!res.ok || !json.success || !json.signedUrl) {
        showToast("Preview Error", json?.error || "Unable to open attachment.", "error");
        return;
      }
      setPreviewAttachment({
        name: json.fileName || name,
        url: json.signedUrl,
        category: getFileCategory(json.fileName || name),
        size: json.fileSize || size,
        description: desc,
      });
    } catch (err: any) {
      showToast("Error", err?.message || "Preview failed.", "error");
    }
  };

  if (!canView) {
    return (
      <div className="p-10 bg-white rounded-2xl border border-slate-200 text-center max-w-lg mx-auto mt-8">
        <ShieldAlert className="h-10 w-10 text-rose-500 mx-auto mb-3" />
        <h2 className="text-base font-bold text-slate-900">Access Restricted</h2>
        <p className="text-xs text-slate-500 mt-1">
          You lack permission to view IOU records ({currentRole}).
        </p>
      </div>
    );
  }

  if (isLoading) return <DashboardSkeleton cardCount={4} />;

  if (loadError || !iou) {
    return (
      <div className="p-10 bg-white rounded-2xl border border-slate-200 text-center max-w-lg mx-auto mt-8 space-y-3">
        <AlertCircle className="h-10 w-10 text-rose-500 mx-auto" />
        <h2 className="text-base font-bold text-slate-900">Unable to Load IOU</h2>
        <p className="text-xs text-slate-500">{loadError || "IOU not found."}</p>
        <Link
          href="/admin/ious"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 text-xs font-semibold text-slate-700 hover:bg-slate-200"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to IOU Management</span>
        </Link>
      </div>
    );
  }

  const st = String(iou.status).toUpperCase();
  const isSettleable = ["ISSUED", "PARTIALLY_SETTLED", "AWAITING_REIMBURSEMENT"].includes(st);

  // Collect all settlement attachments for Documents tab
  const allDocuments = (iou.settlements || []).flatMap((s) => [
    ...(s.attachments || []).map((a) => ({ ...a, settlementNumber: s.settlementNumber })),
    ...(s.items || []).flatMap((it) =>
      (it.attachments || []).map((a) => ({
        ...a,
        settlementNumber: s.settlementNumber,
        lineDesc: it.description,
      }))
    ),
  ]);

  return (
    <div className="space-y-5">
      <CompanyPrintHeader
        title={`IOU Advance Request & Settlement Summary — ${iou.iouNumber}`}
        subtitle={`Job: ${iou.jobCode} — ${iou.jobName} | Employee: ${iou.requestedByName}`}
        rightLines={[
          `IOU Date: ${iou.iouDate}`,
          `Status: ${iou.status}`,
        ]}
      />
      {/* Top Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-3 border-b border-slate-200">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <Link
              href="/admin/ious"
              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
              title="Back to IOUs"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <h1 className="text-xl font-bold text-slate-900 font-mono">{iou.iouNumber}</h1>
            <StatusBadge status={iou.status} />
            {iou.hasUnresolvedSettlement && (
              <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-bold">
                Pending/Draft Settlement Exists
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">
            Job:{" "}
            <Link
              href={`/admin/jobs/${iou.jobId}`}
              className="font-semibold text-blue-600 hover:underline"
            >
              {iou.jobCode} — {iou.jobName}
            </Link>{" "}
            • Employee: <strong className="text-slate-800">{iou.requestedByName}</strong> • Date:{" "}
            <span className="font-mono">{iou.iouDate}</span>
          </p>
        </div>

        {/* Action Toolbar */}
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
              const wb = generateIouRequestWorkbook(iou);
              XLSX.writeFile(wb, `${iou.iouNumber.replace(/[^a-zA-Z0-9_-]/g, "_")}_IOU.xlsx`);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 cursor-pointer"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            <span>Excel</span>
          </button>
          <button
            type="button"
            onClick={() => void fetchIou()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>

          {canSubmit && ["DRAFT", "REJECTED"].includes(st) && (
            <button
              type="button"
              onClick={() => openWorkflow("SUBMIT")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Submit for Approval</span>
            </button>
          )}

          {canApprove && st === "SUBMITTED" && (
            <button
              type="button"
              onClick={() => openWorkflow("APPROVE")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Approve IOU</span>
            </button>
          )}

          {canReject && st === "SUBMITTED" && (
            <button
              type="button"
              onClick={() => openWorkflow("REJECT")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              <XCircle className="h-3.5 w-3.5" />
              <span>Reject</span>
            </button>
          )}

          {canIssue && st === "APPROVED" && (
            <button
              type="button"
              onClick={() => openWorkflow("ISSUE")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              <Banknote className="h-3.5 w-3.5" />
              <span>Issue Funds</span>
            </button>
          )}

          {canCreateSettlement && isSettleable && (
            <Link
              href={`/admin/iou-settlements/create?iouId=${iou.id}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white"
            >
              <Receipt className="h-3.5 w-3.5" />
              <span>Create Settlement</span>
            </Link>
          )}

          {canRecordReturn && isSettleable && iou.remainingBalance > 0 && (
            <button
              type="button"
              onClick={() => {
                setRetAmount(String(iou.remainingBalance));
                setRetDate(new Date().toISOString().split("T")[0]);
                setRetMethod("Cash");
                setRetRef("");
                setRetNotes("");
                setIsReturnOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 px-3 py-2 text-xs font-semibold text-blue-700 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Record Cash Return</span>
            </button>
          )}

          {canRecordReimbursement &&
            (iou.reimbursementDue > 0 ||
              (iou.totalReimbursedAmount || 0) > 0 ||
              (iou.employeePersonalContribution || 0) > 0 ||
              (iou.reimbursements?.length || 0) > 0 ||
              (iou.employeeReimbursementPayments?.length || 0) > 0) && (() => {
              const isReimbursementPaid = (iou.reimbursementDue || 0) <= 0;
              return (
                <button
                  type="button"
                  disabled={isReimbursementPaid || busyAction}
                  title={
                    isReimbursementPaid
                      ? "Reimbursement has already been paid in full"
                      : "Pay remaining employee reimbursement"
                  }
                  onClick={() => {
                    if (isReimbursementPaid || busyAction) return;
                    setRmbAmount(String(iou.reimbursementDue));
                    setRmbDate(new Date().toISOString().split("T")[0]);
                    setRmbMethod("Bank Transfer");
                    setRmbRef("");
                    setRmbNotes("");
                    setRmbFile(null);
                    setIsReimburseOpen(true);
                  }}
                  className={
                    isReimbursementPaid
                      ? "inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-400 cursor-not-allowed opacity-75"
                      : "inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 px-3 py-2 text-xs font-semibold text-rose-700 cursor-pointer"
                  }
                >
                  <DollarSign className="h-3.5 w-3.5" />
                  <span>{isReimbursementPaid ? "Reimbursement Paid" : "Pay Reimbursement"}</span>
                </button>
              );
            })()}

          {canCancel && ["DRAFT", "SUBMITTED", "REJECTED", "APPROVED", "ISSUED"].includes(st) && (
            <button
              type="button"
              onClick={() => openWorkflow("CANCEL")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 cursor-pointer"
            >
              <Ban className="h-3.5 w-3.5" />
              <span>Cancel IOU</span>
            </button>
          )}
        </div>
      </div>

      {(iou as any).dynamicApprovalWorkflow && (
        <ApprovalWorkflowTracker
          workflow={(iou as any).dynamicApprovalWorkflow}
          currentUserId={activeUserId || currentUserId}
          canApprovePerm={
            canApprove || can("approvalStages", "approveAssignedStage")
          }
          canRejectPerm={
            canReject || can("approvalStages", "rejectAssignedStage")
          }
          onActionCompleted={() => {
            showToast("IOU Approval Updated", "Stage decision recorded.", "success");
            void fetchIou();
          }}
          showRecordLink={false}
        />
      )}

      {/* Financial Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <span className="text-[10px] font-semibold uppercase text-slate-500 block">Requested</span>
          <span className="text-base font-bold font-mono text-slate-800 mt-1 block">
            {formatCurrency(iou.amountRequested, { showCurrencyPrefix: true })}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <span className="text-[10px] font-semibold uppercase text-slate-500 block">Approved</span>
          <span className="text-base font-bold font-mono text-blue-700 mt-1 block">
            {formatCurrency(iou.amountApproved, { showCurrencyPrefix: true })}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <span className="text-[10px] font-semibold uppercase text-slate-500 block">Actually Issued</span>
          <span className="text-base font-bold font-mono text-slate-900 mt-1 block">
            {formatCurrency(iou.amountIssued, { showCurrencyPrefix: true })}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <span className="text-[10px] font-semibold uppercase text-slate-500 block">Valid Settled Exp.</span>
          <span className="text-base font-bold font-mono text-emerald-700 mt-1 block">
            {formatCurrency(iou.totalSettledAmount, { showCurrencyPrefix: true })}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <span className="text-[10px] font-semibold uppercase text-slate-500 block">Cash Returned</span>
          <span className="text-base font-bold font-mono text-indigo-700 mt-1 block">
            {formatCurrency(iou.totalReturnedAmount, { showCurrencyPrefix: true })}
          </span>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <span className="text-[10px] font-semibold uppercase text-slate-500 block">
            {iou.reimbursementDue > 0 ? "Reimbursement Due" : "Unaccounted Balance"}
          </span>
          <span
            className={`text-base font-bold font-mono mt-1 block ${
              iou.reimbursementDue > 0
                ? "text-rose-700"
                : iou.remainingBalance > 0
                ? "text-amber-700"
                : "text-emerald-700"
            }`}
          >
            {iou.reimbursementDue > 0
              ? formatCurrency(iou.reimbursementDue, { showCurrencyPrefix: true })
              : formatCurrency(iou.remainingBalance, { showCurrencyPrefix: true })}
          </span>
        </div>
      </div>

      {/* Info Panel */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 p-4 space-y-2.5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
            IOU Purpose &amp; Issuance Details
          </h3>
          <p className="text-xs text-slate-800 bg-slate-50 rounded-lg p-3 border border-slate-200">
            {iou.purpose}
          </p>
          {iou.notes && (
            <p className="text-xs text-slate-600">
              <strong>Notes:</strong> {iou.notes}
            </p>
          )}
          {iou.advanceOverrideReason && (
            <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
              <strong>Advance Override Explanation:</strong> {iou.advanceOverrideReason}
            </p>
          )}
          {iou.rejectionReason && (
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
              <strong>Rejection Reason:</strong> {iou.rejectionReason}
            </p>
          )}
          {iou.cancellationReason && (
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
              <strong>Cancellation Reason:</strong> {iou.cancellationReason}
            </p>
          )}

          {/* Requested Job Cost Components */}
          <div className="pt-2 border-t border-slate-100 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-slate-800">
                Requested Job Components ({iou.requestedComponents?.length || 0})
              </h4>
              {(iou.requestedComponents?.length || 0) > 0 && (
                <span className="text-[11px] font-mono font-semibold text-blue-700">
                  Ref. Estimated Total:{" "}
                  {formatCurrency(
                    (iou.requestedComponents || []).reduce(
                      (acc, c) => acc + Number(c.estimatedTotalCost || 0),
                      0
                    ),
                    { showCurrencyPrefix: true }
                  )}
                </span>
              )}
            </div>

            {(iou.requestedComponents || []).length === 0 ? (
              <p className="text-[11px] text-slate-400 italic">
                No individual Job quotation components attached to this IOU request.
              </p>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 font-semibold">
                    <tr>
                      <th className="px-3 py-2">Category</th>
                      <th className="px-3 py-2">Component / Item Description</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2 text-right">Qty</th>
                      <th className="px-3 py-2 text-right">Unit Rate</th>
                      <th className="px-3 py-2 text-right">Est. Total</th>
                      <th className="px-3 py-2 text-right">Requested IOU</th>
                      <th className="px-3 py-2 text-right">Approved IOU</th>
                      <th className="px-3 py-2 text-right">Fund Issued</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(iou.requestedComponents || []).map((comp) => (
                      <tr key={comp.id} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-semibold text-slate-700">
                          {comp.categoryName}
                        </td>
                        <td className="px-3 py-2 text-slate-900">
                          {comp.itemNumber != null && (
                            <span className="font-mono text-[10px] text-slate-500 mr-1.5">
                              #{comp.itemNumber}
                            </span>
                          )}
                          {comp.itemDescription}
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {comp.rcNrc || "—"}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-slate-700">
                          {comp.estimatedQuantity}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-slate-700">
                          {formatCurrency(comp.estimatedRate)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold text-slate-700">
                          {formatCurrency(comp.estimatedTotalCost)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold text-blue-700">
                          {formatCurrency(comp.requestedAmount || 0)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-emerald-700">
                          {comp.approvedAmount > 0 ? formatCurrency(comp.approvedAmount) : "—"}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-indigo-700">
                          {(comp.issuedAmount || 0) > 0 ? formatCurrency(comp.issuedAmount || 0) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2 text-xs">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Workflow Sign-Offs
          </h3>
          <div className="divide-y divide-slate-100">
            <div className="py-1.5 flex justify-between">
              <span className="text-slate-500">Created By</span>
              <span className="font-semibold text-slate-800">{iou.createdByName || "—"}</span>
            </div>
            <div className="py-1.5 flex justify-between">
              <span className="text-slate-500">Submitted</span>
              <span className="font-medium text-slate-800">
                {iou.submittedByName ? `${iou.submittedByName} (${iou.submittedAt?.split("T")[0]})` : "—"}
              </span>
            </div>
            <div className="py-1.5 flex justify-between">
              <span className="text-slate-500">Approved</span>
              <span className="font-medium text-slate-800">
                {iou.approvedByName ? `${iou.approvedByName} (${iou.approvedAt?.split("T")[0]})` : "—"}
              </span>
            </div>
            <div className="py-1.5 flex justify-between">
              <span className="text-slate-500">Issued</span>
              <span className="font-medium text-slate-800">
                {iou.issuedByName
                  ? `${iou.issuedByName} (${iou.issuedAt?.split("T")[0]})`
                  : "Not Issued"}
              </span>
            </div>
            {iou.issueMethod && (
              <div className="py-1.5 flex justify-between">
                <span className="text-slate-500">Issue Method / Ref</span>
                <span className="font-mono text-slate-800">
                  {iou.issueMethod} {iou.issueReference ? `• ${iou.issueReference}` : ""}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1.5 border-b border-slate-200">
        {[
          { key: "settlements", label: `Settlements (${iou.settlements?.length || 0})` },
          {
            key: "returns",
            label: `Returns & Reimbursements (${(iou.returns?.length || 0) + (iou.reimbursements?.length || 0)})`,
          },
          { key: "documents", label: `Supporting Bills (${allDocuments.length})` },
          {
            key: "audit",
            label: `Approval & Audit History (${(iou.approvalHistory?.length || 0) + (iou.auditLogs?.length || 0)})`,
          },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setActiveTab(t.key as any)}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === t.key
                ? "border-[#2563EB] text-[#2563EB]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {activeTab === "settlements" && (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          {(iou.settlements || []).length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Receipt className="h-9 w-9 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-700">No Settlements Recorded Yet</p>
              <p className="text-xs text-slate-500">
                {isSettleable
                  ? "Use Create Settlement to submit actual expense lines and upload bills/receipts."
                  : "Settlements can only be recorded once this IOU is formally Issued."}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3">Settlement #</th>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Employee</th>
                    <th className="px-4 py-3 text-center">Expense Lines</th>
                    <th className="px-4 py-3 text-right">Total Expense</th>
                    <th className="px-4 py-3 text-center">Status</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(iou.settlements || []).map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono font-bold">
                        <Link
                          href={`/admin/iou-settlements/${s.id}`}
                          className="text-[#2563EB] hover:underline"
                        >
                          {s.settlementNumber}
                        </Link>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-600">{s.settlementDate}</td>
                      <td className="px-4 py-3 text-slate-800">{s.employeeName}</td>
                      <td className="px-4 py-3 text-center">
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                          {s.items?.length || 0} line(s)
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-slate-900">
                        {formatCurrency(s.totalExpenseAmount, { showCurrencyPrefix: true })}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <StatusBadge status={s.status} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/admin/iou-settlements/${s.id}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 font-semibold"
                        >
                          <span>Inspect</span>
                          <ArrowUpRight className="h-3 w-3" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeTab === "returns" && (
        <div className="space-y-4">
          {/* Cash Returns */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase text-slate-700">
                Cash / Bank Returns to Company ({iou.returns?.length || 0})
              </h4>
            </div>
            {(iou.returns || []).length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No cash returns recorded for this IOU.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5">Return #</th>
                      <th className="px-4 py-2.5">Date</th>
                      <th className="px-4 py-2.5">Method &amp; Ref</th>
                      <th className="px-4 py-2.5">Received By</th>
                      <th className="px-4 py-2.5 text-right">Amount</th>
                      <th className="px-4 py-2.5 text-center">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(iou.returns || []).map((r) => (
                      <tr key={r.id}>
                        <td className="px-4 py-2.5 font-mono font-bold text-slate-900">
                          {r.returnNumber}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">{r.returnDate}</td>
                        <td className="px-4 py-2.5">
                          <span className="font-medium text-slate-800">{r.paymentMethod}</span>
                          {r.referenceNumber && (
                            <span className="block text-[10px] font-mono text-slate-400">
                              Ref: {r.referenceNumber}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{r.receivedByName || "—"}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-indigo-700">
                          {formatCurrency(r.amount, { showCurrencyPrefix: true })}
                        </td>
                        <td className="px-4 py-2.5 text-center">
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {canRecordReturn && r.status === "RECORDED" && (
                            <button
                              type="button"
                              onClick={() => {
                                setCancellingReturnId(r.id);
                                setCancelReturnReason("");
                              }}
                              className="text-rose-600 hover:underline text-[11px] font-semibold cursor-pointer"
                            >
                              Cancel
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

          {/* Reimbursements */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase text-slate-700">
                Employee Reimbursements (
                {(iou.reimbursements?.length || 0) + (iou.employeeReimbursementPayments?.length || 0)}
                )
              </h4>
            </div>
            {(iou.reimbursements || []).length === 0 &&
            (iou.employeeReimbursementPayments || []).length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No reimbursements recorded for this IOU.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5">Reimb. #</th>
                      <th className="px-4 py-2.5">Payment Date</th>
                      <th className="px-4 py-2.5">Method &amp; Ref</th>
                      <th className="px-4 py-2.5">Paid By</th>
                      <th className="px-4 py-2.5 text-right">Amount</th>
                      <th className="px-4 py-2.5 text-center">Status</th>
                      <th className="px-4 py-2.5">Proof</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(iou.reimbursements || []).map((rmb) => (
                      <tr key={`rmb-${rmb.id}`}>
                        <td className="px-4 py-2.5 font-mono font-bold text-slate-900">
                          {rmb.reimbursementNumber}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">
                          {rmb.paymentDate || "—"}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="font-medium text-slate-800">
                            {rmb.paymentMethod || "—"}
                          </span>
                          {rmb.referenceNumber && (
                            <span className="block text-[10px] font-mono text-slate-400">
                              Ref: {rmb.referenceNumber}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{rmb.paidByName || "—"}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-emerald-700">
                          {formatCurrency(rmb.amount, { showCurrencyPrefix: true })}
                        </td>
                        <td className="px-4 py-2.5 text-center">
                          <StatusBadge status={rmb.status} />
                        </td>
                        <td className="px-4 py-2.5">
                          {rmb.attachmentStoragePath ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handlePreviewAttachment(
                                  `/api/ious/${iou.id}/reimbursements/${rmb.id}`,
                                  rmb.attachmentName || "reimbursement-proof",
                                  rmb.attachmentSize || undefined,
                                  rmb.reimbursementNumber
                                )
                              }
                              className="inline-flex items-center gap-1 text-blue-600 hover:underline font-semibold cursor-pointer"
                            >
                              <Eye className="h-3 w-3" />
                              <span>View Proof</span>
                            </button>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {(iou.employeeReimbursementPayments || []).map((ep) => (
                      <tr key={`ep-${ep.id}`}>
                        <td className="px-4 py-2.5 font-mono font-bold text-slate-900">
                          {ep.paymentNumber}
                          {ep.reimbursementNumber && (
                            <span className="block text-[10px] font-normal text-slate-400">
                              {ep.reimbursementNumber}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">
                          {ep.paymentDate || "—"}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="font-medium text-slate-800">
                            {ep.paymentMethod || "—"}
                          </span>
                          {ep.referenceNumber && (
                            <span className="block text-[10px] font-mono text-slate-400">
                              Ref: {ep.referenceNumber}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-700">{ep.createdByName || "—"}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-emerald-700">
                          {formatCurrency(ep.amount, { showCurrencyPrefix: true })}
                        </td>
                        <td className="px-4 py-2.5 text-center">
                          <StatusBadge status={ep.status === "ACTIVE" ? "PAID" : ep.status} />
                        </td>
                        <td className="px-4 py-2.5">
                          {ep.hasAttachment && ep.attachmentUrl ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handlePreviewAttachment(
                                  ep.attachmentUrl!,
                                  ep.attachmentName || "reimbursement-receipt",
                                  ep.attachmentSize || undefined,
                                  ep.paymentNumber
                                )
                              }
                              className="inline-flex items-center gap-1 text-blue-600 hover:underline font-semibold cursor-pointer"
                            >
                              <Eye className="h-3 w-3" />
                              <span>View Proof</span>
                            </button>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === "documents" && (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          {allDocuments.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              No supporting bills or receipts have been uploaded for this IOU yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {allDocuments.map((doc: any) => (
                <div
                  key={doc.id}
                  className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 truncate">{doc.fileName}</p>
                    <p className="text-[11px] text-slate-500">
                      {doc.settlementNumber} •{" "}
                      {doc.lineDesc ? `Line: ${doc.lineDesc}` : "Settlement Document"} •{" "}
                      {doc.fileSize}
                    </p>
                  </div>
                  {canDownloadAttachment && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void handlePreviewAttachment(
                            `/api/iou-settlements/attachments/${doc.id}`,
                            doc.fileName,
                            doc.fileSize,
                            doc.settlementNumber
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-semibold cursor-pointer"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Preview</span>
                      </button>
                      <a
                        href={`/api/iou-settlements/attachments/${doc.id}?action=download`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-100 text-xs font-semibold"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Download</span>
                      </a>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activeTab === "audit" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
            <h4 className="text-xs font-bold uppercase text-slate-700">Approval &amp; Issue History</h4>
            <div className="space-y-2.5">
              {(iou.approvalHistory || []).map((h) => (
                <div key={h.id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900">{h.action}</span>
                    <span className="text-[10px] font-mono text-slate-400">
                      {h.createdAt.replace("T", " ").slice(0, 16)}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    {h.previousStatus} → <strong>{h.newStatus}</strong> by {h.userName || "System"}
                  </p>
                  {h.reason && <p className="text-[11px] text-rose-700 mt-1">Reason: {h.reason}</p>}
                  {h.notes && <p className="text-[11px] text-slate-500 mt-0.5">Notes: {h.notes}</p>}
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
            <h4 className="text-xs font-bold uppercase text-slate-700">Audit Trail</h4>
            <div className="space-y-2.5">
              {(iou.auditLogs || []).map((l) => (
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
      )}

      {/* Workflow Action Modal */}
      <Modal
        isOpen={Boolean(workflowModal)}
        onClose={() => !busyAction && setWorkflowModal(null)}
        title={
          workflowModal === "APPROVE"
            ? `Approve IOU ${iou.iouNumber}`
            : workflowModal === "ISSUE"
            ? `Issue Funds — ${iou.iouNumber}`
            : workflowModal === "REJECT"
            ? `Reject IOU ${iou.iouNumber}`
            : workflowModal === "CANCEL"
            ? `Cancel IOU ${iou.iouNumber}`
            : `Submit IOU ${iou.iouNumber}`
        }
        maxWidth="md"
      >
        <div className="space-y-4">
          {workflowModal === "APPROVE" && (
            <div className="space-y-3">
              {(iou.requestedComponents || []).length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-2 max-h-52 overflow-y-auto">
                  <p className="text-[11px] font-bold text-slate-700">
                    Component-Wise Approved Allocations (Overrun Baseline)
                  </p>
                  {(iou.requestedComponents || []).map((rc) => (
                    <div key={rc.id} className="flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 flex-1">
                        <span className="font-medium text-slate-800 block truncate">
                          {rc.itemDescription}
                        </span>
                        <span className="text-[10px] text-slate-500 font-mono">
                          Req: {formatCurrency(rc.requestedAmount || 0)} • Est:{" "}
                          {formatCurrency(rc.estimatedTotalCost)}
                        </span>
                      </div>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={wfCompApprovedMap[rc.jobCostItemId] ?? "0"}
                        onChange={(e) => {
                          const next = { ...wfCompApprovedMap, [rc.jobCostItemId]: e.target.value };
                          setWfCompApprovedMap(next);
                          const total = Object.values(next).reduce(
                            (sum, v) => sum + (Number.isFinite(Number(v)) ? Number(v) : 0),
                            0
                          );
                          setWfAmountApproved((Math.round(total * 100) / 100).toFixed(2));
                        }}
                        className="h-8 w-28 rounded border border-slate-300 bg-white px-2 text-right font-mono text-xs"
                      />
                    </div>
                  ))}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Total Amount Approved (LKR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={wfAmountApproved}
                  onChange={(e) => setWfAmountApproved(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono font-bold"
                />
                <p className="text-[10px] text-slate-400 mt-1">
                  Requested: {formatCurrency(iou.amountRequested, { showCurrencyPrefix: true })}
                </p>
              </div>
            </div>
          )}

          {workflowModal === "ISSUE" && (
            <>
              {(iou.requestedComponents || []).length > 0 && (
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5 space-y-2 max-h-48 overflow-y-auto">
                  <p className="text-[11px] font-bold text-indigo-950">
                    Component-Wise Actual Fund Issued (Reimbursement Baseline)
                  </p>
                  {(iou.requestedComponents || []).map((rc) => (
                    <div key={rc.id} className="flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 flex-1">
                        <span className="font-medium text-slate-800 block truncate">
                          {rc.itemDescription}
                        </span>
                        <span className="text-[10px] text-slate-500 font-mono">
                          Orig: {formatCurrency(rc.estimatedTotalCost)} • Approved:{" "}
                          {formatCurrency(rc.approvedAmount || 0)}
                        </span>
                      </div>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={wfCompIssuedMap[rc.jobCostItemId] ?? "0"}
                        onChange={(e) => {
                          const next = { ...wfCompIssuedMap, [rc.jobCostItemId]: e.target.value };
                          setWfCompIssuedMap(next);
                          const total = Object.values(next).reduce(
                            (sum, v) => sum + (Number.isFinite(Number(v)) ? Number(v) : 0),
                            0
                          );
                          setWfAmountIssued((Math.round(total * 100) / 100).toFixed(2));
                        }}
                        className="h-8 w-28 rounded border border-indigo-300 bg-white px-2 text-right font-mono text-xs"
                      />
                    </div>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Amount Issued (LKR)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={wfAmountIssued}
                    onChange={(e) => setWfAmountIssued(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Issue Date
                  </label>
                  <input
                    type="date"
                    value={wfIssueDate}
                    onChange={(e) => setWfIssueDate(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Payment Method
                  </label>
                  <select
                    value={wfIssueMethod}
                    onChange={(e) => setWfIssueMethod(e.target.value)}
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs bg-white"
                  >
                    {IOU_PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Reference / Voucher #
                  </label>
                  <input
                    type="text"
                    value={wfIssueRef}
                    onChange={(e) => setWfIssueRef(e.target.value)}
                    placeholder="e.g. CHQ-1042"
                    className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs"
                  />
                </div>
              </div>
              {(Number(wfAmountIssued || 0) > Number(iou.amountRequested || 0) ||
                Number(wfAmountIssued || 0) > Number(iou.amountApproved || 0)) && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 space-y-1.5">
                  <label className="block text-xs font-bold text-amber-900">
                    Mandatory Advance Override Explanation <span className="text-rose-600">*</span>
                  </label>
                  <p className="text-[11px] text-amber-800">
                    Actual advance (LKR {Number(wfAmountIssued || 0).toFixed(2)}) exceeds the original
                    requested/approved amount ({formatCurrency(iou.amountRequested)}). An authorized explanation
                    is required.
                  </p>
                  <textarea
                    rows={2}
                    value={wfAdvanceOverrideReason}
                    onChange={(e) => setWfAdvanceOverrideReason(e.target.value)}
                    placeholder="Explain why actual advance exceeds requested amount..."
                    className="w-full rounded-lg border border-amber-300 bg-white p-2 text-xs"
                  />
                </div>
              )}
            </>
          )}

          {(workflowModal === "REJECT" || workflowModal === "CANCEL" || workflowModal === "APPROVE") && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Reason {(workflowModal === "REJECT" || workflowModal === "CANCEL") && <span className="text-rose-500">*</span>}
              </label>
              <textarea
                rows={2}
                value={wfReason}
                onChange={(e) => setWfReason(e.target.value)}
                placeholder="Enter reason..."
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
              className="h-9 px-3 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleWorkflowSubmit()}
              className="h-9 px-4 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {busyAction && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Confirm</span>
            </button>
          </div>
        </div>
      </Modal>

      {/* Record Return Modal */}
      <Modal
        isOpen={isReturnOpen}
        onClose={() => !busyAction && setIsReturnOpen(false)}
        title={`Record Cash Return — ${iou.iouNumber}`}
        maxWidth="md"
      >
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Return Date</label>
              <input
                type="date"
                value={retDate}
                onChange={(e) => setRetDate(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Amount Returned (LKR)
              </label>
              <input
                type="number"
                step="0.01"
                value={retAmount}
                onChange={(e) => setRetAmount(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Method</label>
              <select
                value={retMethod}
                onChange={(e) => setRetMethod(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs bg-white"
              >
                {IOU_PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Reference #</label>
              <input
                type="text"
                value={retRef}
                onChange={(e) => setRetRef(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
            <textarea
              rows={2}
              value={retNotes}
              onChange={(e) => setRetNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-200 p-2.5 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setIsReturnOpen(false)}
              className="h-9 px-3 rounded-lg border border-slate-200 text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleRecordReturn()}
              className="h-9 px-4 rounded-lg bg-[#2563EB] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
            >
              Save Return
            </button>
          </div>
        </div>
      </Modal>

      {/* Cancel Return Modal */}
      <Modal
        isOpen={Boolean(cancellingReturnId)}
        onClose={() => !busyAction && setCancellingReturnId(null)}
        title="Cancel Recorded Cash Return"
        maxWidth="sm"
      >
        <div className="space-y-3">
          <label className="block text-xs font-semibold text-slate-700">
            Cancellation Reason <span className="text-rose-500">*</span>
          </label>
          <textarea
            rows={2}
            value={cancelReturnReason}
            onChange={(e) => setCancelReturnReason(e.target.value)}
            className="w-full rounded-lg border border-slate-200 p-2.5 text-xs"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCancellingReturnId(null)}
              className="h-8 px-3 rounded-lg border border-slate-200 text-xs font-semibold cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={busyAction}
              onClick={() => void handleCancelReturn()}
              className="h-8 px-3.5 rounded-lg bg-rose-600 text-xs font-semibold text-white cursor-pointer"
            >
              Confirm Cancel
            </button>
          </div>
        </div>
      </Modal>

      {/* Pay Reimbursement Modal */}
      <Modal
        isOpen={isReimburseOpen}
        onClose={() => !busyAction && setIsReimburseOpen(false)}
        title={`Pay Employee Reimbursement — ${iou.iouNumber}`}
        maxWidth="md"
      >
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Payment Date
              </label>
              <input
                type="date"
                value={rmbDate}
                onChange={(e) => setRmbDate(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Amount (LKR)
              </label>
              <input
                type="number"
                step="0.01"
                value={rmbAmount}
                onChange={(e) => setRmbAmount(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs font-mono"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Method</label>
              <select
                value={rmbMethod}
                onChange={(e) => setRmbMethod(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs bg-white"
              >
                {IOU_PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Reference #</label>
              <input
                type="text"
                value={rmbRef}
                onChange={(e) => setRmbRef(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Payment Proof (PDF / Image)
            </label>
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              onChange={(e) => setRmbFile(e.target.files?.[0] || null)}
              className="text-xs text-slate-600"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
            <textarea
              rows={2}
              value={rmbNotes}
              onChange={(e) => setRmbNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-200 p-2.5 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setIsReimburseOpen(false)}
              className="h-9 px-3 rounded-lg border border-slate-200 text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busyAction || (iou.reimbursementDue || 0) <= 0}
              onClick={() => void handleRecordReimbursement()}
              className="h-9 px-4 rounded-lg bg-emerald-600 text-xs font-semibold text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {(iou.reimbursementDue || 0) <= 0 ? "Already Paid" : "Record Paid Reimbursement"}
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
