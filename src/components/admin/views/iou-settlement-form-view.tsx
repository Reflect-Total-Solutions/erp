"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileText,
  Layers,
  Loader2,
  Paperclip,
  Plus,
  Receipt,
  Send,
  ShieldAlert,
  Tag,
  Trash2,
  Upload,
} from "lucide-react";
import { useAdminData } from "@/context/admin-data-context";
import { StatusBadge } from "@/components/admin/ui/badge";
import { DashboardSkeleton } from "@/components/ui/loading/dashboard-skeleton";
import { Decimal, formatCurrency, roundFinancial, toDecimal } from "@/lib/financial";
import {
  IOU_EXPENSE_CLASSIFICATIONS,
  computeComponentAutoReimbursement,
} from "@/lib/iou-calculations";
import { Iou, IouSettlement, JobCostItemSettlementInfo } from "@/types/admin";

interface JobCostCategoryGroup {
  id: string;
  name: string;
  sortOrder: number;
  subtotal: number;
  items: JobCostItemSettlementInfo[];
}

interface DraftExpenseLine {
  clientLineKey: string;
  id?: string;
  expenseDate: string;
  isUnbudgeted: boolean;
  jobCostCategoryId: string | null;
  jobCostCategoryName: string | null;
  jobCostItemId: string | null;
  componentName: string;
  expenseClassification: string;
  description: string;
  vendorName: string;
  receiptNumber: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  amount: string;
  paymentSource: "COMPANY_ADVANCE" | "EMPLOYEE_PERSONAL" | "SPLIT";
  companyAdvanceAmount: string;
  personalMoneyAmount: string;
  notes: string;
  pendingFiles: File[];
}

function makeLine(isUnbudgeted = false, defaultDate = ""): DraftExpenseLine {
  return {
    clientLineKey: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    expenseDate: defaultDate || new Date().toISOString().split("T")[0],
    isUnbudgeted,
    jobCostCategoryId: null,
    jobCostCategoryName: null,
    jobCostItemId: null,
    componentName: "",
    expenseClassification: isUnbudgeted ? IOU_EXPENSE_CLASSIFICATIONS[0] : "",
    description: "",
    vendorName: "",
    receiptNumber: "",
    quantity: "",
    unit: "",
    unitPrice: "",
    amount: "",
    paymentSource: "COMPANY_ADVANCE",
    companyAdvanceAmount: "",
    personalMoneyAmount: "",
    notes: "",
    pendingFiles: [],
  };
}

