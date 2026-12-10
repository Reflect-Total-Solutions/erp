"use client";

import React from "react";
import { getCompanyBranding } from "@/lib/company-info";

interface CompanyPrintHeaderProps {
  title: string;
  subtitle?: string | null;
  rightLines?: Array<string | null | undefined>;
  className?: string;
  screenVisible?: boolean;
}

/**
 * Standardized company letterhead for PDF/Print views across the ERP.
 * Always displays the centralized company name and official address
 * ("803, ONE GALLE FACE TOWER, COLOMBO 01").
 */
export function CompanyPrintHeader({
  title,
  subtitle,
  rightLines = [],
  className = "",
  screenVisible = false,
}: CompanyPrintHeaderProps) {
  const brand = getCompanyBranding();
  const visibleClasses = screenVisible ? "block" : "hidden print:block";

  return (
    <div
      className={`${visibleClasses} pb-4 mb-4 border-b-2 border-slate-800 text-slate-900 ${className}`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
            {brand.nameUpper}
          </p>
          <p className="text-xs font-semibold text-slate-700 mt-0.5">{brand.address}</p>
          <h2 className="text-lg font-extrabold text-slate-900 mt-1.5 tracking-tight">
            {title}
          </h2>
          {subtitle ? <p className="text-xs text-slate-600 mt-0.5">{subtitle}</p> : null}
        </div>
        {rightLines.filter(Boolean).length > 0 && (
          <div className="text-left sm:text-right text-[11px] text-slate-600 font-mono space-y-0.5">
            {rightLines.filter(Boolean).map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
