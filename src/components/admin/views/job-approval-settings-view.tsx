"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  GitBranch,
  Plus,
  Edit2,
  Trash2,
  CheckCircle2,
  Star,
  Ban,
  Loader2,
  Users,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { Modal } from "@/components/admin/ui/modal";
import type { JobApprovalWorkflow } from "@/types/admin";

interface StageDraft {
  stageNumber: number;
  stageName: string;
  assignedApproverId: string;
  substituteApproverId: string;
}

function buildStagesDraft(count: 2 | 3 | 4, existing?: JobApprovalWorkflow): StageDraft[] {
  const defaults = [
    "Initial Job Review",
    "Department / Technical Review",
    "Finance Verification",
    "Final Management Approval",
  ];
  return Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    const matched = existing?.stages.find((s) => s.stageNumber === num);
    return {
      stageNumber: num,
      stageName: matched?.stageName || (count === 2 && num === 2 ? "Management Approval" : defaults[idx]),
      assignedApproverId: matched?.assignedApproverId || "",
      substituteApproverId: matched?.substituteApproverId || "",
    };
  });
}

export function JobApprovalSettingsView() {
  const { can, showToast } = useAdminData();
  const canConfig = can("jobApprovals", "configureStages");

  const [workflows, setWorkflows] = useState<JobApprovalWorkflow[]>([]);
  const [activeUsers, setActiveUsers] = useState<
    Array<{ id: string; name: string; email: string; role?: string }>
  >([]);
  const [isLoading, setIsLoading] = useState(true);

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingWf, setEditingWf] = useState<JobApprovalWorkflow | null>(null);
  const [formName, setFormName] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formStageCount, setFormStageCount] = useState<2 | 3 | 4>(2);
  const [formIsDefault, setFormIsDefault] = useState(false);
  const [formIsActive, setFormIsActive] = useState(true);
  const [formStages, setFormStages] = useState<StageDraft[]>(() => buildStagesDraft(2));
  const [formError, setFormError] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const fetchWorkflows = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/job-approval-workflows?includeUsers=true");
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json?.error || "Failed to load workflows.");
      setWorkflows(json.data || []);
      if (Array.isArray(json.availableApprovers)) {
        setActiveUsers(json.availableApprovers);
      }
    } catch (err: any) {
      showToast("Error", err?.message || "Failed to load workflows.", "error");
    } finally {
      setIsLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchWorkflows();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchWorkflows]);

  const openCreateModal = () => {
    setEditingWf(null);
    setFormName("");
    setFormDesc("");
    setFormStageCount(2);
    setFormIsDefault(false);
    setFormIsActive(true);
    setFormStages(buildStagesDraft(2));
    setFormError("");
    setIsModalOpen(true);
  };

  const openEditModal = (wf: JobApprovalWorkflow) => {
    const cnt = ([2, 3, 4].includes(wf.stageCount) ? wf.stageCount : 2) as 2 | 3 | 4;
    setEditingWf(wf);
    setFormName(wf.name);
    setFormDesc(wf.description || "");
    setFormStageCount(cnt);
    setFormIsDefault(wf.isDefault);
    setFormIsActive(wf.isActive);
    setFormStages(buildStagesDraft(cnt, wf));
    setFormError("");
    setIsModalOpen(true);
  };

  const handleStageCountChange = (count: 2 | 3 | 4) => {
    setFormStageCount(count);
    setFormStages((prev) => {
      const defaults = [
        "Initial Job Review",
        "Department / Technical Review",
        "Finance Verification",
        "Final Management Approval",
      ];
      return Array.from({ length: count }, (_, idx) => {
        const num = idx + 1;
        const old = prev.find((s) => s.stageNumber === num);
        return (
          old || {
            stageNumber: num,
            stageName: defaults[idx],
            assignedApproverId: "",
            substituteApproverId: "",
          }
        );
      });
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setFormError("");

    if (formName.trim().length < 2) {
      setFormError("Workflow name is required.");
      return;
    }
    for (const s of formStages) {
      if (s.stageName.trim().length < 2) {
        setFormError(`Stage ${s.stageNumber} requires a stage name.`);
        return;
      }
      if (
        s.assignedApproverId &&
        s.substituteApproverId &&
        s.assignedApproverId === s.substituteApproverId
      ) {
        setFormError(`Stage ${s.stageNumber}: substitute approver must differ from primary approver.`);
        return;
      }
    }

    setIsSaving(true);
    try {
      const url = editingWf
        ? `/api/job-approval-workflows/${editingWf.id}`
        : "/api/job-approval-workflows";
      const method = editingWf ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formName.trim(),
          description: formDesc.trim() || null,
          stageCount: formStageCount,
          isDefault: formIsDefault,
          isActive: formIsActive,
          stages: formStages.map((s) => ({
            stageNumber: s.stageNumber,
            stageName: s.stageName.trim(),
            assignedApproverId: s.assignedApproverId || null,
            substituteApproverId: s.substituteApproverId || null,
            isRequired: true,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json?.error || "Save failed.");
      showToast("Workflow Saved", json.message, "success");
      setIsModalOpen(false);
      await fetchWorkflows();
    } catch (err: any) {
      setFormError(err?.message || "Failed to save workflow.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteOrDeactivate = async (wf: JobApprovalWorkflow) => {
    try {
      const res = await fetch(`/api/job-approval-workflows/${wf.id}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json?.error || "Operation failed.");
      showToast("Updated", json.message, "success");
      await fetchWorkflows();
    } catch (err: any) {
      showToast("Cannot Delete", err?.message || "Failed to delete workflow.", "error");
    }
  };

  if (!canConfig) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-8 text-center">
        <Ban className="h-8 w-8 text-rose-500 mx-auto mb-2" />
        <p className="text-sm font-bold text-slate-900">Access Restricted</p>
        <p className="text-xs text-slate-500 mt-1">
          Only administrators with Workflow Configuration permissions can manage Job approval stages.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <GitBranch className="h-5 w-5 text-[#2563EB]" />
            <span>Configurable Multi-Stage Job Approval Workflows</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure reusable 2, 3, or 4 stage Job approval templates and assign specific primary and substitute approvers. Editing templates only affects future Jobs — existing Job approval histories stay intact.
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="h-9 px-4 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          <Plus className="h-4 w-4" />
          <span>New Approval Workflow</span>
        </button>
      </div>

      {isLoading ? (
        <div className="p-10 text-center text-xs text-slate-500">
          <Loader2 className="h-5 w-5 animate-spin text-blue-600 mx-auto mb-2" />
          Loading Job Approval Workflows...
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {workflows.map((wf) => (
            <div
              key={wf.id}
              className={`bg-white rounded-xl border p-5 space-y-4 shadow-2xs ${
                wf.isDefault ? "border-blue-300 ring-1 ring-blue-100" : "border-slate-200"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-bold text-slate-900">{wf.name}</h3>
                    <span className="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800 text-[10px] font-bold">
                      {wf.stageCount} Stages
                    </span>
                    {wf.isDefault && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-bold">
                        <Star className="h-2.5 w-2.5" /> Default
                      </span>
                    )}
                    {!wf.isActive && (
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold">
                        Inactive
                      </span>
                    )}
                  </div>
                  {wf.description && (
                    <p className="text-xs text-slate-500 mt-1">{wf.description}</p>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditModal(wf)}
                    className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
                    title="Edit stages & approvers"
                  >
                    <Edit2 className="h-3.5 w-3.5" />
                  </button>
                  {!wf.isDefault && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteOrDeactivate(wf)}
                      className="p-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 cursor-pointer"
                      title="Delete or deactivate workflow"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                {wf.stages.map((st) => (
                  <div
                    key={st.stageNumber}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="h-5 w-5 rounded-full bg-blue-600 text-white text-[10px] font-bold flex items-center justify-center">
                        {st.stageNumber}
                      </span>
                      <span className="font-semibold text-slate-900">{st.stageName}</span>
                    </div>
                    <div className="text-[11px] text-slate-600 flex items-center gap-1.5">
                      <Users className="h-3 w-3 text-slate-400" />
                      <span>
                        {st.assignedApproverName
                          ? st.assignedApproverName
                          : "Any Authorized Approver"}
                        {st.substituteApproverName ? ` (Sub: ${st.substituteApproverName})` : ""}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Workflow Builder Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => !isSaving && setIsModalOpen(false)}
        title={editingWf ? `Edit Workflow — ${editingWf.name}` : "Create Multi-Stage Approval Workflow"}
        maxWidth="3xl"
      >
        <form onSubmit={handleSave} className="space-y-4">
          {formError && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Workflow Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g. Standard 3-Stage Project Approval"
                className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Approval Stages (2–4) <span className="text-rose-500">*</span>
              </label>
              <select
                value={formStageCount}
                onChange={(e) => handleStageCountChange(Number(e.target.value) as 2 | 3 | 4)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold"
              >
                <option value={2}>2 Stages</option>
                <option value={3}>3 Stages</option>
                <option value={4}>4 Stages</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Description
            </label>
            <input
              type="text"
              value={formDesc}
              onChange={(e) => setFormDesc(e.target.value)}
              placeholder="When should this approval sequence be selected?"
              className="h-9 w-full rounded-lg border border-slate-200 px-3 text-xs"
            />
          </div>

          <div className="space-y-2.5">
            <label className="block text-xs font-bold text-slate-800">
              Sequential Stage Definitions &amp; Approver Assignments
            </label>
            {formStages.map((s) => (
              <div
                key={s.stageNumber}
                className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50"
              >
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                    Stage {s.stageNumber} Name *
                  </label>
                  <input
                    type="text"
                    value={s.stageName}
                    onChange={(e) =>
                      setFormStages((prev) =>
                        prev.map((row) =>
                          row.stageNumber === s.stageNumber
                            ? { ...row, stageName: e.target.value }
                            : row
                        )
                      )
                    }
                    className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                    Primary Assigned Approver
                  </label>
                  <select
                    value={s.assignedApproverId}
                    onChange={(e) =>
                      setFormStages((prev) =>
                        prev.map((row) =>
                          row.stageNumber === s.stageNumber
                            ? { ...row, assignedApproverId: e.target.value }
                            : row
                        )
                      )
                    }
                    className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                  >
                    <option value="">-- Any Permitted Approver --</option>
                    {activeUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.role || "User"})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                    Substitute Approver (Optional)
                  </label>
                  <select
                    value={s.substituteApproverId}
                    onChange={(e) =>
                      setFormStages((prev) =>
                        prev.map((row) =>
                          row.stageNumber === s.stageNumber
                            ? { ...row, substituteApproverId: e.target.value }
                            : row
                        )
                      )
                    }
                    className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                  >
                    <option value="">-- None --</option>
                    {activeUsers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.role || "User"})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-6 pt-1 text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={formIsDefault}
                onChange={(e) => setFormIsDefault(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              <span className="font-semibold text-slate-800">Set as Default Workflow for New Jobs</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={formIsActive}
                onChange={(e) => setFormIsActive(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              <span className="font-semibold text-slate-800">Active</span>
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="h-8 px-3 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="h-8 px-4 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              <span>Save Workflow</span>
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
