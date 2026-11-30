"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import {
  GitBranch,
  Plus,
  Edit3,
  Trash2,
  ArrowUp,
  ArrowDown,
  Users,
  CheckCircle2,
  XCircle,
  Search,
  ShieldCheck,
  Loader2,
  Power,
  Layers,
  AlertTriangle,
  Copy,
  Check,
  ExternalLink,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { Modal } from "@/components/admin/ui/modal";
import type { ApprovalTemplate, StageApprovalRule } from "@/types/admin";

interface ApprovalOperationOption {
  moduleKey: string;
  moduleLabel: string;
  operationKey: string;
  operationLabel: string;
  description: string;
  supportsResubmission: boolean;
}

interface ActiveErpUserOption {
  id: string;
  name: string;
  email: string;
  jobTitle?: string | null;
  roleName?: string | null;
}

interface DraftStage {
  localKey: string;
  id?: string;
  stageOrder: number;
  stageName: string;
  description: string;
  approvalRule: StageApprovalRule;
  isActive: boolean;
  approverUserIds: string[];
}

export function ApprovalStagesView() {
  const { can, showToast } = useAdminData();

  const canView = can("approvalStages", "view");
  const canCreate = can("approvalStages", "createTemplate");
  const canEdit = can("approvalStages", "editTemplate") || can("approvalStages", "manageStages");

  const [templates, setTemplates] = useState<
    (ApprovalTemplate & { activeWorkflowCount?: number })[]
  >([]);
  const [operations, setOperations] = useState<ApprovalOperationOption[]>([]);
  const [users, setUsers] = useState<ActiveErpUserOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [filterModule, setFilterModule] = useState<string>("ALL");
  const [searchTerm, setSearchTerm] = useState("");

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [formName, setFormName] = useState("");
  const [formModuleKey, setFormModuleKey] = useState("jobs");
  const [formOperationKey, setFormOperationKey] = useState("JOB_APPROVAL");
  const [formDescription, setFormDescription] = useState("");
  const [formIsActive, setFormIsActive] = useState(true);
  const [formIsDefault, setFormIsDefault] = useState(true);
  const [formRequireApproval, setFormRequireApproval] = useState(true);
  const [formStages, setFormStages] = useState<DraftStage[]>([]);
  const [userSearchByStage, setUserSearchByStage] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/approval-stages/templates");
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Failed to load approval templates.");
      }
      setTemplates(json.data.templates || []);
      setOperations(json.data.operations || []);
      setUsers(json.data.users || []);
    } catch (err: any) {
      showToast("Load Failed", err?.message || "Could not load templates.", "error");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    const t = setTimeout(() => {
      void fetchData();
    }, 0);
    return () => clearTimeout(t);
  }, [fetchData]);

  const userMap = useMemo(() => {
    const m = new Map<string, ActiveErpUserOption>();
    for (const u of users) m.set(u.id, u);
    return m;
  }, [users]);

  const makeBlankStage = (order: number): DraftStage => ({
    localKey: `stage-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    stageOrder: order,
    stageName: `Stage ${order} Review`,
    description: "",
    approvalRule: "ANY_ONE",
    isActive: true,
    approverUserIds: users[0] ? [users[0].id] : [],
  });

  const openCreateModal = (presetOp?: { moduleKey: string; operationKey: string }) => {
    const modKey = presetOp?.moduleKey || operations[0]?.moduleKey || "jobs";
    const opKey =
      presetOp?.operationKey ||
      operations.find((o) => o.moduleKey === modKey)?.operationKey ||
      "JOB_APPROVAL";
    const opMeta = operations.find(
      (o) => o.moduleKey === modKey && o.operationKey === opKey
    );

    setEditingTemplateId(null);
    setFormName(opMeta ? `${opMeta.operationLabel}` : "New Approval Template");
    setFormModuleKey(modKey);
    setFormOperationKey(opKey);
    setFormDescription(opMeta?.description || "");
    setFormIsActive(true);
    setFormIsDefault(true);
    setFormRequireApproval(true);
    setFormStages([makeBlankStage(1), makeBlankStage(2)]);
    setUserSearchByStage({});
    setFormError(null);
    setIsModalOpen(true);
  };

  const openEditModal = (tpl: ApprovalTemplate, asDuplicate = false) => {
    setEditingTemplateId(asDuplicate ? null : tpl.id);
    setFormName(asDuplicate ? `${tpl.name} (Copy)` : tpl.name);
    setFormModuleKey(tpl.moduleKey);
    setFormOperationKey(tpl.operationKey);
    setFormDescription(tpl.description || "");
    setFormIsActive(tpl.isActive);
    setFormIsDefault(asDuplicate ? false : tpl.isDefault);
    setFormRequireApproval(tpl.requireApproval);
    setFormStages(
      tpl.stages
        .slice()
        .sort((a, b) => a.stageOrder - b.stageOrder)
        .map((st, idx) => ({
          localKey: st.id || `stage-edit-${idx}-${Date.now()}`,
          id: asDuplicate ? undefined : st.id,
          stageOrder: idx + 1,
          stageName: st.stageName,
          description: st.description || "",
          approvalRule: st.approvalRule || "ANY_ONE",
          isActive: st.isActive,
          approverUserIds: (st.approvers || []).map((a) => a.userId),
        }))
    );
    setUserSearchByStage({});
    setFormError(null);
    setIsModalOpen(true);
  };

  const addStageToForm = () => {
    setFormStages((prev) => [...prev, makeBlankStage(prev.length + 1)]);
  };

  const removeStageFromForm = (localKey: string) => {
    setFormStages((prev) =>
      prev
        .filter((s) => s.localKey !== localKey)
        .map((s, idx) => ({ ...s, stageOrder: idx + 1 }))
    );
  };

  const moveStage = (index: number, direction: -1 | 1) => {
    setFormStages((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next.map((s, idx) => ({ ...s, stageOrder: idx + 1 }));
    });
  };

  const toggleApproverOnStage = (localKey: string, userId: string) => {
    setFormStages((prev) =>
      prev.map((s) => {
        if (s.localKey !== localKey) return s;
        const exists = s.approverUserIds.includes(userId);
        return {
          ...s,
          approverUserIds: exists
            ? s.approverUserIds.filter((id) => id !== userId)
            : [...s.approverUserIds, userId],
        };
      })
    );
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!formName.trim()) {
      setFormError("Template name is required.");
      return;
    }
    if (formStages.length === 0) {
      setFormError("At least one approval stage must be configured.");
      return;
    }
    for (const st of formStages) {
      if (!st.stageName.trim()) {
        setFormError(`Stage ${st.stageOrder} requires a name.`);
        return;
      }
      if (st.isActive && st.approverUserIds.length === 0) {
        setFormError(`Active stage "${st.stageName}" needs at least one assigned approver.`);
        return;
      }
    }

    setSaving(true);
    try {
      const url = editingTemplateId
        ? `/api/approval-stages/templates/${editingTemplateId}`
        : "/api/approval-stages/templates";
      const method = editingTemplateId ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formName.trim(),
          moduleKey: formModuleKey,
          operationKey: formOperationKey,
          description: formDescription.trim() || null,
          isActive: formIsActive,
          isDefault: formIsDefault,
          requireApproval: formRequireApproval,
          stages: formStages.map((s, idx) => ({
            id: s.id,
            stageOrder: idx + 1,
            stageName: s.stageName.trim(),
            description: s.description.trim() || null,
            approvalRule: s.approvalRule,
            isActive: s.isActive,
            approverUserIds: s.approverUserIds,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Failed to save approval template.");
      }

      showToast(
        editingTemplateId ? "Template Updated" : "Template Created",
        json.message || `"${formName}" saved cleanly.`,
        "success"
      );
      setIsModalOpen(false);
      await fetchData();
    } catch (err: any) {
      setFormError(err?.message || "Failed to save template.");
    } finally {
      setSaving(false);
    }
  };

  const quickToggleTemplatePolicy = async (
    tpl: ApprovalTemplate,
    patch: Partial<{ isActive: boolean; requireApproval: boolean; isDefault: boolean }>
  ) => {
    try {
      const res = await fetch(`/api/approval-stages/templates/${tpl.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Update failed.");
      }
      showToast("Policy Updated", `"${tpl.name}" updated.`, "success");
      await fetchData();
    } catch (err: any) {
      showToast("Update Failed", err?.message || "Failed to update template.", "error");
    }
  };

  const handleDeleteOrDeactivate = async (tpl: ApprovalTemplate) => {
    try {
      const res = await fetch(`/api/approval-stages/templates/${tpl.id}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Action failed.");
      }
      showToast(
        json.deactivated ? "Template Deactivated" : "Template Deleted",
        json.message || "Done.",
        "success"
      );
      await fetchData();
    } catch (err: any) {
      showToast("Action Failed", err?.message || "Failed.", "error");
    }
  };

  const filteredTemplates = useMemo(() => {
    return templates.filter((t) => {
      if (filterModule !== "ALL" && t.moduleKey !== filterModule) return false;
      if (searchTerm.trim()) {
        const q = searchTerm.trim().toLowerCase();
        const op = operations.find(
          (o) => o.moduleKey === t.moduleKey && o.operationKey === t.operationKey
        );
        return (
          t.name.toLowerCase().includes(q) ||
          (t.description || "").toLowerCase().includes(q) ||
          (op?.moduleLabel || t.moduleKey).toLowerCase().includes(q) ||
          (op?.operationLabel || t.operationKey).toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [templates, filterModule, searchTerm, operations]);

  if (!canView) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-xs text-amber-800">
        You do not have permission to view Approval Stages configuration.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <GitBranch className="h-5 w-5 text-blue-600" />
            Approval Stages &amp; Workflow Templates
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Configure unlimited, module-specific multi-stage approval workflows with strict
            sequential progression and multi-approver rules (Any One / All Required).
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Link
            href="/admin/approvals"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 shadow-2xs"
          >
            <ExternalLink className="h-3.5 w-3.5 text-blue-600" />
            <span>Open Approval Center</span>
          </Link>
          {canCreate && (
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1d4ed8] shadow-2xs transition-colors"
            >
              <Plus className="h-4 w-4" />
              <span>Create Approval Template</span>
            </button>
          )}
        </div>
      </div>

      {/* Cross-Module Policy Matrix */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-2xs overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              ERP Section Approval Policy Matrix
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Choose which ERP operations require multi-stage approval and inspect active default
              templates.
            </p>
          </div>
          <span className="text-[11px] font-medium text-slate-500">
            {operations.length} ERP Operations
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/50 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">ERP Section / Module</th>
                <th className="py-2.5 px-4">Approval Operation</th>
                <th className="py-2.5 px-4">Default Template</th>
                <th className="py-2.5 px-4">Configured Stages</th>
                <th className="py-2.5 px-4">Require Approval</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {operations.map((op) => {
                const opTemplates = templates.filter(
                  (t) => t.moduleKey === op.moduleKey && t.operationKey === op.operationKey
                );
                const defTpl =
                  opTemplates.find((t) => t.isDefault && t.isActive) ||
                  opTemplates.find((t) => t.isDefault) ||
                  opTemplates[0] ||
                  null;
                const activeStagesCount = defTpl
                  ? defTpl.stages.filter((s) => s.isActive).length
                  : 0;
                const requiresApproval = Boolean(
                  defTpl && defTpl.isActive && defTpl.requireApproval
                );

                return (
                  <tr key={`${op.moduleKey}-${op.operationKey}`} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-4 font-semibold text-slate-900">
                      {op.moduleLabel}
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-800">{op.operationLabel}</div>
                      <div className="text-[11px] text-slate-400">{op.operationKey}</div>
                    </td>
                    <td className="py-2.5 px-4">
                      {defTpl ? (
                        <span className="font-medium text-slate-700">{defTpl.name}</span>
                      ) : (
                        <span className="text-slate-400 italic">No template configured</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4">
                      {defTpl ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 border border-blue-200">
                          <Layers className="h-3 w-3" />
                          {activeStagesCount} Active Stage{activeStagesCount === 1 ? "" : "s"}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2.5 px-4">
                      {defTpl ? (
                        <button
                          type="button"
                          disabled={!canEdit}
                          onClick={() =>
                            quickToggleTemplatePolicy(defTpl, {
                              requireApproval: !requiresApproval,
                              isActive: !requiresApproval ? true : defTpl.isActive,
                            })
                          }
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                            requiresApproval
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                              : "border-slate-200 bg-slate-100 text-slate-600 hover:bg-slate-200"
                          }`}
                        >
                          <Power className="h-3 w-3" />
                          {requiresApproval ? "Enabled (Multi-Stage)" : "Optional / Off"}
                        </button>
                      ) : (
                        <span className="text-slate-400">Off</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {defTpl && canEdit && (
                          <button
                            type="button"
                            onClick={() => openEditModal(defTpl, false)}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Configure Stages
                          </button>
                        )}
                        {canCreate && (
                          <button
                            type="button"
                            onClick={() =>
                              openCreateModal({
                                moduleKey: op.moduleKey,
                                operationKey: op.operationKey,
                              })
                            }
                            className="rounded-lg bg-blue-50 border border-blue-200 px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
                          >
                            + New Template
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filterModule}
            onChange={(e) => setFilterModule(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
          >
            <option value="ALL">All ERP Modules</option>
            {operations.map((op) => (
              <option key={op.moduleKey} value={op.moduleKey}>
                {op.moduleLabel}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search templates..."
              className="rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-800 w-56"
            />
          </div>
        </div>

        <p className="text-[11px] text-slate-500">
          Note: Editing a template applies only to new workflows. Existing active/historical workflows
          always keep their immutable stage snapshots.
        </p>
      </div>

      {/* Template Cards */}
      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
          <span>Loading Approval Templates...</span>
        </div>
      ) : filteredTemplates.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-500">
          No approval templates match the selected filters.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredTemplates.map((tpl) => {
            const opMeta = operations.find(
              (o) => o.moduleKey === tpl.moduleKey && o.operationKey === tpl.operationKey
            );
            const activeCount = tpl.stages.filter((s) => s.isActive).length;

            return (
              <div
                key={tpl.id}
                className="rounded-xl border border-slate-200 bg-white shadow-2xs p-4 flex flex-col justify-between gap-3"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="text-sm font-bold text-slate-900">{tpl.name}</h3>
                        {tpl.isDefault && (
                          <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700 border border-blue-200">
                            DEFAULT
                          </span>
                        )}
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                            tpl.isActive && tpl.requireApproval
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : tpl.isActive
                              ? "bg-amber-50 text-amber-700 border-amber-200"
                              : "bg-slate-100 text-slate-600 border-slate-200"
                          }`}
                        >
                          {tpl.isActive
                            ? tpl.requireApproval
                              ? "Active & Enforced"
                              : "Active (Optional)"
                            : "Inactive"}
                        </span>
                      </div>
                      <p className="text-[11px] font-medium text-slate-500 mt-0.5">
                        {opMeta?.moduleLabel || tpl.moduleKey} •{" "}
                        {opMeta?.operationLabel || tpl.operationKey}
                      </p>
                    </div>

                    <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700 shrink-0">
                      <Layers className="h-3.5 w-3.5 text-blue-600" />
                      {tpl.stages.length} Stage{tpl.stages.length === 1 ? "" : "s"} (
                      {activeCount} active)
                    </span>
                  </div>

                  {tpl.description && (
                    <p className="text-xs text-slate-600 mt-2">{tpl.description}</p>
                  )}

                  {/* Stage Chain Preview */}
                  <div className="mt-3 space-y-1.5">
                    {tpl.stages
                      .slice()
                      .sort((a, b) => a.stageOrder - b.stageOrder)
                      .map((st) => (
                        <div
                          key={st.id || st.stageOrder}
                          className={`rounded-lg border px-2.5 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                            st.isActive
                              ? "border-slate-200 bg-slate-50/70"
                              : "border-slate-100 bg-slate-50/30 opacity-60"
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-blue-600 text-white text-[10px] font-bold shrink-0">
                              {st.stageOrder}
                            </span>
                            <span className="font-semibold text-slate-800 truncate">
                              {st.stageName}
                            </span>
                            <span className="rounded bg-white border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                              {st.approvalRule === "ALL_REQUIRED" ? "All Required" : "Any One"}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            {st.approvers.map((ap) => (
                              <span
                                key={ap.userId}
                                className="rounded-full bg-white border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-700"
                              >
                                {ap.userName}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                  </div>
                </div>

                {/* Footer metadata + buttons */}
                <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <div>
                    <span>Workflows: {tpl.workflowCount || 0}</span>
                    {tpl.activeWorkflowCount ? (
                      <span className="ml-2 text-amber-700 font-semibold">
                        ({tpl.activeWorkflowCount} active)
                      </span>
                    ) : null}
                    <span className="ml-2">
                      • Updated {tpl.updatedAt ? new Date(tpl.updatedAt).toLocaleDateString() : ""}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => openEditModal(tpl, false)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Edit3 className="h-3 w-3" />
                        <span>Edit Stages</span>
                      </button>
                    )}
                    {canCreate && (
                      <button
                        type="button"
                        onClick={() => openEditModal(tpl, true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                        title="Duplicate Template"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => handleDeleteOrDeactivate(tpl)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                        title={
                          (tpl.workflowCount || 0) > 0
                            ? "Deactivate template (history preserved)"
                            : "Delete template"
                        }
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Unlimited Stage Template Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => !saving && setIsModalOpen(false)}
        title={
          editingTemplateId
            ? "Edit Approval Workflow Template"
            : "Create Dynamic Approval Template"
        }
        description="Configure any number of approval stages, ordering, approval rules, and searchable ERP approvers."
        maxWidth="4xl"
      >
        <form onSubmit={handleSaveTemplate} className="space-y-5 max-h-[75vh] overflow-y-auto pr-1">
          {editingTemplateId && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] text-blue-800 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>
                Snapshot Integrity: Saving changes updates future requests only. Any currently
                running or historical workflows preserve their original stages and approvers.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Template Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g., High-Value PO 4-Stage Approval"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                ERP Section &amp; Operation <span className="text-rose-500">*</span>
              </label>
              <select
                value={`${formModuleKey}::${formOperationKey}`}
                disabled={Boolean(editingTemplateId)}
                onChange={(e) => {
                  const [m, o] = e.target.value.split("::");
                  setFormModuleKey(m);
                  setFormOperationKey(o);
                }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 disabled:bg-slate-100"
              >
                {operations.map((op) => (
                  <option
                    key={`${op.moduleKey}::${op.operationKey}`}
                    value={`${op.moduleKey}::${op.operationKey}`}
                  >
                    {op.moduleLabel} — {op.operationLabel}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Description
            </label>
            <textarea
              rows={2}
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
              placeholder="Explain when this approval chain should be used..."
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
            />
          </div>

          <div className="flex flex-wrap items-center gap-5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
            <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={formIsActive}
                onChange={(e) => setFormIsActive(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Template Active</span>
            </label>
            <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={formRequireApproval}
                onChange={(e) => setFormRequireApproval(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Require Multi-Stage Approval</span>
            </label>
            <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={formIsDefault}
                onChange={(e) => setFormIsDefault(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Set as Default for Operation</span>
            </label>
          </div>

          {/* Unlimited Dynamic Stage Builder */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                  Sequential Approval Stages ({formStages.length})
                </h3>
                <p className="text-[11px] text-slate-500">
                  Add, remove, or reorder as many stages as needed (no fixed limit).
                </p>
              </div>
              <button
                type="button"
                onClick={addStageToForm}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Stage {formStages.length + 1}</span>
              </button>
            </div>

            <div className="space-y-3">
              {formStages.map((stage, idx) => {
                const searchQ = (userSearchByStage[stage.localKey] || "").trim().toLowerCase();
                const matchingUsers = users.filter((u) => {
                  if (!searchQ) return true;
                  return (
                    u.name.toLowerCase().includes(searchQ) ||
                    u.email.toLowerCase().includes(searchQ) ||
                    (u.jobTitle || "").toLowerCase().includes(searchQ) ||
                    (u.roleName || "").toLowerCase().includes(searchQ)
                  );
                });

                return (
                  <div
                    key={stage.localKey}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-white text-xs font-bold">
                          {idx + 1}
                        </span>
                        <span className="text-xs font-bold text-slate-900">
                          Stage {idx + 1}
                        </span>
                        <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 ml-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={stage.isActive}
                            onChange={(e) =>
                              setFormStages((prev) =>
                                prev.map((s) =>
                                  s.localKey === stage.localKey
                                    ? { ...s, isActive: e.target.checked }
                                    : s
                                )
                              )
                            }
                          />
                          <span>Active</span>
                        </label>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveStage(idx, -1)}
                          className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                          title="Move Stage Up"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === formStages.length - 1}
                          onClick={() => moveStage(idx, 1)}
                          className="rounded border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                          title="Move Stage Down"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={formStages.length <= 1}
                          onClick={() => removeStageFromForm(stage.localKey)}
                          className="rounded border border-rose-200 bg-rose-50 p-1 text-rose-600 hover:bg-rose-100 disabled:opacity-40"
                          title="Remove Stage"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Stage Name <span className="text-rose-500">*</span>
                        </label>
                        <input
                          type="text"
                          value={stage.stageName}
                          onChange={(e) =>
                            setFormStages((prev) =>
                              prev.map((s) =>
                                s.localKey === stage.localKey
                                  ? { ...s, stageName: e.target.value }
                                  : s
                              )
                            )
                          }
                          placeholder="e.g., Finance Controller Review"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Multi-Approver Rule
                        </label>
                        <select
                          value={stage.approvalRule}
                          onChange={(e) =>
                            setFormStages((prev) =>
                              prev.map((s) =>
                                s.localKey === stage.localKey
                                  ? {
                                      ...s,
                                      approvalRule: e.target.value as StageApprovalRule,
                                    }
                                  : s
                              )
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        >
                          <option value="ANY_ONE">Any ONE assigned approver</option>
                          <option value="ALL_REQUIRED">ALL assigned approvers required</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Stage Notes / Criteria
                        </label>
                        <input
                          type="text"
                          value={stage.description}
                          onChange={(e) =>
                            setFormStages((prev) =>
                              prev.map((s) =>
                                s.localKey === stage.localKey
                                  ? { ...s, description: e.target.value }
                                  : s
                              )
                            )
                          }
                          placeholder="Optional stage instructions"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    </div>

                    {/* Selected Approver Chips + Searchable Picker */}
                    <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1">
                          <Users className="h-3.5 w-3.5 text-blue-600" />
                          Assigned Approvers ({stage.approverUserIds.length})
                        </span>
                        <div className="relative">
                          <Search className="h-3 w-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={userSearchByStage[stage.localKey] || ""}
                            onChange={(e) =>
                              setUserSearchByStage((prev) => ({
                                ...prev,
                                [stage.localKey]: e.target.value,
                              }))
                            }
                            placeholder="Search ERP user..."
                            className="rounded border border-slate-200 pl-6 pr-2 py-1 text-[11px] w-48"
                          />
                        </div>
                      </div>

                      {stage.approverUserIds.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {stage.approverUserIds.map((uid) => {
                            const u = userMap.get(uid);
                            return (
                              <span
                                key={uid}
                                className="inline-flex items-center gap-1 rounded-full bg-blue-50 border border-blue-200 px-2 py-0.5 text-[11px] font-semibold text-blue-800"
                              >
                                <span>{u ? `${u.name} (${u.roleName || "User"})` : uid}</span>
                                <button
                                  type="button"
                                  onClick={() => toggleApproverOnStage(stage.localKey, uid)}
                                  className="text-blue-600 hover:text-rose-600"
                                >
                                  <XCircle className="h-3.5 w-3.5" />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      )}

                      <div className="max-h-28 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1 pt-1 border-t border-slate-100">
                        {matchingUsers.map((u) => {
                          const selected = stage.approverUserIds.includes(u.id);
                          return (
                            <button
                              key={u.id}
                              type="button"
                              onClick={() => toggleApproverOnStage(stage.localKey, u.id)}
                              className={`text-left rounded px-2 py-1 text-[11px] flex items-center justify-between transition-colors ${
                                selected
                                  ? "bg-blue-50 text-blue-800 font-semibold"
                                  : "hover:bg-slate-50 text-slate-700"
                              }`}
                            >
                              <span className="truncate">
                                {u.name}{" "}
                                <span className="text-[10px] text-slate-400">
                                  ({u.roleName || u.email})
                                </span>
                              </span>
                              {selected ? (
                                <Check className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                              ) : (
                                <Plus className="h-3 w-3 text-slate-400 shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {formError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              disabled={saving}
              onClick={() => setIsModalOpen(false)}
              className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1d4ed8] disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="h-4 w-4" />
              )}
              <span>{editingTemplateId ? "Save Template Changes" : "Create Template"}</span>
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
