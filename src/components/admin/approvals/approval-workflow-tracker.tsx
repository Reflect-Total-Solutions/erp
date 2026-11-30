"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Clock,
  XCircle,
  Users,
  GitBranch,
  Check,
  X,
  MessageSquarePlus,
  History,
  ExternalLink,
  Loader2,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
} from "lucide-react";
import { Modal } from "@/components/admin/ui/modal";
import type { ApprovalWorkflow, ApprovalWorkflowStageItem } from "@/types/admin";

interface ApprovalWorkflowTrackerProps {
  workflow: ApprovalWorkflow;
  currentUserId?: string | null;
  canApprovePerm?: boolean;
  canRejectPerm?: boolean;
  onActionCompleted?: (updatedWorkflow: ApprovalWorkflow) => void;
  showRecordLink?: boolean;
  compact?: boolean;
  title?: string;
}

const STATUS_BADGE_MAP: Record<
  string,
  { label: string; bg: string; text: string; border: string }
> = {
  IN_PROGRESS: {
    label: "In Progress",
    bg: "bg-amber-50",
    text: "text-amber-700",
    border: "border-amber-200",
  },
  APPROVED: {
    label: "Approved",
    bg: "bg-emerald-50",
    text: "text-emerald-700",
    border: "border-emerald-200",
  },
  REJECTED: {
    label: "Rejected",
    bg: "bg-rose-50",
    text: "text-rose-700",
    border: "border-rose-200",
  },
  CANCELLED: {
    label: "Cancelled",
    bg: "bg-slate-100",
    text: "text-slate-600",
    border: "border-slate-200",
  },
};

