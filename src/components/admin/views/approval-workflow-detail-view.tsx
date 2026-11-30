"use client";

import React, { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { ArrowLeft, Loader2, AlertTriangle, ExternalLink } from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { ApprovalWorkflowTracker } from "@/components/admin/approvals/approval-workflow-tracker";
import type { ApprovalWorkflow } from "@/types/admin";

export function ApprovalWorkflowDetailView({ workflowId }: { workflowId: string }) {
  const { currentUserId, activeUserId, showToast } = useAdminData();
  const effectiveUserId = currentUserId || activeUserId;

  const [workflow, setWorkflow] = useState<ApprovalWorkflow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchWorkflow = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/approval-workflows/${workflowId}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Failed to load workflow.");
      }
      setWorkflow(json.data);
    } catch (err: any) {
      setError(err?.message || "Could not load approval workflow.");
    } finally {
      setLoading(false);
    }
  }, [workflowId]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchWorkflow();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchWorkflow]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/admin/approvals"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Approval Center</span>
        </Link>

        {workflow?.recordLinkUrl && (
          <Link
            href={workflow.recordLinkUrl}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1d4ed8]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>Open {workflow.recordReference}</span>
          </Link>
        )}
      </div>

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
          <span>Loading Approval Workflow...</span>
        </div>
      ) : error || !workflow ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-xs text-rose-700 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error || "Approval workflow not found."}</span>
        </div>
      ) : (
        <ApprovalWorkflowTracker
          workflow={workflow}
          currentUserId={effectiveUserId}
          onActionCompleted={(updated) => {
            setWorkflow(updated);
            showToast("Workflow Updated", `Workflow ${updated.workflowNumber} updated.`, "success");
          }}
        />
      )}
    </div>
  );
}