export function IouSettlementFormView({
  initialIouId = "",
  settlementId,
}: {
  initialIouId?: string;
  settlementId?: string;
}) {
  const router = useRouter();
  const { can, showToast, currentRole } = useAdminData();

  const isEditMode = Boolean(settlementId);
  const canAccess = isEditMode
    ? can("iouSettlements", "edit")
    : can("iouSettlements", "create");
  const canSubmit = can("iouSettlements", "submit");
  const canUpload = can("iouSettlements", "uploadAttachment");

  const [isLoading, setIsLoading] = useState(true);
  const [eligibleIous, setEligibleIous] = useState<Iou[]>([]);
  const [selectedIouId, setSelectedIouId] = useState(initialIouId);
  const [selectedIou, setSelectedIou] = useState<Iou | null>(null);
  const [categories, setCategories] = useState<JobCostCategoryGroup[]>([]);
  const [existingSettlement, setExistingSettlement] = useState<IouSettlement | null>(null);

  const [settlementDate, setSettlementDate] = useState(
    () => new Date().toISOString().split("T")[0]
  );
  const [notes, setNotes] = useState("");
  const [reapprovalReason, setReapprovalReason] = useState("");
  const [lines, setLines] = useState<DraftExpenseLine[]>(() => [makeLine(false)]);
  const [settlementFiles, setSettlementFiles] = useState<File[]>([]);
  const [formError, setFormError] = useState("");
  const [dupConfirmPrompt, setDupConfirmPrompt] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Load initial data (eligible IOUs or existing settlement for edit)
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!canAccess) {
        if (!cancelled) setIsLoading(false);
        return;
      }
      setIsLoading(true);
      try {
        if (isEditMode && settlementId) {
          const res = await fetch(`/api/iou-settlements/${settlementId}`);
          const json = await res.json();
          if (!res.ok || !json.success) {
            throw new Error(json?.error || "Failed to load settlement.");
          }
          if (cancelled) return;
          const s: IouSettlement = json.data;
          setExistingSettlement(s);
          setSelectedIouId(s.iouId);
          setSettlementDate(s.settlementDate || new Date().toISOString().split("T")[0]);
          setNotes(s.notes || "");
          if (json.jobComponents?.categories) {
            setCategories(json.jobComponents.categories);
          }
          setLines(
            (s.items || []).map((it) => ({
              clientLineKey: it.id,
              id: it.id,
              expenseDate: it.expenseDate || s.settlementDate,
              isUnbudgeted: Boolean(it.isUnbudgeted),
              jobCostCategoryId: it.jobCostCategoryId || null,
              jobCostCategoryName: it.jobCostCategoryName || null,
              jobCostItemId: it.jobCostItemId || null,
              componentName: it.componentName,
              expenseClassification: it.expenseClassification || "",
              description: it.description,
              vendorName: it.vendorName || "",
              receiptNumber: it.receiptNumber || "",
              quantity: it.quantity != null ? String(it.quantity) : "",
              unit: it.unit || "",
              unitPrice: it.unitPrice != null ? String(it.unitPrice) : "",
              amount: String(it.amount),
              paymentSource: it.paymentSource || "COMPANY_ADVANCE",
              companyAdvanceAmount: String(it.companyAdvanceAmount ?? it.amount ?? 0),
              personalMoneyAmount: String(it.personalMoneyAmount ?? 0),
              notes: it.notes || "",
              pendingFiles: [],
            }))
          );
          // Also fetch IOU details
          const iouRes = await fetch(`/api/ious/${s.iouId}`);
          const iouJson = await iouRes.json();
          if (iouRes.ok && iouJson.success && !cancelled) {
            setSelectedIou(iouJson.data);
          }
        } else {
          const qs = initialIouId ? `?iouId=${encodeURIComponent(initialIouId)}` : "";
          const res = await fetch(`/api/ious/eligible${qs}`);
          const json = await res.json();
          if (!res.ok || !json.success) {
            throw new Error(json?.error || "Failed to load eligible IOUs.");
          }
          if (cancelled) return;
          const list: Iou[] = json.data || [];
          setEligibleIous(list);

          if (initialIouId) {
            const match = list.find((i) => i.id === initialIouId) || null;
            setSelectedIou(match);
            if (json.jobComponents?.categories) {
              setCategories(json.jobComponents.categories);
            }
          }
        }
      } catch (err: any) {
        if (!cancelled) {
          setFormError(err?.message || "Failed to initialize settlement form.");
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [canAccess, isEditMode, settlementId, initialIouId]);

  // When user picks an IOU in create mode, load its Job components
  const handleSelectIou = useCallback(async (iouId: string) => {
    setSelectedIouId(iouId);
    setFormError("");
    if (!iouId) {
      setSelectedIou(null);
      setCategories([]);
      return;
    }

    const found = eligibleIous.find((i) => i.id === iouId) || null;
    setSelectedIou(found);

    try {
      const res = await fetch(`/api/ious/eligible?iouId=${encodeURIComponent(iouId)}`);
      const json = await res.json();
      if (res.ok && json.success && json.jobComponents?.categories) {
        setCategories(json.jobComponents.categories);
      } else {
        setCategories([]);
      }
      // Reset budgeted component links on lines when switching IOU
      setLines((prev) =>
        prev.map((l) =>
          l.isUnbudgeted
            ? l
            : {
                ...l,
                jobCostCategoryId: null,
                jobCostCategoryName: null,
                jobCostItemId: null,
                componentName: "",
              }
        )
      );
    } catch {
      setCategories([]);
    }
  }, [eligibleIous]);

  const allJobCostItems = useMemo(() => {
    const map = new Map<string, JobCostItemSettlementInfo>();
    categories.forEach((c) => c.items.forEach((it) => map.set(it.id, it)));
    return map;
  }, [categories]);

  const requestedCompMap = useMemo(() => {
    const map = new Map<string, any>();
    for (const rc of selectedIou?.requestedComponents || []) {
      if (rc.jobCostItemId) map.set(rc.jobCostItemId, rc);
    }
    return map;
  }, [selectedIou]);

  const getComponentIssuedAmount = useCallback(
    (rc: any) => {
      if (!rc) return Number(selectedIou?.amountIssued || 0);
      if (Number(rc.issuedAmount ?? 0) > 0) return Number(rc.issuedAmount);
      const count = selectedIou?.requestedComponents?.length || 0;
      if (count === 1) return Number(selectedIou?.amountIssued || 0);
      return Number(rc.approvedAmount || 0);
    },
    [selectedIou]
  );

  const updateLine = (key: string, patch: Partial<DraftExpenseLine>) => {
    setLines((prev) =>
      prev.map((l) => {
        if (l.clientLineKey !== key) return l;
        const next = { ...l, ...patch };
        // Auto-compute amount if qty and unitPrice changed and both positive
        if (
          ("quantity" in patch || "unitPrice" in patch) &&
          !("amount" in patch)
        ) {
          const q = toDecimal(next.quantity);
          const p = toDecimal(next.unitPrice);
          if (q.gt(0) && p.gt(0)) {
            next.amount = roundFinancial(q.mul(p), 2).toFixed(2);
          }
        }

        const totalDec = roundFinancial(next.amount || 0, 2);
        const rc =
          next.jobCostItemId && !next.isUnbudgeted
            ? requestedCompMap.get(next.jobCostItemId)
            : null;
        const fundIssuedBaseline = rc
          ? getComponentIssuedAmount(rc)
          : Number(selectedIou?.amountIssued || 0);

        if (totalDec.gt(0)) {
          const auto = computeComponentAutoReimbursement({
            fundIssuedAmount: fundIssuedBaseline,
            approvedIouAmount: rc ? Number(rc.approvedAmount || 0) : fundIssuedBaseline,
            actualExpenseAmount: totalDec.toNumber(),
            hasComponentAllocation: true,
          });
          next.paymentSource = auto.paymentSource;
          next.companyAdvanceAmount = roundFinancial(auto.companyAdvanceAmount, 2).toFixed(2);
          next.personalMoneyAmount = roundFinancial(auto.personalMoneyAmount, 2).toFixed(2);
        } else {
          next.paymentSource = "COMPANY_ADVANCE";
          next.companyAdvanceAmount = "0.00";
          next.personalMoneyAmount = "0.00";
        }
        return next;
      })
    );
  };

  const handleSelectExistingItem = (lineKey: string, itemId: string) => {
    const item = allJobCostItems.get(itemId);
    if (!item) {
      updateLine(lineKey, {
        jobCostItemId: null,
        jobCostCategoryId: null,
        jobCostCategoryName: null,
        componentName: "",
      });
      return;
    }
    updateLine(lineKey, {
      isUnbudgeted: false,
      jobCostItemId: item.id,
      jobCostCategoryId: item.categoryId || null,
      jobCostCategoryName: item.categoryName,
      componentName: item.description,
    });
  };

  // Financial preview using Decimal.js
  const previewTotals = useMemo(() => {
    let thisSettlementDec = new Decimal(0);
    let advanceUtilizedDec = new Decimal(0);
    let personalContributionDec = new Decimal(0);

    for (const l of lines) {
      const lineAmt = roundFinancial(l.amount || 0, 2);
      thisSettlementDec = thisSettlementDec.plus(lineAmt);
      if (l.paymentSource === "EMPLOYEE_PERSONAL") {
        personalContributionDec = personalContributionDec.plus(lineAmt);
      } else if (l.paymentSource === "SPLIT") {
        advanceUtilizedDec = advanceUtilizedDec.plus(roundFinancial(l.companyAdvanceAmount || 0, 2));
        personalContributionDec = personalContributionDec.plus(roundFinancial(l.personalMoneyAmount || 0, 2));
      } else {
        advanceUtilizedDec = advanceUtilizedDec.plus(lineAmt);
      }
    }
    thisSettlementDec = roundFinancial(thisSettlementDec, 2);
    advanceUtilizedDec = roundFinancial(advanceUtilizedDec, 2);
    personalContributionDec = roundFinancial(personalContributionDec, 2);

    const issuedDec = roundFinancial(selectedIou?.amountIssued || 0, 2);
    const alreadyPaidDec = roundFinancial(existingSettlement?.reimbursementPaidAmount || 0, 2);
    const unusedAdvanceDec = Decimal.max(0, roundFinancial(issuedDec.minus(advanceUtilizedDec), 2));
    const reimbursementPayableDec = Decimal.max(
      0,
      roundFinancial(personalContributionDec.minus(alreadyPaidDec), 2)
    );

    return {
      thisSettlement: thisSettlementDec.toNumber(),
      companyAdvanceUtilized: advanceUtilizedDec.toNumber(),
      employeePersonalContribution: personalContributionDec.toNumber(),
      unusedCompanyAdvance: unusedAdvanceDec.toNumber(),
      reimbursementPayable: reimbursementPayableDec.toNumber(),
    };
  }, [lines, selectedIou, existingSettlement]);

  const handleSubmitForm = async (submitImmediately: boolean, confirmNotDuplicate = false) => {
    if (isSaving) return;
    setFormError("");
    setDupConfirmPrompt(null);

    if (!selectedIouId) {
      setFormError("Please select an eligible issued IOU.");
      return;
    }
    if (!settlementDate) {
      setFormError("Settlement date is required.");
      return;
    }
    if (lines.length === 0) {
      setFormError("Please add at least one expense line.");
      return;
    }

    const wasApproved =
      isEditMode &&
      ["APPROVED", "PARTIALLY_APPROVED"].includes(
        String(existingSettlement?.status || "").toUpperCase()
      );
    if (wasApproved && reapprovalReason.trim().length < 3) {
      setFormError("Editing an Approved settlement requires a re-approval reason (min 3 characters).");
      return;
    }

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l.expenseDate) {
        setFormError(`Line #${i + 1}: Expense date is required.`);
        return;
      }
      if (!l.isUnbudgeted && !l.jobCostItemId) {
        setFormError(
          `Line #${i + 1}: Please select an existing Job cost component, or switch the line to "New / Unbudgeted Component".`
        );
        return;
      }
      if (l.isUnbudgeted && l.componentName.trim().length < 2) {
        setFormError(`Line #${i + 1}: Enter a component name for the unbudgeted item.`);
        return;
      }
      if (l.description.trim().length < 2) {
        setFormError(`Line #${i + 1}: Expense description is required.`);
        return;
      }
      if (roundFinancial(l.amount, 2).lte(0)) {
        setFormError(`Line #${i + 1}: Actual amount spent must be greater than 0.00.`);
        return;
      }
      if (l.paymentSource === "SPLIT") {
        const adv = roundFinancial(l.companyAdvanceAmount || 0, 2);
        const pers = roundFinancial(l.personalMoneyAmount || 0, 2);
        const tot = roundFinancial(l.amount, 2);
        if (adv.lt(0) || pers.lt(0) || !roundFinancial(adv.plus(pers), 2).eq(tot)) {
          setFormError(
            `Line #${i + 1}: Company Advance (${adv.toFixed(2)}) + Personal Money (${pers.toFixed(
              2
            )}) must equal Actual Amount (${tot.toFixed(2)}).`
          );
          return;
        }
      }
    }

    setIsSaving(true);
    try {
      const payload = {
        iouId: selectedIouId,
        settlementDate,
        notes: notes.trim() || null,
        submitImmediately,
        confirmNotDuplicate,
        ...(wasApproved ? { reapprovalReason: reapprovalReason.trim() } : {}),
        items: lines.map((l) => ({
          ...(l.id ? { id: l.id } : {}),
          clientLineKey: l.clientLineKey,
          expenseDate: l.expenseDate,
          isUnbudgeted: l.isUnbudgeted,
          jobCostCategoryId: l.jobCostCategoryId,
          jobCostCategoryName: l.jobCostCategoryName,
          jobCostItemId: l.jobCostItemId,
          componentName: l.componentName.trim(),
          expenseClassification: l.expenseClassification || null,
          description: l.description.trim(),
          vendorName: l.vendorName.trim() || null,
          receiptNumber: l.receiptNumber.trim() || null,
          quantity: l.quantity ? Number(l.quantity) : null,
          unit: l.unit.trim() || null,
          unitPrice: l.unitPrice ? Number(l.unitPrice) : null,
          amount: Number(l.amount),
          paymentSource: l.paymentSource,
          companyAdvanceAmount:
            l.paymentSource === "EMPLOYEE_PERSONAL"
              ? 0
              : l.paymentSource === "SPLIT"
              ? Number(l.companyAdvanceAmount || 0)
              : Number(l.amount),
          personalMoneyAmount:
            l.paymentSource === "COMPANY_ADVANCE"
              ? 0
              : l.paymentSource === "SPLIT"
              ? Number(l.personalMoneyAmount || 0)
              : Number(l.amount),
          notes: l.notes.trim() || null,
        })),
      };

      let res: Response;
      if (isEditMode && settlementId) {
        res = await fetch(`/api/iou-settlements/${settlementId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } else {
        const hasFiles =
          settlementFiles.length > 0 || lines.some((l) => l.pendingFiles.length > 0);
        if (hasFiles) {
          const fd = new FormData();
          fd.append("payload", JSON.stringify(payload));
          for (const sf of settlementFiles) {
            fd.append("settlementFiles", sf);
          }
          for (const l of lines) {
            for (const lf of l.pendingFiles) {
              fd.append(`lineFile_${l.clientLineKey}`, lf);
            }
          }
          res = await fetch("/api/iou-settlements", { method: "POST", body: fd });
        } else {
          res = await fetch("/api/iou-settlements", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
        }
      }

      const json = await res.json();
      if (res.status === 409 && json?.requiresConfirmation) {
        setDupConfirmPrompt(json.error);
        return;
      }
      if (!res.ok || !json.success) {
        throw new Error(json?.error || "Failed to save settlement.");
      }

      const savedId = json.data?.id || settlementId;

      // If edit mode had newly selected pending files, upload them now
      if (isEditMode && savedId) {
        for (const sf of settlementFiles) {
          const fd = new FormData();
          fd.append("file", sf);
          await fetch(`/api/iou-settlements/${savedId}/attachments`, {
            method: "POST",
            body: fd,
          });
        }
      }

      showToast(
        isEditMode ? "Settlement Updated" : "Settlement Saved",
        json.message || "IOU settlement saved successfully.",
        "success"
      );
      router.push(`/admin/iou-settlements/${savedId}`);
    } catch (err: any) {
      setFormError(err?.message || "Failed to save settlement.");
    } finally {
      setIsSaving(false);
    }
  };

  if (!canAccess) {
    return (
      <div className="p-10 bg-white rounded-2xl border border-slate-200 text-center max-w-lg mx-auto mt-8">
        <ShieldAlert className="h-10 w-10 text-rose-500 mx-auto mb-3" />
        <h2 className="text-base font-bold text-slate-900">Access Restricted</h2>
        <p className="text-xs text-slate-500 mt-1">
          You lack permission to {isEditMode ? "edit" : "create"} IOU Settlements ({currentRole}).
        </p>
      </div>
    );
  }

  if (isLoading) return <DashboardSkeleton cardCount={3} />;

  const wasApproved =
    isEditMode &&
    ["APPROVED", "PARTIALLY_APPROVED"].includes(
      String(existingSettlement?.status || "").toUpperCase()
    );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-2 border-b border-slate-200">
        <div className="flex items-center gap-2.5">
          <Link
            href={isEditMode ? `/admin/iou-settlements/${settlementId}` : "/admin/iou-settlements"}
            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <Receipt className="h-5 w-5 text-[#2563EB]" />
              <span>
                {isEditMode
                  ? `Edit Settlement — ${existingSettlement?.settlementNumber}`
                  : "Create IOU Settlement"}
              </span>
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Select an issued IOU, map actual expenses to Job quotation components or new unbudgeted items, and attach bills/receipts.
            </p>
          </div>
        </div>
      </div>

      {wasApproved && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2">
          <div className="flex items-center gap-2 font-bold">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <span>Editing an Approved Settlement Triggers Re-Approval</span>
          </div>
          <p className="text-[11px]">
            Saving changes to an Approved settlement moves it back to <strong>Submitted</strong> and removes its expenses from Job P&amp;L until re-approved by an authorized user.
          </p>
          <div>
            <label className="block text-[11px] font-bold text-amber-900 mb-1">
              Reason for Modification / Re-Approval <span className="text-rose-600">*</span>
            </label>
            <input
              type="text"
              value={reapprovalReason}
              onChange={(e) => setReapprovalReason(e.target.value)}
              placeholder="Explain why this approved settlement is being modified..."
              className="h-9 w-full rounded-lg border border-amber-300 bg-white px-3 text-xs text-slate-900"
            />
          </div>
        </div>
      )}

      {formError && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
          {formError}
        </div>
      )}

      {dupConfirmPrompt && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-2">
          <p className="font-bold flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <span>Possible Duplicate Expense Detected</span>
          </p>
          <p>{dupConfirmPrompt}</p>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleSubmitForm(false, true)}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer"
            >
              Confirm Distinct &amp; Save Draft
            </button>
            {canSubmit && (
              <button
                type="button"
                onClick={() => void handleSubmitForm(true, true)}
                className="px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] text-white font-semibold cursor-pointer"
              >
                Confirm Distinct &amp; Submit
              </button>
            )}
            <button
              type="button"
              onClick={() => setDupConfirmPrompt(null)}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Step 1: Select Eligible IOU & Header Details */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4 shadow-2xs">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Eligible Issued IOU <span className="text-rose-500">*</span>
            </label>
            {isEditMode ? (
              <div className="h-9 px-3 rounded-lg border border-slate-200 bg-slate-50 flex items-center text-xs font-mono font-bold text-slate-800">
                {selectedIou?.iouNumber} — {selectedIou?.jobCode} ({selectedIou?.requestedByName})
              </div>
            ) : (
              <select
                value={selectedIouId}
                onChange={(e) => void handleSelectIou(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              >
                <option value="">-- Select an Issued IOU --</option>
                {eligibleIous.map((iou) => (
                  <option key={iou.id} value={iou.id}>
                    {iou.iouNumber} | {iou.jobCode} ({iou.jobName}) | {iou.requestedByName} | Issued:{" "}
                    {formatCurrency(iou.amountIssued)} | Rem: {formatCurrency(iou.remainingBalance)}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Settlement Date <span className="text-rose-500">*</span>
            </label>
            <input
              type="date"
              value={settlementDate}
              onChange={(e) => setSettlementDate(e.target.value)}
              className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Auto-populated IOU Summary Banner */}
        {selectedIou && (
          <div className="rounded-xl bg-blue-50/70 border border-blue-200 p-4 space-y-3 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <span className="text-[10px] font-semibold uppercase text-blue-700 block">IOU Request Ref</span>
                <span className="font-mono font-bold text-slate-900 block">{selectedIou.iouNumber}</span>
              </div>
              <div>
                <span className="text-[10px] font-semibold uppercase text-blue-700 block">Related Job Number</span>
                <span className="font-bold text-slate-900 block truncate" title={selectedIou.jobName}>
                  {selectedIou.jobCode} — {selectedIou.jobName}
                </span>
              </div>
              <div>
                <span className="text-[10px] font-semibold uppercase text-blue-700 block">Employee Name</span>
                <span className="font-bold text-slate-900 block">{selectedIou.requestedByName}</span>
              </div>
              <div>
                <span className="text-[10px] font-semibold uppercase text-blue-700 block">Employee ID</span>
                <span className="font-mono font-bold text-slate-800 block">
                  {selectedIou.requestedByEmployeeCode ||
                    `EMP-${selectedIou.requestedById.slice(-6).toUpperCase()}`}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-2 border-t border-blue-200/70">
              <div>
                <span className="text-[10px] font-semibold uppercase text-blue-700 block">Orig. Requested</span>
                <span className="font-mono font-bold text-slate-800 block">
                  {formatCurrency(selectedIou.amountRequested, { showCurrencyPrefix: true })}
                </span>
              </div>
              <div>
                <span className="text-[10px] font-semibold uppercase text-blue-700 block">Approved Amount</span>
                <span className="font-mono font-bold text-slate-900 block">
                  {formatCurrency(selectedIou.amountApproved, { showCurrencyPrefix: true })}
                </span>
              </div>
              <div>
                <span className="text-[10px] font-semibold uppercase text-blue-700 block">Actual Fund Issued</span>
                <span className="font-mono font-bold text-blue-800 block">
                  {formatCurrency(selectedIou.amountIssued, { showCurrencyPrefix: true })}
                </span>
              </div>
              <div>
                <span className="text-[10px] font-semibold uppercase text-blue-700 block">Prev. Settled</span>
                <span className="font-mono font-bold text-emerald-700 block">
                  {formatCurrency(selectedIou.totalSettledAmount, { showCurrencyPrefix: true })}
                </span>
              </div>
              <div>
                <span className="text-[10px] font-semibold uppercase text-blue-700 block">Settlement Status</span>
                <span className="font-mono font-bold text-slate-800 block">
                  {existingSettlement?.status || "DRAFT"}
                </span>
              </div>
            </div>
          </div>
        )}

        {selectedIou && (selectedIou.requestedComponents || []).length > 0 && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs space-y-1.5">
            <div className="font-bold text-slate-800">
              Approved Component Allocations (Overrun Detection Baseline)
            </div>
            <div className="flex flex-wrap gap-2">
              {selectedIou.requestedComponents!.map((rc) => {
                const lineSpent = lines
                  .filter((l) => !l.isUnbudgeted && l.jobCostItemId === rc.jobCostItemId)
                  .reduce((sum, l) => sum + (Number(l.amount) || 0), 0);
                const cap = Number(rc.approvedAmount || rc.requestedAmount || 0);
                const issued = getComponentIssuedAmount(rc);
                const reimb = Math.max(0, Math.round((lineSpent - issued) * 100) / 100);
                return (
                  <div
                    key={rc.id}
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] ${
                      reimb > 0
                        ? "bg-rose-50 border-rose-300 text-rose-950"
                        : "bg-white border-slate-200 text-slate-700"
                    }`}
                  >
                    <span className="font-semibold">{rc.itemDescription}:</span>{" "}
                    <span className="font-mono">
                      Orig {formatCurrency(rc.estimatedTotalCost)} | Req{" "}
                      {formatCurrency(rc.requestedAmount || 0)} | Appr {formatCurrency(cap)} |{" "}
                      <strong className="text-blue-700">Issued {formatCurrency(issued)}</strong>
                    </span>
                    {lineSpent > 0 && (
                      <span className="font-mono ml-1.5">
                        | Actual {formatCurrency(lineSpent)}
                      </span>
                    )}
                    {reimb > 0 && (
                      <span className="ml-1.5 font-mono font-bold text-rose-700">
                        (Company Must Pay Employee – {formatCurrency(reimb, { showCurrencyPrefix: true })})
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Settlement Notes
          </label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional summary notes for this settlement..."
            className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
          />
        </div>
      </div>

      {/* Expense Lines Builder */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-2 border-b border-slate-100">
          <div>
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Layers className="h-4 w-4 text-[#2563EB]" />
              <span>Actual Expense Lines ({lines.length})</span>
            </h2>
            <p className="text-[11px] text-slate-500">
              Link each line to an existing Job quotation component OR explicitly add a New / Unbudgeted component without altering original quotation budgets.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setLines((prev) => [...prev, makeLine(false, settlementDate)])}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 px-3 py-1.5 text-xs font-semibold text-blue-700 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Existing Job Component</span>
            </button>
            <button
              type="button"
              onClick={() => setLines((prev) => [...prev, makeLine(true, settlementDate)])}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-800 cursor-pointer"
            >
              <Tag className="h-3.5 w-3.5" />
              <span>Add New / Unbudgeted Component</span>
            </button>
          </div>
        </div>

        <div className="space-y-4">
          {lines.map((line, idx) => {
            const selectedJobItem = line.jobCostItemId
              ? allJobCostItems.get(line.jobCostItemId)
              : undefined;

            return (
              <div
                key={line.clientLineKey}
                className={`rounded-xl border p-4 space-y-3 ${
                  line.isUnbudgeted
                    ? "border-amber-200 bg-amber-50/30"
                    : "border-slate-200 bg-slate-50/40"
                }`}
              >
                {/* Line Header */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="h-6 w-6 rounded-full bg-slate-800 text-white text-[11px] font-bold flex items-center justify-center">
                      {idx + 1}
                    </span>
                    {line.isUnbudgeted ? (
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-bold uppercase">
                        New / Unbudgeted Component
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-blue-100 border border-blue-200 text-blue-800 text-[10px] font-bold uppercase">
                        Existing Job Quotation Component
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        updateLine(line.clientLineKey, {
                          isUnbudgeted: !line.isUnbudgeted,
                          jobCostItemId: null,
                          jobCostCategoryId: null,
                          jobCostCategoryName: null,
                          componentName: "",
                          expenseClassification: !line.isUnbudgeted
                            ? IOU_EXPENSE_CLASSIFICATIONS[0]
                            : "",
                        })
                      }
                      className="text-[11px] font-semibold text-blue-600 hover:underline cursor-pointer"
                    >
                      Switch to {line.isUnbudgeted ? "Existing Component" : "New / Unbudgeted"}
                    </button>
                  </div>

                  {lines.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setLines((prev) =>
                          prev.filter((x) => x.clientLineKey !== line.clientLineKey)
                        )
                      }
                      className="p-1.5 rounded-md text-rose-600 hover:bg-rose-50 cursor-pointer"
                      title="Remove line"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>

                {/* Component Selection */}
                {!line.isUnbudgeted ? (
                  <div className="space-y-2">
                    <label className="block text-[11px] font-semibold text-slate-700">
                      Select Job Cost Component / Item <span className="text-rose-500">*</span>
                    </label>
                    <select
                      value={line.jobCostItemId || ""}
                      onChange={(e) =>
                        handleSelectExistingItem(line.clientLineKey, e.target.value)
                      }
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900"
                    >
                      <option value="">-- Select Component from Job Quotation --</option>
                      {categories.map((cat) => (
                        <optgroup key={cat.id} label={cat.name}>
                          {cat.items.map((it) => (
                            <option key={it.id} value={it.id}>
                              {it.itemNumber ? `#${it.itemNumber} ` : ""}
                              {it.description} | Est: {formatCurrency(it.originalAmount)} | Inv:{" "}
                              {formatCurrency(it.invoicedAmount)} | IOU: {formatCurrency(it.iouSettledAmount)} | Rem:{" "}
                              {formatCurrency(it.remainingBudget)}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>

                    {selectedJobItem && (() => {
                      const rc = line.jobCostItemId ? requestedCompMap.get(line.jobCostItemId) : null;
                      const origCompAmt = rc
                        ? Number(rc.estimatedTotalCost || 0)
                        : Number(selectedJobItem.originalAmount || 0);
                      const reqIouAmt = rc
                        ? Number(rc.requestedAmount || 0)
                        : Number(selectedIou?.amountRequested || 0);
                      const apprIouAmt = rc
                        ? Number(rc.approvedAmount || 0)
                        : Number(selectedIou?.amountApproved || 0);
                      const actualFundIssuedAmt = getComponentIssuedAmount(rc);
                      const actualExpAmt = roundFinancial(line.amount || 0, 2).toNumber();
                      const calc = computeComponentAutoReimbursement({
                        fundIssuedAmount: actualFundIssuedAmt,
                        approvedIouAmount: apprIouAmt,
                        actualExpenseAmount: actualExpAmt,
                        hasComponentAllocation: true,
                      });

                      return (
                        <div className="space-y-2">
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 rounded-lg bg-white border border-slate-200 text-[11px]">
                            <div>
                              <span className="text-slate-400 block">Job Component Estimate</span>
                              <span className="font-mono font-bold text-slate-800">
                                {formatCurrency(origCompAmt, { showCurrencyPrefix: true })}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Supplier Invoiced</span>
                              <span className="font-mono font-semibold text-blue-700">
                                {formatCurrency(selectedJobItem.invoicedAmount, { showCurrencyPrefix: true })}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Prev. IOU Settled</span>
                              <span className="font-mono font-semibold text-emerald-700">
                                {formatCurrency(selectedJobItem.iouSettledAmount, { showCurrencyPrefix: true })}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Remaining Budget</span>
                              <span
                                className={`font-mono font-bold ${
                                  selectedJobItem.remainingBudget < 0 ? "text-rose-700" : "text-slate-900"
                                }`}
                              >
                                {formatCurrency(selectedJobItem.remainingBudget, { showCurrencyPrefix: true })}
                              </span>
                            </div>
                          </div>

                          <div className="rounded-lg bg-blue-50/60 border border-blue-200 p-3 space-y-2 text-[11px]">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-700">
                              <span>
                                Job: <strong className="font-mono text-slate-900">{selectedIou?.jobCode}</strong> —{" "}
                                {selectedIou?.jobName} • Component: <strong>{line.componentName}</strong>
                              </span>
                              <span className="text-[10px] font-mono text-blue-700">
                                Auto-calculated (Read-Only)
                              </span>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 pt-1">
                              <div>
                                <span className="text-slate-500 block">Original Component Amount</span>
                                <span className="font-mono font-bold text-slate-800">
                                  {formatCurrency(origCompAmt, { showCurrencyPrefix: true })}
                                </span>
                              </div>
                              <div>
                                <span className="text-slate-500 block">Requested IOU Amount</span>
                                <span className="font-mono font-bold text-slate-800">
                                  {formatCurrency(reqIouAmt, { showCurrencyPrefix: true })}
                                </span>
                              </div>
                              <div>
                                <span className="text-slate-500 block">Approved IOU Amount</span>
                                <span className="font-mono font-bold text-slate-900">
                                  {formatCurrency(apprIouAmt, { showCurrencyPrefix: true })}
                                </span>
                              </div>
                              <div>
                                <span className="text-blue-700 font-semibold block">Actual Fund Issued</span>
                                <span className="font-mono font-bold text-blue-800">
                                  {formatCurrency(actualFundIssuedAmt, { showCurrencyPrefix: true })}
                                </span>
                              </div>
                              <div>
                                <span className="text-slate-600 block">Actual Settlement Expense</span>
                                <span className="font-mono font-bold text-slate-900">
                                  {formatCurrency(actualExpAmt, { showCurrencyPrefix: true })}
                                </span>
                              </div>
                              <div>
                                <span className="text-rose-700 font-bold block">Employee Personal Contribution</span>
                                <span className="font-mono font-extrabold text-rose-700">
                                  {formatCurrency(calc.personalMoneyAmount, { showCurrencyPrefix: true })}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        New Component Name <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        value={line.componentName}
                        onChange={(e) =>
                          updateLine(line.clientLineKey, { componentName: e.target.value })
                        }
                        placeholder="e.g. Emergency Conduit Couplings"
                        className="h-9 w-full rounded-lg border border-amber-300 bg-white px-3 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Expense Classification
                      </label>
                      <select
                        value={line.expenseClassification}
                        onChange={(e) =>
                          updateLine(line.clientLineKey, { expenseClassification: e.target.value })
                        }
                        className="h-9 w-full rounded-lg border border-amber-300 bg-white px-3 text-xs text-slate-900"
                      >
                        {IOU_EXPENSE_CLASSIFICATIONS.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {/* Common Expense Line Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Expense Date <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="date"
                      value={line.expenseDate}
                      onChange={(e) =>
                        updateLine(line.clientLineKey, { expenseDate: e.target.value })
                      }
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs"
                    />
                  </div>
                  <div className="lg:col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Expense Description <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={line.description}
                      onChange={(e) =>
                        updateLine(line.clientLineKey, { description: e.target.value })
                      }
                      placeholder="What was purchased or paid for?"
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Vendor / Shop / Payee
                    </label>
                    <input
                      type="text"
                      value={line.vendorName}
                      onChange={(e) =>
                        updateLine(line.clientLineKey, { vendorName: e.target.value })
                      }
                      placeholder="Shop or payee name"
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Receipt / Bill #
                    </label>
                    <input
                      type="text"
                      value={line.receiptNumber}
                      onChange={(e) =>
                        updateLine(line.clientLineKey, { receiptNumber: e.target.value })
                      }
                      placeholder="Bill #"
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Quantity
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={line.quantity}
                      onChange={(e) =>
                        updateLine(line.clientLineKey, { quantity: e.target.value })
                      }
                      placeholder="Qty"
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Unit Price
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={line.unitPrice}
                      onChange={(e) =>
                        updateLine(line.clientLineKey, { unitPrice: e.target.value })
                      }
                      placeholder="Rate"
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Actual Amount (LKR) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={line.amount}
                      onChange={(e) =>
                        updateLine(line.clientLineKey, { amount: e.target.value })
                      }
                      placeholder="0.00"
                      className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs font-mono font-bold text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Line Notes
                    </label>
                    <input
                      type="text"
                      value={line.notes}
                      onChange={(e) =>
                        updateLine(line.clientLineKey, { notes: e.target.value })
                      }
                      placeholder="Optional"
                      className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs"
                    />
                  </div>
                </div>

                {/* Automatic Read-Only Reimbursement & Unused Fund Summary (No manual reimbursement selection) */}
                {(() => {
                  const rc =
                    line.jobCostItemId && !line.isUnbudgeted
                      ? requestedCompMap.get(line.jobCostItemId)
                      : null;
                  const issuedRef = getComponentIssuedAmount(rc);
                  const actualVal = roundFinancial(line.amount || 0, 2).toNumber();
                  const reimbAmt = roundFinancial(line.personalMoneyAmount || 0, 2).toNumber();
                  const advUsed = roundFinancial(line.companyAdvanceAmount || 0, 2).toNumber();
                  const unusedAmt =
                    actualVal > 0 && actualVal < issuedRef
                      ? Math.max(0, roundFinancial(issuedRef - actualVal, 2).toNumber())
                      : 0;

                  return (
                    <div className="space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                        <div>
                          <span className="block text-[10px] font-semibold uppercase text-slate-500">
                            Company Advance Used (Read-Only)
                          </span>
                          <span className="font-mono font-bold text-blue-700 text-sm">
                            {formatCurrency(advUsed, { showCurrencyPrefix: true })}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] font-semibold uppercase text-slate-500">
                            Employee Personal Contribution (Read-Only)
                          </span>
                          <span className="font-mono font-bold text-rose-700 text-sm">
                            {formatCurrency(reimbAmt, { showCurrencyPrefix: true })}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] font-semibold uppercase text-slate-500">
                            Employee Reimbursement Payable (Read-Only)
                          </span>
                          <span className="font-mono font-extrabold text-rose-800 text-sm">
                            {formatCurrency(reimbAmt, { showCurrencyPrefix: true })}
                          </span>
                        </div>
                      </div>

                      {reimbAmt > 0 && (
                        <div className="rounded-lg border-2 border-rose-300 bg-rose-50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="font-extrabold text-rose-900 flex items-center gap-2">
                            <ShieldAlert className="h-4 w-4 text-rose-600 shrink-0" />
                            <span>
                              Company Must Pay Employee – {formatCurrency(reimbAmt, { showCurrencyPrefix: true })}
                            </span>
                          </div>
                          <span className="text-[11px] font-medium text-rose-800">
                            Auto-calculated (Actual Expense {formatCurrency(actualVal)} − Actual Fund Issued{" "}
                            {formatCurrency(issuedRef)}). Released as Pending Reimbursement upon final approval.
                          </span>
                        </div>
                      )}

                      {unusedAmt > 0 && (
                        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-[11px] text-amber-900 flex flex-wrap items-center justify-between gap-2">
                          <span>
                            <strong>Unused Company Fund – {formatCurrency(unusedAmt, { showCurrencyPrefix: true })}</strong>
                          </span>
                          <span>
                            Handled via existing IOU Return / Refund process (Employee Reimbursement: LKR 0.00).
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Line Bill / Receipt Upload */}
                {canUpload && !isEditMode && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/70">
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 cursor-pointer hover:text-blue-700">
                      <Paperclip className="h-3.5 w-3.5" />
                      <span>Attach Line Bill / Receipt (PDF, JPG, PNG, WebP)</span>
                      <input
                        type="file"
                        multiple
                        accept=".pdf,.jpg,.jpeg,.png,.webp"
                        onChange={(e) => {
                          const files = Array.from(e.target.files || []);
                          if (files.length > 0) {
                            updateLine(line.clientLineKey, {
                              pendingFiles: [...line.pendingFiles, ...files],
                            });
                          }
                        }}
                        className="hidden"
                      />
                    </label>
                    {line.pendingFiles.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {line.pendingFiles.map((f, fIdx) => (
                          <span
                            key={`${f.name}-${fIdx}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-medium text-slate-700"
                          >
                            <FileText className="h-3 w-3 text-blue-600" />
                            <span className="truncate max-w-[140px]">{f.name}</span>
                            <button
                              type="button"
                              onClick={() =>
                                updateLine(line.clientLineKey, {
                                  pendingFiles: line.pendingFiles.filter((_, i) => i !== fIdx),
                                })
                              }
                              className="text-rose-500 hover:text-rose-700 ml-0.5 cursor-pointer"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Settlement-Level Supporting Documents */}
      {canUpload && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3 shadow-2xs">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                <Upload className="h-4 w-4 text-blue-600" />
                <span>Settlement-Level Supporting Documents (Optional)</span>
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Attach combined summary bills, signed vouchers, or bank slips (stored privately in Supabase Storage).
              </p>
            </div>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer">
              <Plus className="h-3.5 w-3.5" />
              <span>Add Files</span>
              <input
                type="file"
                multiple
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  if (files.length > 0) {
                    setSettlementFiles((prev) => [...prev, ...files]);
                  }
                }}
                className="hidden"
              />
            </label>
          </div>

          {settlementFiles.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {settlementFiles.map((f, idx) => (
                <span
                  key={`${f.name}-${idx}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-800"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>{f.name}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setSettlementFiles((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-rose-600 hover:text-rose-800 font-bold cursor-pointer"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Live Financial Reconciliation Summary & Submit Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 shadow-2xs">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 text-xs flex-1">
          <div>
            <span className="text-[11px] text-slate-500 block">Actual Total Expenses</span>
            <span className="text-base font-bold font-mono text-slate-900">
              {formatCurrency(previewTotals.thisSettlement, { showCurrencyPrefix: true })}
            </span>
          </div>
          <div>
            <span className="text-[11px] text-slate-500 block">Company Advance Utilized</span>
            <span className="text-base font-bold font-mono text-blue-700">
              {formatCurrency(previewTotals.companyAdvanceUtilized, { showCurrencyPrefix: true })}
            </span>
          </div>
          <div>
            <span className="text-[11px] text-slate-500 block">Employee Personal Contribution</span>
            <span className="text-base font-bold font-mono text-rose-700">
              {formatCurrency(previewTotals.employeePersonalContribution, { showCurrencyPrefix: true })}
            </span>
          </div>
          <div
            className={
              previewTotals.reimbursementPayable > 0
                ? "rounded-lg bg-rose-50 border border-rose-300 px-2.5 py-1"
                : ""
            }
          >
            <span className="text-[11px] font-semibold text-rose-800 block">
              Employee Reimbursement Payable
            </span>
            <span className="text-base font-extrabold font-mono text-rose-800 block">
              {formatCurrency(previewTotals.reimbursementPayable, { showCurrencyPrefix: true })}
            </span>
            {previewTotals.reimbursementPayable > 0 && (
              <span className="text-[10px] font-bold text-rose-700 block">
                Company Must Pay Employee –{" "}
                {formatCurrency(previewTotals.reimbursementPayable, { showCurrencyPrefix: true })}
              </span>
            )}
          </div>
          <div>
            <span className="text-[11px] text-slate-500 block">Unused Company Advance</span>
            <span className="text-base font-bold font-mono text-amber-700">
              {formatCurrency(previewTotals.unusedCompanyAdvance, { showCurrencyPrefix: true })}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap justify-end">
          <Link
            href={isEditMode ? `/admin/iou-settlements/${settlementId}` : "/admin/iou-settlements"}
            className="h-9 px-4 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 inline-flex items-center hover:bg-slate-50"
          >
            Cancel
          </Link>

          {!wasApproved && (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleSubmitForm(false)}
              className="h-9 px-4 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              <span>{isEditMode ? "Save Changes" : "Save as Draft"}</span>
            </button>
          )}

          {(canSubmit || wasApproved) && (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleSubmitForm(true)}
              className="h-9 px-5 rounded-lg bg-[#2563EB] hover:bg-[#1d4ed8] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              <span>{wasApproved ? "Save & Request Re-Approval" : "Submit for Approval"}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
