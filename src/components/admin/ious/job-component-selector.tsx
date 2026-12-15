"use client";

import React, { useMemo, useState } from "react";
import {
  CheckSquare,
  Square,
  Search,
  Layers,
  Loader2,
  AlertCircle,
  PackageOpen,
  X,
  CheckCircle2,
} from "lucide-react";
import { formatCurrency } from "@/lib/financial";
import type { JobCostItemSettlementInfo } from "@/types/admin";

export interface SelectableJobCategory {
  id: string;
  name: string;
  sortOrder: number;
  subtotal: number;
  items: JobCostItemSettlementInfo[];
}

export interface SelectableJobHeader {
  id: string;
  jobCode: string;
  name: string;
  clientName?: string | null;
  status: string;
  approvedJobValue: number;
}

interface JobComponentSelectorProps {
  jobInfo: SelectableJobHeader | null;
  categories: SelectableJobCategory[];
  selectedItemIds: string[];
  onChangeSelectedItemIds: (nextIds: string[]) => void;
  componentAllocations?: Record<string, string>;
  onChangeComponentAllocation?: (itemId: string, amountStr: string) => void;
  allowCustomAllocation?: boolean;
  isLoading: boolean;
  loadError?: string;
}

export function JobComponentSelector({
  jobInfo,
  categories,
  selectedItemIds,
  onChangeSelectedItemIds,
  componentAllocations,
  onChangeComponentAllocation,
  allowCustomAllocation = false,
  isLoading,
  loadError,
}: JobComponentSelectorProps) {
  const [componentSearch, setComponentSearch] = useState("");

  const selectedSet = useMemo(() => new Set(selectedItemIds), [selectedItemIds]);

  const allItems = useMemo(() => {
    const map = new Map<string, JobCostItemSettlementInfo>();
    for (const cat of categories) {
      for (const item of cat.items || []) {
        map.set(item.id, item);
      }
    }
    return map;
  }, [categories]);

  const allItemIds = useMemo(() => Array.from(allItems.keys()), [allItems]);

  const selectedItems = useMemo(
    () =>
      selectedItemIds
        .map((id) => allItems.get(id))
        .filter((it): it is JobCostItemSettlementInfo => Boolean(it)),
    [selectedItemIds, allItems]
  );

  const selectedReferenceTotal = useMemo(() => {
    let total = 0;
    for (const item of selectedItems) {
      total += Number(item.originalAmount || 0);
    }
    return Math.round(total * 100) / 100;
  }, [selectedItems]);

  const totalRequestedIou = useMemo(() => {
    if (!componentAllocations) return 0;
    let total = 0;
    for (const id of selectedItemIds) {
      const val = Number(componentAllocations[id] || 0);
      if (Number.isFinite(val) && val > 0) total += val;
    }
    return Math.round(total * 100) / 100;
  }, [componentAllocations, selectedItemIds]);

  const filteredCategories = useMemo(() => {
    const q = componentSearch.trim().toLowerCase();
    if (!q) return categories;

    return categories
      .map((cat) => {
        const catMatches = cat.name.toLowerCase().includes(q);
        const matchingItems = (cat.items || []).filter(
          (item) =>
            catMatches ||
            item.description.toLowerCase().includes(q) ||
            (item.rcNrc && item.rcNrc.toLowerCase().includes(q)) ||
            (item.itemNumber != null && String(item.itemNumber).includes(q))
        );
        return { ...cat, items: matchingItems };
      })
      .filter((cat) => cat.items.length > 0);
  }, [categories, componentSearch]);

  const toggleItem = (itemId: string) => {
    const next = new Set(selectedSet);
    if (next.has(itemId)) {
      next.delete(itemId);
    } else {
      next.add(itemId);
    }
    onChangeSelectedItemIds(Array.from(next));
  };

  const selectAllInJob = () => {
    onChangeSelectedItemIds(Array.from(new Set(allItemIds)));
  };

  const deselectAllInJob = () => {
    onChangeSelectedItemIds([]);
  };

  const selectAllInCategory = (catItems: JobCostItemSettlementInfo[]) => {
    const next = new Set(selectedSet);
    for (const it of catItems) {
      next.add(it.id);
    }
    onChangeSelectedItemIds(Array.from(next));
  };

  const deselectAllInCategory = (catItems: JobCostItemSettlementInfo[]) => {
    const removeSet = new Set(catItems.map((it) => it.id));
    onChangeSelectedItemIds(selectedItemIds.filter((id) => !removeSet.has(id)));
  };

  if (!jobInfo && !isLoading) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-5 text-center text-xs text-slate-500">
        Select an Approved Job above to load its quotation cost categories and individual components.
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-3">
      {/* Header & Global Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-2.5 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
            <Layers className="h-4 w-4 text-blue-600 shrink-0" />
            <span>
              {jobInfo
                ? `Selected Job: ${jobInfo.jobCode} – ${jobInfo.name}`
                : "Loading Job Components..."}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Select the individual Job quotation components covered by this IOU request. Original estimates are read-only reference figures.
          </p>
        </div>

        {!isLoading && allItemIds.length > 0 && (
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={selectAllInJob}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-blue-200 bg-blue-50 hover:bg-blue-100 text-[11px] font-semibold text-blue-700 cursor-pointer"
            >
              <CheckSquare className="h-3 w-3" />
              <span>Select All in Job ({allItemIds.length})</span>
            </button>
            {selectedItemIds.length > 0 && (
              <button
                type="button"
                onClick={deselectAllInJob}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer"
              >
                <Square className="h-3 w-3" />
                <span>Deselect All</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Loading State */}
      {isLoading ? (
        <div className="py-8 flex flex-col items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
          <span>Retrieving cost categories and components for this Job...</span>
        </div>
      ) : loadError ? (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 flex items-start gap-2 text-xs text-rose-800">
          <AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{loadError}</span>
        </div>
      ) : allItemIds.length === 0 ? (
        <div className="py-8 text-center space-y-1.5 bg-white rounded-lg border border-dashed border-slate-200">
          <PackageOpen className="h-7 w-7 text-slate-300 mx-auto" />
          <p className="text-xs font-semibold text-slate-700">
            No Cost Components Found on This Job
          </p>
          <p className="text-[11px] text-slate-500 max-w-md mx-auto">
            This Job does not currently have any quotation cost categories or cost items. You can still submit a general IOU request if authorized.
          </p>
        </div>
      ) : (
        <>
          {/* Filter inside Job Components */}
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={componentSearch}
              onChange={(e) => setComponentSearch(e.target.value)}
              placeholder="Filter components by category, description, item #, or RC/NRC..."
              className="h-8 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-8 text-xs text-slate-800 focus:border-blue-500 focus:outline-none"
            />
            {componentSearch && (
              <button
                type="button"
                onClick={() => setComponentSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                title="Clear filter"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Grouped Categories & Components */}
          {filteredCategories.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500 bg-white rounded-lg border border-slate-200">
              No components match &ldquo;{componentSearch}&rdquo;.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[300px] overflow-y-auto pr-1">
              {filteredCategories.map((cat) => {
                const catItems = cat.items || [];
                const selectedInCatCount = catItems.filter((it) => selectedSet.has(it.id)).length;
                const allCatSelected = catItems.length > 0 && selectedInCatCount === catItems.length;

                return (
                  <div
                    key={cat.id}
                    className="rounded-lg border border-slate-200 bg-white overflow-hidden"
                  >
                    <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-bold text-slate-800 truncate">
                          Category: {cat.name}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-200/70 text-[10px] font-semibold text-slate-700">
                          {selectedInCatCount}/{catItems.length} selected
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!allCatSelected && (
                          <button
                            type="button"
                            onClick={() => selectAllInCategory(catItems)}
                            className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 px-2 py-0.5 rounded hover:bg-blue-50 cursor-pointer"
                          >
                            Select All in Category
                          </button>
                        )}
                        {selectedInCatCount > 0 && (
                          <button
                            type="button"
                            onClick={() => deselectAllInCategory(catItems)}
                            className="text-[11px] font-semibold text-slate-600 hover:text-slate-900 px-2 py-0.5 rounded hover:bg-slate-200/60 cursor-pointer"
                          >
                            Deselect Category
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="divide-y divide-slate-100">
                      {catItems.map((item) => {
                        const isChecked = selectedSet.has(item.id);
                        return (
                          <label
                            key={item.id}
                            className={`flex items-start gap-3 px-3 py-2.5 text-xs cursor-pointer transition-colors ${
                              isChecked
                                ? "bg-blue-50/75 hover:bg-blue-50"
                                : "hover:bg-slate-50"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleItem(item.id)}
                              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                            />
                            <div className="flex-1 min-w-0">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                  {item.itemNumber != null && (
                                    <span className="font-mono text-[10px] font-bold text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                                      #{item.itemNumber}
                                    </span>
                                  )}
                                  <span
                                    className={`font-semibold ${
                                      isChecked ? "text-blue-950" : "text-slate-900"
                                    }`}
                                  >
                                    {item.description}
                                  </span>
                                  {item.rcNrc && (
                                    <span className="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-semibold">
                                      {item.rcNrc}
                                    </span>
                                  )}
                                </div>
                                <span className="font-mono font-bold text-slate-900 shrink-0">
                                  Est: {formatCurrency(item.originalAmount, { showCurrencyPrefix: true })}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 mt-1">
                                <span>
                                  Qty:{" "}
                                  <strong className="font-mono text-slate-700">
                                    {item.quantity}
                                  </strong>
                                </span>
                                <span>
                                  Unit Rate:{" "}
                                  <strong className="font-mono text-slate-700">
                                    {formatCurrency(item.rate, { showCurrencyPrefix: true })}
                                  </strong>
                                </span>
                                {(item.invoicedAmount > 0 || item.iouSettledAmount > 0) && (
                                  <span className="text-amber-700">
                                    Already Recorded:{" "}
                                    <strong className="font-mono">
                                      {formatCurrency(item.totalActualRecordedAmount, {
                                        showCurrencyPrefix: true,
                                      })}
                                    </strong>{" "}
                                    (Rem. Budget:{" "}
                                    <strong className="font-mono">
                                      {formatCurrency(item.remainingBudget, {
                                        showCurrencyPrefix: true,
                                      })}
                                    </strong>
                                    )
                                  </span>
                                )}
                              </div>

                              {isChecked && onChangeComponentAllocation && (
                                <div
                                  className="mt-2 pt-2 border-t border-blue-200/70 flex flex-wrap items-center justify-between gap-2"
                                  onClick={(e) => e.preventDefault()}
                                >
                                  <span className="text-[11px] font-semibold text-blue-900">
                                    Requested IOU Amount (LKR){" "}
                                    {!allowCustomAllocation && (
                                      <span className="text-[10px] font-normal text-slate-500">
                                        (Full Component Cost)
                                      </span>
                                    )}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    {allowCustomAllocation && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          onChangeComponentAllocation(
                                            item.id,
                                            Number(item.originalAmount || 0).toFixed(2)
                                          );
                                        }}
                                        className="px-2 py-1 rounded border border-blue-200 bg-white hover:bg-blue-50 text-[10px] font-semibold text-blue-700 cursor-pointer"
                                        title="Fill with original estimated cost"
                                      >
                                        Use Est.
                                      </button>
                                    )}
                                    <input
                                      type="number"
                                      min="0.01"
                                      step="0.01"
                                      readOnly={!allowCustomAllocation}
                                      value={
                                        allowCustomAllocation
                                          ? componentAllocations?.[item.id] ?? ""
                                          : Number(item.originalAmount || 0).toFixed(2)
                                      }
                                      onClick={(e) => e.stopPropagation()}
                                      onChange={(e) => {
                                        if (!allowCustomAllocation) return;
                                        onChangeComponentAllocation(item.id, e.target.value);
                                      }}
                                      placeholder="0.00"
                                      className={`h-7 w-32 rounded border px-2 text-right text-xs font-mono font-bold text-slate-900 focus:outline-none ${
                                        allowCustomAllocation
                                          ? "border-blue-300 bg-white focus:border-blue-600"
                                          : "border-slate-200 bg-slate-100 cursor-not-allowed"
                                      }`}
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Selected Components Summary Section */}
          <div className="rounded-lg border border-blue-200 bg-white p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <span>
                  Selected Components Summary ({selectedItems.length} component
                  {selectedItems.length === 1 ? "" : "s"} selected)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs font-mono font-bold">
                <span className="text-slate-600">
                  Ref. Est.:{" "}
                  {formatCurrency(selectedReferenceTotal, { showCurrencyPrefix: true })}
                </span>
                {onChangeComponentAllocation && (
                  <span className="text-blue-800 bg-blue-50 border border-blue-200 px-2.5 py-0.5 rounded-md">
                    Total Requested IOU:{" "}
                    {formatCurrency(totalRequestedIou, { showCurrencyPrefix: true })}
                  </span>
                )}
              </div>
            </div>

            {selectedItems.length === 0 ? (
              <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                No components selected yet. Select one or more components above before submitting this IOU request.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pt-0.5">
                {selectedItems.map((item) => (
                  <span
                    key={item.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-50 border border-blue-200 text-[11px] text-blue-900"
                  >
                    <span className="text-blue-600 font-semibold">{item.categoryName}:</span>
                    <span className="font-medium truncate max-w-[200px]" title={item.description}>
                      {item.description}
                    </span>
                    <span className="font-mono text-[10px] text-blue-700">
                      ({formatCurrency(item.originalAmount)})
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleItem(item.id)}
                      className="text-blue-500 hover:text-rose-600 ml-0.5 cursor-pointer"
                      title={`Remove ${item.description}`}
                      aria-label={`Remove ${item.description}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
