import * as XLSX from "xlsx";

/**
 * Centralized company identity configuration used across all PDF/Print layouts
 * and Excel/CSV exports in Reflect Total Solutions ERP.
 */
export const COMPANY_NAME = "Reflect Total Solutions (Pvt) Ltd.";
export const COMPANY_NAME_UPPER = "REFLECT TOTAL SOLUTIONS (PVT) LTD";
export const COMPANY_TAGLINE = "Commercial Brand Activation & Production Management";
export const COMPANY_ADDRESS = "803, ONE GALLE FACE TOWER, COLOMBO 01";
export const COMPANY_REG_NO = "PV 00215364";

const LEGACY_DEFAULT_ADDRESSES = new Set([
  "13/2, sri dharmapala mw, mount lavinia, sri lanka.",
  "13/2, sri dharmapala mw, mount lavinia.",
  "colombo, sri lanka",
]);

export interface CompanyBrandingOverride {
  companyName?: string | null;
  companyAddress?: string | null;
  companyRegNo?: string | null;
  companyEmail?: string | null;
  companyPhone?: string | null;
}

export function resolveCompanyAddress(override?: string | null): string {
  const trimmed = (override || "").trim();
  if (!trimmed || LEGACY_DEFAULT_ADDRESSES.has(trimmed.toLowerCase())) {
    return COMPANY_ADDRESS;
  }
  return trimmed;
}

export function getCompanyBranding(override?: CompanyBrandingOverride | null) {
  return {
    name: (override?.companyName || "").trim() || COMPANY_NAME,
    nameUpper: ((override?.companyName || "").trim() || COMPANY_NAME).toUpperCase(),
    tagline: COMPANY_TAGLINE,
    address: resolveCompanyAddress(override?.companyAddress),
    regNo: (override?.companyRegNo || "").trim() || COMPANY_REG_NO,
    email: (override?.companyEmail || "").trim() || "",
    phone: (override?.companyPhone || "").trim() || "",
  };
}

/**
 * Builds standard company header rows to prepend to any Excel worksheet AoA.
 */
export function buildExcelCompanyHeaderRows(
  reportTitle: string,
  metaLines: string[] = [],
  override?: CompanyBrandingOverride | null
): (string | number)[][] {
  const brand = getCompanyBranding(override);
  const rows: (string | number)[][] = [
    [brand.nameUpper],
    [brand.address],
    [reportTitle],
  ];
  for (const line of metaLines) {
    if (line && line.trim()) rows.push([line.trim()]);
  }
  rows.push([]);
  return rows;
}

/**
 * Converts record objects into an Excel worksheet pre-headed with the company name,
 * company address ("803, ONE GALLE FACE TOWER, COLOMBO 01"), and sheet title.
 */
export function jsonToSheetWithCompanyHeader(
  records: Record<string, any>[],
  reportTitle: string,
  metaLines: string[] = [],
  override?: CompanyBrandingOverride | null
): XLSX.WorkSheet {
  const headerRows = buildExcelCompanyHeaderRows(reportTitle, metaLines, override);
  const ws = XLSX.utils.aoa_to_sheet(headerRows);
  XLSX.utils.sheet_add_json(ws, records, {
    origin: headerRows.length,
    skipHeader: false,
  });
  return ws;
}

/**
 * Escapes HTML entities safely for popup print windows.
 */
export function escapePrintHtml(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