export function ApprovalWorkflowTracker({
  workflow,
  currentUserId,
  canApprovePerm = true,
  canRejectPerm = true,
  onActionCompleted,
  showRecordLink = true,
  compact = false,
  title,
}: ApprovalWorkflowTrackerProps) {
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [commentText, setCommentText] = useState("");
  const [showCommentInput, setShowCommentInput] = useState(false);
  const [showHistory, setShowHistory] = useState(!compact);
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  const stages = (workflow.stages || []).slice().sort((a, b) => a.stageOrder - b.stageOrder);
  const pendingStage: ApprovalWorkflowStageItem | null =
    stages.find((s) => s.status === "PENDING") || null;

  const currentUserApprover =
    pendingStage && currentUserId
      ? pendingStage.approvers.find((ap) => ap.userId === currentUserId) || null
      : null;

  const isAssignedPending = Boolean(
    workflow.status === "IN_PROGRESS" &&
      currentUserApprover &&
      !currentUserApprover.hasApproved &&
      !currentUserApprover.hasRejected
  );

  const canActApprove =
    typeof workflow.canCurrentUserApprove === "boolean"
      ? workflow.canCurrentUserApprove
      : isAssignedPending && canApprovePerm;
  const canActReject =
    typeof workflow.canCurrentUserReject === "boolean"
      ? workflow.canCurrentUserReject
      : isAssignedPending && canRejectPerm;

  const completedStagesCount = stages.filter((s) => s.status === "APPROVED").length;
  const progressPercent =
    stages.length > 0 ? Math.round((completedStagesCount / stages.length) * 100) : 0;

  const badge = STATUS_BADGE_MAP[workflow.status] || STATUS_BADGE_MAP.IN_PROGRESS;

  const submitAction = async (
    action: "APPROVE" | "REJECT" | "COMMENT",
    comment?: string
  ) => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/approval-workflows/${workflow.id}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          comment: comment?.trim() || undefined,
          expectedStageOrder: pendingStage?.stageOrder,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || `Failed to ${action.toLowerCase()} stage.`);
      }
      if (action === "REJECT") {
        setRejectModalOpen(false);
        setRejectReason("");
      }
      if (action === "COMMENT") {
        setCommentText("");
        setShowCommentInput(false);
      }
      if (onActionCompleted && json.data) {
        onActionCompleted(json.data);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Workflow action failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-2xs overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900">
              <GitBranch className="h-4 w-4 text-blue-600 shrink-0" />
              {title || workflow.templateName}
            </span>
            <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-slate-200/70 text-slate-700">
              {workflow.workflowNumber}
            </span>
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full border ${badge.bg} ${badge.text} ${badge.border}`}
            >
              {badge.label}
            </span>
            {workflow.cycleNumber > 1 && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200">
                Cycle {workflow.cycleNumber}
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            Stage {Math.min(workflow.currentStageOrder, Math.max(1, workflow.totalStages))} of{" "}
            {workflow.totalStages} ({completedStagesCount}/{workflow.totalStages} completed)
            {workflow.submittedByName ? ` • Submitted by ${workflow.submittedByName}` : ""}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {showRecordLink && workflow.recordLinkUrl && (
            <Link
              href={workflow.recordLinkUrl}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5 text-blue-600" />
              <span>Open {workflow.recordReference}</span>
            </Link>
          )}
          <button
            type="button"
            onClick={() => setShowCommentInput((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <MessageSquarePlus className="h-3.5 w-3.5 text-slate-500" />
            <span>Comment</span>
          </button>
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <History className="h-3.5 w-3.5 text-slate-500" />
            <span>History ({workflow.histories?.length || 0})</span>
            {showHistory ? (
              <ChevronUp className="h-3 w-3 text-slate-400" />
            ) : (
              <ChevronDown className="h-3 w-3 text-slate-400" />
            )}
          </button>
        </div>
      </div>

      {/* Progress bar */}
      <div className="h-1.5 w-full bg-slate-100">
        <div
          className={`h-full transition-all duration-300 ${
            workflow.status === "REJECTED"
              ? "bg-rose-500"
              : workflow.status === "APPROVED"
              ? "bg-emerald-500"
              : "bg-blue-600"
          }`}
          style={{
            width: `${
              workflow.status === "APPROVED" ? 100 : Math.max(progressPercent, 8)
            }%`,
          }}
        />
      </div>

      {/* Inline comment drawer */}
      {showCommentInput && (
        <div className="px-4 py-3 bg-blue-50/40 border-b border-slate-200 flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            placeholder="Write a review note or comment for the workflow log..."
            className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting || !commentText.trim()}
              onClick={() => submitAction("COMMENT", commentText)}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3 w-3 animate-spin" />}
              <span>Post Comment</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCommentInput(false)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Error banner */}
      {errorMsg && (
        <div className="mx-4 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Active Action Callout for current pending stage */}
      {workflow.status === "IN_PROGRESS" && pendingStage && (
        <div className="mx-4 mt-3.5 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-bold text-amber-900">
              Active Stage {pendingStage.stageOrder}: {pendingStage.stageName}
            </p>
            <p className="text-[11px] text-amber-800 mt-0.5">
              Rule:{" "}
              <strong>
                {pendingStage.approvalRule === "ALL_REQUIRED"
                  ? "ALL assigned approvers must approve"
                  : "ANY ONE assigned approver can approve"}
              </strong>{" "}
              •{" "}
              {canActApprove || canActReject
                ? "You are assigned to decide this stage."
                : currentUserApprover?.hasApproved
                ? "You have approved this stage. Waiting for remaining assigned approver(s)."
                : `Waiting for: ${pendingStage.approvers
                    .filter((a) => !a.hasApproved && !a.hasRejected)
                    .map((a) => a.userName)
                    .join(", ")}`}
            </p>
          </div>

          {(canActApprove || canActReject) && (
            <div className="flex items-center gap-2 shrink-0">
              {canActApprove && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => submitAction("APPROVE")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  <span>Approve Stage {pendingStage.stageOrder}</span>
                </button>
              )}
              {canActReject && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setRejectModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 transition-colors disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Reject</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Rejection Notice */}
      {workflow.status === "REJECTED" && workflow.rejectionReason && (
        <div className="mx-4 mt-3.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
          <span className="font-bold">
            Rejected{workflow.rejectedByName ? ` by ${workflow.rejectedByName}` : ""}:
          </span>{" "}
          {workflow.rejectionReason}
        </div>
      )}

      {/* Stages Timeline */}
      <div className="p-4 space-y-2.5">
        {stages.map((st) => {
          const isApproved = st.status === "APPROVED";
          const isPending = st.status === "PENDING";
          const isRejected = st.status === "REJECTED";
          const isSuperseded = st.status === "SUPERSEDED" || st.status === "SKIPPED";

          return (
            <div
              key={st.id}
              className={`rounded-lg border p-3 transition-colors ${
                isPending
                  ? "border-amber-300 bg-amber-50/40"
                  : isApproved
                  ? "border-emerald-200 bg-emerald-50/30"
                  : isRejected
                  ? "border-rose-300 bg-rose-50/40"
                  : isSuperseded
                  ? "border-slate-200 bg-slate-50 opacity-70"
                  : "border-slate-200 bg-white"
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="mt-0.5 shrink-0">
                    {isApproved ? (
                      <CheckCircle2 className="h-4.5 w-4.5 text-emerald-600" />
                    ) : isPending ? (
                      <Clock className="h-4.5 w-4.5 text-amber-600" />
                    ) : isRejected ? (
                      <XCircle className="h-4.5 w-4.5 text-rose-600" />
                    ) : (
                      <span className="inline-flex h-4.5 w-4.5 items-center justify-center rounded-full border border-slate-300 text-[10px] font-bold text-slate-500">
                        {st.stageOrder}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-slate-900">
                        Stage {st.stageOrder}: {st.stageName}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-slate-100 text-slate-600">
                        <Users className="h-3 w-3" />
                        {st.approvalRule === "ALL_REQUIRED" ? "All Required" : "Any One"}
                      </span>
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        {st.status}
                      </span>
                    </div>
                    {st.description && (
                      <p className="text-[11px] text-slate-500 mt-0.5">{st.description}</p>
                    )}
                    {st.decidedBySummary && (
                      <p className="text-[11px] text-slate-700 font-medium mt-1">
                        {st.decidedBySummary}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* Assigned approvers chips */}
              <div className="mt-2.5 flex flex-wrap gap-1.5 pl-7">
                {st.approvers.map((ap) => (
                  <span
                    key={ap.id}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                      ap.hasRejected
                        ? "border-rose-200 bg-rose-50 text-rose-700"
                        : ap.hasApproved
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : isPending
                        ? "border-amber-200 bg-white text-slate-800"
                        : "border-slate-200 bg-slate-50 text-slate-600"
                    }`}
                  >
                    {ap.hasApproved ? (
                      <ShieldCheck className="h-3 w-3 text-emerald-600" />
                    ) : ap.hasRejected ? (
                      <XCircle className="h-3 w-3 text-rose-600" />
                    ) : (
                      <Clock className="h-3 w-3 text-slate-400" />
                    )}
                    <span>{ap.userName}</span>
                    {ap.userId === currentUserId && (
                      <span className="text-[9px] font-bold uppercase text-blue-600">
                        (You)
                      </span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* Action History */}
      {showHistory && (workflow.histories?.length || 0) > 0 && (
        <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-3">
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
            Approval Action Log
          </h4>
          <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
            {(workflow.histories || []).map((h) => (
              <div
                key={h.id}
                className="rounded-lg border border-slate-200/80 bg-white px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <span className="font-semibold text-slate-900">{h.actorName}</span>{" "}
                  <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                    {h.action}
                  </span>
                  {h.stageOrder && h.stageName && (
                    <span className="text-slate-600">
                      {" "}
                      on Stage {h.stageOrder} ({h.stageName})
                    </span>
                  )}
                  {h.comment && <p className="text-slate-600 mt-0.5 italic">&ldquo;{h.comment}&rdquo;</p>}
                </div>
                <span className="text-[10px] text-slate-400 whitespace-nowrap">
                  {h.createdAt ? new Date(h.createdAt).toLocaleString() : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Mandatory Rejection Reason Modal */}
      <Modal
        isOpen={rejectModalOpen}
        onClose={() => !submitting && setRejectModalOpen(false)}
        title={`Reject Stage ${pendingStage?.stageOrder || ""}: ${pendingStage?.stageName || ""}`}
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-600">
            Rejecting this stage halts the entire workflow (
            <strong>{workflow.workflowNumber}</strong>) and marks all subsequent stages as
            superseded. Provide a mandatory reason below.
          </p>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Rejection Reason <span className="text-rose-500">*</span>
            </label>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain why this stage is rejected..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:outline-hidden focus:ring-2 focus:ring-rose-500"
            />
          </div>
          {errorMsg && <p className="text-xs text-rose-600">{errorMsg}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setRejectModalOpen(false)}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={submitting || !rejectReason.trim()}
              onClick={() => submitAction("REJECT", rejectReason)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Confirm Rejection</span>
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
