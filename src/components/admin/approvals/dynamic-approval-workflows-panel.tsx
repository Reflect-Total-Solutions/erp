"use client";

import React, { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  GitBranch,
  Clock,
  CheckCircle2,
  XCircle,
  Layers,
  ExternalLink,
  Search,
  ChevronDown,
  ChevronUp,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { ERP_APPROVAL_OPERATIONS } from "@/lib/approval-engine-registry";
import { ApprovalWorkflowTracker } from "@/components/admin/approvals/approval-workflow-tracker";
import type { ApprovalWorkflow } from "@/types/admin";

type DashboardTab = "my-pending" | "my-completed" | "all" | "rejected" | "completed";

export function DynamicApprovalWorkflowsPanel() {
  const { currentUserId, activeUserId, showToast, can } = useAdminData();
  const viewerId = currentUserId || activeUserId;

  const [tab, setTab] = useState<DashboardTab>("my-pending");
  const [moduleFilter, setModuleFilter] = useState<string>("ALL");
  const [search, setSearch] = useState("");
  const [workflows, setWorkflows] = useState<ApprovalWorkflow[]>([]);
  const [summary, setSummary] = useState({
    myPendingCount: 0,
    myCompletedCount: 0,
    inProgressCount: 0,
    completedCount: 0,
    rejectedCount: 0,
    allCount: 0,
  });
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const fetchWorkflows = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        tab,
        limit: "25",
      });
      if (moduleFilter !== "ALL") qs.set("moduleKey", moduleFilter);
      if (search.trim()) qs.set("search", search.trim());

      const res = await fetch(`/api/approval-workflows?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Failed to load approval workflows.");
      }
      setWorkflows(json.data || []);
      if (json.summary) setSummary(json.summary);
    } catch (err: any) {
      showToast("Error", err?.message || "Could not load workflows.", "error");
    } finally {
      setLoading(false);
    }
  }, [tab, moduleFilter, search, showToast]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchWorkflows();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchWorkflows]);

  const tabs: { key: DashboardTab; label: string; count: number; color: string }[] = [
    {
      key: "my-pending",
      label: "Pending My Approvals",
      count: summary.myPendingCount,
      color: "bg-amber-100 text-amber-800 border-amber-200",
    },
    {
      key: "my-completed",
      label: "Completed by Me",
      count: summary.myCompletedCount,
      color: "bg-emerald-100 text-emerald-800 border-emerald-200",
    },
    {
      key: "all",
      label: "All Approval Requests",
      count: summary.allCount,
      color: "bg-slate-200 text-slate-800 border-slate-300",
    },
    {
      key: "rejected",
      label: "Rejected Requests",
      count: summary.rejectedCount,
      color: "bg-rose-100 text-rose-800 border-rose-200",
    },
    {
      key: "completed",
      label: "Completed Workflows",
      count: summary.completedCount,
      color: "bg-blue-100 text-blue-800 border-blue-200",
    },
  ];

  return (
    <div className="space-y-4">
      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                tab === t.key
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <span>{t.label}</span>
              <span
                className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold border ${
                  tab === t.key ? "bg-white/20 text-white border-white/20" : t.color
                }`}
              >
                {t.count}
              </span>
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => fetchWorkflows()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <select
          value={moduleFilter}
          onChange={(e) => setModuleFilter(e.target.value)}
          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
        >
          <option value="ALL">All ERP Modules</option>
          {ERP_APPROVAL_OPERATIONS.map((op) => (
            <option key={op.moduleKey} value={op.moduleKey}>
              {op.moduleLabel}
            </option>
          ))}
        </select>

        <div className="relative">
          <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search WF#, reference, job, template..."
            className="rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-800 w-64"
          />
        </div>
      </div>

      {/* List */}
      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
          <span>Loading Approval Workflows...</span>
        </div>
      ) : workflows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-500">
          No approval workflows match this queue view.
        </div>
      ) : (
        <div className="space-y-3">
          {workflows.map((wf) => {
            const isExpanded = expandedId === wf.id || tab === "my-pending";
            const opMeta = ERP_APPROVAL_OPERATIONS.find(
              (o) => o.moduleKey === wf.moduleKey && o.operationKey === wf.operationKey
            );
            const completedCount = wf.stages.filter((s) => s.status === "APPROVED").length;

            return (
              <div
                key={wf.id}
                className="rounded-xl border border-slate-200 bg-white shadow-2xs overflow-hidden"
              >
                <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-white">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-slate-900">
                        {wf.workflowNumber}
                      </span>
                      <span className="rounded bg-blue-50 border border-blue-200 px-2 py-0.5 text-[10px] font-bold text-blue-700">
                        {opMeta?.moduleLabel || wf.moduleKey}
                      </span>
                      <span className="text-xs font-semibold text-slate-800">
                        {wf.recordReference}
                      </span>
                      {wf.recordTitle && (
                        <span className="text-xs text-slate-500 truncate max-w-xs">
                          — {wf.recordTitle}
                        </span>
                      )}
                      {wf.status === "APPROVED" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                          <CheckCircle2 className="h-3 w-3" />
                          Approved
                        </span>
                      ) : wf.status === "REJECTED" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                          <XCircle className="h-3 w-3" />
                          Rejected
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-bold text-amber-700">
                          <Clock className="h-3 w-3" />
                          Stage {wf.currentStageOrder} / {wf.totalStages}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1">
                        <GitBranch className="h-3 w-3 text-slate-400" />
                        {wf.templateName}
                      </span>
                      <span>•</span>
                      <span className="inline-flex items-center gap-1">
                        <Layers className="h-3 w-3 text-slate-400" />
                        {completedCount}/{wf.totalStages} stages done
                      </span>
                      {wf.pendingStageName && wf.status === "IN_PROGRESS" && (
                        <>
                          <span>•</span>
                          <span className="font-semibold text-amber-800">
                            Pending: {wf.pendingStageName}
                          </span>
                        </>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {wf.recordLinkUrl && (
                      <Link
                        href={wf.recordLinkUrl}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <ExternalLink className="h-3 w-3 text-blue-600" />
                        <span>Open Record</span>
                      </Link>
                    )}
                    <Link
                      href={`/admin/approval-workflows/${wf.id}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      <span>Full View</span>
                    </Link>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedId((prev) => (prev === wf.id ? null : wf.id))
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <span>{isExpanded ? "Collapse" : "Stage Tracker"}</span>
                      {isExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="border-t border-slate-100 p-3 bg-slate-50/40">
                    <ApprovalWorkflowTracker
                      workflow={wf}
                      currentUserId={viewerId}
                      canApprovePerm={
                        can("approvalStages", "approveAssignedStage") ||
                        can("approvals", "approve")
                      }
                      canRejectPerm={
                        can("approvalStages", "rejectAssignedStage") ||
                        can("approvals", "reject")
                      }
                      onActionCompleted={() => {
                        showToast(
                          "Workflow Updated",
                          `${wf.workflowNumber} decision recorded.`,
                          "success"
                        );
                        void fetchWorkflows();
                      }}
                      showRecordLink={false}
                      compact
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
