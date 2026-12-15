# Reflect Total Solutions ERP — Comprehensive System Documentation

> **System Version:** 1.0.0 (Production Release)  
> **Target Framework:** Next.js 16.4.2 (App Router & Turbopack) / React 19.3.0  
> **Database:** PostgreSQL (Neon.tech Serverless Postgres with Connection Pooling)  
> **Object Storage:** Supabase Cloud Storage  
> **Organization:** Reflect Total Solutions (Pvt) Ltd.  
> **Document Last Updated:** December 14, 2026  

---

## Table of Contents

1. [Executive Summary & Purpose](#1-executive-summary--purpose)
2. [Technology Stack & System Architecture](#2-technology-stack--system-architecture)
3. [Domain Modules & Business Workflows](#3-domain-modules--business-workflows)
   - [3.1 Executive Dashboard](#31-executive-dashboard)
   - [3.2 Job Management & Quotation Engine](#32-job-management--quotation-engine)
   - [3.3 Supplier Management & Vendor Directory](#33-supplier-management--vendor-directory)
   - [3.4 Purchase Order (PO) Management](#34-purchase-order-po-management)
   - [3.5 Supplier Invoice Management](#35-supplier-invoice-management)
   - [3.6 Supplier Payments & Accounts Payable Aging](#36-supplier-payments--accounts-payable-aging)
   - [3.7 Job Cost vs Actual Cost & Additional Expenses](#37-job-cost-vs-actual-cost--additional-expenses)
   - [3.8 Profit & Loss Analysis & Financial Reporting](#38-profit--loss-analysis--financial-reporting)
   - [3.9 Role-Based Access Control (RBAC) & Permissions](#39-role-based-access-control-rbac--permissions)
   - [3.10 System Audit Controller](#310-system-audit-controller)
   - [3.11 IOU Management & Employee Advances](#311-iou-management--employee-advances)
   - [3.12 IOU Settlement & Expense Recognition](#312-iou-settlement--expense-recognition)
   - [3.13 Client PO Management](#313-client-po-management)
   - [3.14 Additional Cost Overrun Approvals](#314-additional-cost-overrun-approvals)
   - [3.15 Dynamic Approval Stages & Approval Template Management](#315-dynamic-approval-stages--approval-template-management)
   - [3.16 Employee Reimbursements & Personal Money Tracking](#316-employee-reimbursements--personal-money-tracking)
   - [3.17 Centralized Company Branding (PDF & Excel Documents)](#317-centralized-company-branding-pdf--excel-documents)
4. [Financial Invariants & Core Accounting Logic](#4-financial-invariants--core-accounting-logic)
   - [4.1 Formula Reference](#41-formula-reference)
   - [4.2 Separation of Procurement Commitments vs Realized Costs](#42-separation-of-procurement-commitments-vs-realized-costs)
   - [4.3 Accounts Payable Settlement vs Incurred Project Expense](#43-accounts-payable-settlement-vs-incurred-project-expense)
   - [4.4 Prevention of Double-Counting](#44-prevention-of-double-counting)
5. [Database Architecture & Data Models](#5-database-architecture--data-models)
   - [5.1 Entity Relationship Overview](#51-entity-relationship-overview)
   - [5.2 Model Dictionary](#52-model-dictionary)
6. [Security, Authentication & Session Strategy](#6-security-authentication--session-strategy)
   - [6.1 Password Security (Argon2id)](#61-password-security-argon2id)
   - [6.2 Stateless JWT Cookie Architecture](#62-stateless-jwt-cookie-architecture)
   - [6.3 Brute-Force Rate Limiting](#63-brute-force-rate-limiting)
   - [6.4 Route Guarding & Authorization Middleware](#64-route-guarding--authorization-middleware)
7. [API Route Catalog](#7-api-route-catalog)
8. [Environment Configuration & Variables Guide](#8-environment-configuration--variables-guide)
9. [Installation, Database Setup & Local Development](#9-installation-database-setup--local-development)
10. [Production Deployment Guide (Vercel & Cloud Infrastructure)](#10-production-deployment-guide-vercel--cloud-infrastructure)
11. [Troubleshooting & Operational Runbook](#11-troubleshooting--operational-runbook)

---

## 1. Executive Summary & Purpose

**Reflect Total Solutions ERP** is an enterprise-grade resource planning and financial tracking platform engineered for **Reflect Total Solutions (Pvt) Ltd**. The company executes specialized commercial contracts, architectural fabrication, bespoke interior contracting, and engineering projects.

### Core Problems Solved
1. **Quotation to Execution Divergence:** Projects are quoted based on detailed bills of quantities (BOQ) or Excel-based cost estimates. In legacy operations, actual supplier invoices and ancillary job expenses often diverged from original estimates without clear tracking.
2. **Accounts Payable (AP) Visibility:** Subcontractors and suppliers operate under varied credit terms (Net 15, Net 30, Net 60, Advance). Without automated aging and due-date tracking, businesses face late penalties or mismanaged cash flow.
3. **Double-Counting Risks:** Site teams frequently record petty cash, fuel, transport, and equipment rentals outside the accounting ledger. The ERP provides a unified `JobAdditionalExpense` registry that isolates direct supplier invoices from operational job expenses.
4. **Accurate Real-Time Profit & Loss:** Traditional ERPs report theoretical margins based on purchase orders. Reflect ERP calculates realized Gross Profit strictly from actual verified invoices and authorized additional costs, while treating purchase orders as unbilled procurement commitments.

---

## 2. Technology Stack & System Architecture

```
┌────────────────────────────────────────────────────────────────────────┐
│                        Next.js 16.4.2 App Router                       │
│     (React 19.3.0, Turbopack, Tailwind CSS v4, Lucide React Icons)     │
└───────────────────▲───────────────────────────────▲────────────────────┘
                    │                               │
            Client Hydration &             Server Actions &
          Suspense Prerendering              Route Handlers
                    │                               │
┌───────────────────┴───────────────────────────────┴────────────────────┐
│                       Application & Security Layer                    │
│   • Argon2id Hashing             • Jose JWT Stateless Cookie Engine   │
│   • Granular 13-Module RBAC      • Decimal.js Financial Rounding      │
│   • Excel (XLSX) Ingestion       • Nodemailer & Resend Email Dispatch │
└───────────────────▲───────────────────────────────▲────────────────────┘
                    │                               │
       Prisma ORM (v6.19.3)                  Supabase Client
      Connection Pooling (5432)                Storage API
                    │                               │
┌───────────────────┴──────────┐   ┌────────────────┴───────────────────┐
│       PostgreSQL Database    │   │      Supabase Cloud Storage        │
│          (Neon.tech)         │   │   • erp-documents                  │
│   • Pooled: neondb-pooler    │   │   • supplier-invoices              │
│   • Direct: neondb (direct)  │   │   • purchase-orders                │
│   • Automated Daily Backups  │   │   • supplier-payments              │
│   • 49 Relational Tables     │   │   • job-additional-expenses        │
└──────────────────────────────┘   └────────────────────────────────────┘
```

| Component | Technology | Version | Purpose |
|---|---|---|---|
| **Framework** | Next.js App Router | `16.4.2` | Core SSR/CSR framework, Turbopack build engine, Cache Components |
| **UI Library** | React | `19.3.0` | Concurrent UI rendering with Suspense dynamic wrappers |
| **Styling** | Tailwind CSS & PostCSS | `v4.3.3` | Modern CSS-variable token system, responsive dark/light styling |
| **Database** | PostgreSQL | `16+` | Relational storage hosted on Neon.tech (AWS us-east-2) |
| **Database ORM** | Prisma | `^6.19.3` | Type-safe query engine, migrations, and model schemas |
| **File Storage** | Supabase Storage | `@supabase/supabase-js ^2.118.0` | S3-compatible cloud bucket storage for PDFs, receipts, and images |
| **Auth & Crypto** | Argon2 & Jose | `argon2 ^0.43.0`, `jose ^5.10.0` | Password hashing (Argon2id) and JWT session generation/verification |
| **Math Engine** | Decimal.js | `^10.6.0` | Arbitrary-precision financial calculations to prevent floating-point errors |
| **Spreadsheets** | SheetJS (XLSX) & JSZip | `xlsx ^0.18.5`, `jszip ^3.10.2` | Ingesting quotation Excels and exporting multi-sheet financial reports |
| **Email Service** | Resend & Nodemailer | `nodemailer ^10.3.0` | Automated supplier payment aging alerts and email notifications |

---

## 3. Domain Modules & Business Workflows

### 3.1 Executive Dashboard
- **Route:** `/admin`
- **Purpose:** Centralized operational cockpit providing real-time visibility into active projects, accounts payable exposure, realized revenue, and gross margins.
- **Key Cards:**
  - **Approved Job Value:** Aggregate approved revenue across active projects.
  - **Total Actual Cost:** Cumulative supplier invoice costs plus active operational job expenses.
  - **Realized Gross Profit:** Revenue minus actual cost.
  - **Overdue Supplier Invoices:** Total count and amount of unpaid invoices past their due dates.
- **Data Filtering:** Strictly governed by RBAC data-visibility rules (`viewOwn`, `viewTeam`, `viewAll`).

---

### 3.2 Job Management & Quotation Engine
- **Route:** `/admin/jobs`, `/admin/jobs/[id]`
- **Workflow:**
  1. User creates a Job (`jobCode`, `name`, `clientName`, `clientContact`, `approvedValue`).
  2. Upload an Excel estimation file or manually input line items.
  3. The parser extracts cost items, assigning them to categories (`JobCostCategory`) and item lines (`JobCostItem`).
  4. Original estimated costs are stored immutably as baseline costs (`originalEstimatedJobCost`).
  5. The job transitions across statuses:
     `DRAFT` $\rightarrow$ `SUBMITTED` $\rightarrow$ `IN_REVIEW` $\rightarrow$ `APPROVED` $\rightarrow$ `IN_PROGRESS` $\rightarrow$ `COMPLETED` (or `REJECTED` / `CANCELLED`).
  6. File attachments (drawings, site photos, signed approvals) upload directly to the Supabase `erp-documents` bucket.

---

### 3.3 Supplier Management & Vendor Directory
- **Route:** `/admin/suppliers`, `/admin/suppliers/[id]`
- **Features:**
  - Complete vendor profiling: Company name, business registration number, primary trade/category, contact person, phone, email, physical address, and bank settlement details.
  - Default payment terms configuration: `Cash`, `Net 7`, `Net 15`, `Net 30`, `Net 45`, `Net 60`, `Net 90`, or `Custom`.
  - Dynamic Vendor Ledger: Automatically aggregates all historical invoices, payments made, and current outstanding liability.

---

### 3.4 Purchase Order (PO) Management
- **Route:** `/admin/purchase-orders`, `/admin/purchase-orders/create`, `/admin/purchase-orders/[id]`
- **Workflow & Rules:**
  - **Automated Sequential Numbering:** Formatted via system rules (e.g., `REF-PO-{DEPT}-{YYMM}-{0001}`). Backed by a relational sequence lock (`PurchaseOrderNumberSequence`) ensuring concurrency safety without duplicate numbers.
  - **Two-Sheet Printable PO:**
    - **Sheet 1:** PO Header, Supplier details, Job allocation, Itemized table with quantities, unit rates, and totals.
    - **Sheet 2:** Commercial Terms, Quality requirements, Delivery deadlines, and multi-tier signature sign-offs (Prepared by, Checked by, Authorized by).
  - **Departmental Cost Allocation:** Multi-department distribution percentages (`PurchaseOrderDepartmentAllocation`).
  - **Status Transitions:** `DRAFT` $\rightarrow$ `PENDING` / `UNDER_REVIEW` $\rightarrow$ `APPROVED` $\rightarrow$ `ISSUED` (or `REJECTED` / `CANCELLED`).
  - **PO Trace Component Locking (`PoComponentLock`):** When a Purchase Order containing quotation-linked `JobCostItem` lines enters `PENDING` or `UNDER_REVIEW`, the system acquires exclusive database locks (`PoComponentLock` with unique `jobCostItemId` and PostgreSQL `FOR UPDATE` concurrency guards). Locked components appear disabled (`Pending PO Trace (<PO Number>)`) to all users and block duplicate concurrent submissions with HTTP `409 Conflict`. As soon as the PO is `APPROVED`, `REJECTED`, `CANCELLED`, returned to `DRAFT`, or soft-deleted, locks release automatically (`Available Again` indicator) while preserving all PO and audit records (`COMPONENT_LOCKED` / `COMPONENT_RELEASED`).
  - **Accounting Isolation:** POs represent commercial agreements, **not** realized expenses. PO values are tracked as commitments and never inflate actual job costs on the P&L statement until a Supplier Invoice arrives.

---

### 3.5 Supplier Invoice Management
- **Route:** `/admin/invoices`, `/admin/invoices/[id]`
- **Workflow & Budget Validation:**
  - Invoices are created against a specific `Job` and `Supplier`.
  - Line items can be directly linked to specific original Job Cost Items (`jobCostItemId`).
  - The system validates remaining item budgets in real time:
    $$\text{Remaining Budget} = \text{Original Job Cost Item Budget} - \sum \text{Previously Invoiced Amounts}$$
  - Multiple supplier invoices can be linked to a single job.
  - Payment tracking fields: `totalAmount`, `paidAmount`, `outstandingBalance`, and status (`PENDING`, `PARTIALLY_PAID`, `PAID`, `OVERDUE`, `CANCELLED`).
  - Scanned PDF/image invoices are stored in the Supabase `supplier-invoices` bucket.

---

### 3.6 Supplier Payments & Accounts Payable Aging
- **Route:** `/admin/supplier-payments`, `/admin/supplier-payments/settings`
- **Features:**
  - **Automatic Due Date Derivation:** `dueDate = invoiceDate + supplierPaymentTermDays`. Can be manually overridden with authorized permissions.
  - **Aging Badges & Countdown:**
    - `Due in X days` (Green/Amber countdown badge)
    - `Due Today` (Urgent Amber indicator)
    - `Overdue by X days` (Red warning indicator)
  - **Partial & Full Settlement:** Supports partial payments, recording reference number, payment method (Bank Transfer, Cheque, Cash), and payment receipt upload (`supplier-payments` bucket).
  - **Audited Reversals:** Accidental or returned payments can be reversed with a mandatory audit reason. Reversal restores the invoice's outstanding balance in a single database transaction.
  - **Automated Payment Reminders:** A cron job (`/api/cron/payment-reminders`) sends email digests and creates in-app notifications at configurable thresholds (e.g., 7 days before, 3 days before, on due date, and when overdue).

---

### 3.7 Job Cost vs Actual Cost & Additional Expenses
- **Route:** Embedded in Job Details (`/admin/jobs/[id]`) and Profit & Loss.
- **Granular Comparison Table:**
  - Lists every original quotation item side-by-side with linked supplier invoice items.
  - Computes item-level variances:
    - **Cost Saving:** Item Invoiced < Item Original Budget.
    - **Cost Overrun:** Item Invoiced > Item Original Budget.
  - Unlinked supplier invoice items are flagged clearly as unbudgeted costs.
- **Additional Job Expenses (`JobAdditionalExpense`):**
  - Handles operational site costs: Transport, Delivery, Labour, Fuel, Accommodation, Equipment Rental, Permits, Miscellaneous.
  - Every expense record captures: Date, Category, Amount, Description, Payee, and Payment Reference.
  - **Double-Counting Protection:** `linkedSupplierInvoiceId` guarantees that expenses already captured under a supplier invoice are never counted twice.

---

### 3.8 Profit & Loss Analysis & Financial Reporting
- **Route:** `/admin/profit-loss`
- **Features:**
  - Server-side filtered P&L report across any date range, client, job, or creator.
  - Executive Financial Summary: Total Approved Value, Total Original Budget, Total Actual Expenses, Realized Gross Profit, Average Margin.
  - Margin Classification:
    - **High Margin:** $\ge 30\%$
    - **Healthy Margin:** $15\% - 30\%$
    - **Low Margin:** $0\% - 15\%$
    - **Over Budget:** $< 0\%$ (Unprofitable)
    - **N/A:** Job has zero or negative approved revenue.
  - **Multi-Sheet Excel Export:** Downloadable via `/api/reports/profit-loss/export` with formatted summary sheets and detailed line-item breakdowns.
  - **Print / PDF Engine:** Clean, print-optimized stylesheet for executive reviews.

---

### 3.9 Role-Based Access Control (RBAC) & Permissions
- **Route:** `/admin/access-control`
- **Architecture:**
  - **16 System Modules:** `dashboard`, `jobs`, `suppliers`, `purchaseOrders`, `approvals` (Cost Approval), `approvalStages` (Approval Stages & Workflow Templates), `jobApprovals`, `clientPos`, `additionalApprovals`, `supplierInvoices`, `supplierPayments`, `invoices`, `profitLoss`, `ious`, `iouSettlements`, `accessControl`, `auditController`.
  - **3 Core Roles:**
    - `admin`: Unrestricted administrative, financial, configuration, and user management authority.
    - `supervisor`: Operational oversight, job approval, PO creation/approval, invoice validation, team-level visibility.
    - `employee`: Base operational access, quotation uploads, draft job creation, individual-level visibility (`viewOwn`).
  - **Granular User Overrides (`UserPermission`):** Any permission can be explicitly granted or revoked per user, taking precedence over default role policies.
  - **Permission Change Auditing (`PermissionAuditLog`):** Every permission alteration records who changed it, previous state, new state, target user, and timestamp.

---

### 3.10 System Audit Controller
- **Route:** `/admin/audit-controller`
- **Purpose:** Immutable compliance ledger capturing every state change across the system.
- **Data Captured:** User ID, Target Entity (`Job`, `SupplierInvoice`, `PurchaseOrder`, `SupplierPayment`, `Iou`, `IouSettlement`, `User`), Action (`CREATE`, `UPDATE`, `DELETE`, `APPROVE`, `ISSUE`, `REVERSE`), Previous State JSON, New State JSON, IP Address, and User Agent.

---

### 3.11 IOU Management & Employee Advances
- **Routes:** `/admin/ious`, `/admin/ious/[id]`
- **Purpose:** Controlled cash advance workflow linked to eligible approved/active Jobs (`DRAFT -> SUBMITTED -> APPROVED -> ISSUED -> PARTIALLY_SETTLED / AWAITING_REIMBURSEMENT / SETTLED`, plus `REJECTED` / `CANCELLED`).
- **Individual Job Component Selection & Distinct Advance Lifecycle Values:** Selecting an Approved Job automatically loads its existing `JobCostCategory` and `JobCostItem` quotation lines (`/api/ious/meta?jobId=...`), retrieving each component's original amount (`JobCostItem.totalCost`). By default, employees request the exact full component amount (editable only when authorized via `ious:overrideAdvanceAmount`), persisted in `IouRequestedComponent` alongside `approvedAmount` and component-level `issuedAmount`. `amountRequested`, `amountApproved`, and `amountIssued` are preserved as distinct audit values (`ISSUE` may issue a lower fund than approved/requested without altering the quotation or requested baseline; issuing above requires `ious:overrideAdvanceAmount` + mandatory `advanceOverrideReason`).
- **Segregation of Duties:** Non-admin creators/requesters cannot approve or reject their own IOUs.
- **Cash Returns & Reimbursements:** Supports partial/full cash returns (`IouReturn`, numbered `IOU-RET-YYYY-XXXX`), legacy IOU excess reimbursements (`IouReimbursement`, numbered `IOU-RMB-YYYY-XXXX`), and settlement-level employee personal contribution repayments (`EmployeeReimbursementPayment`, numbered `ERMB-YYYY-XXXX`) with concurrency-safe `FOR UPDATE` row locking during financial recalculation.

---

### 3.12 IOU Settlement & Expense Recognition
- **Routes:** `/admin/iou-settlements`, `/admin/iou-settlements/create`, `/admin/iou-settlements/[id]`, `/admin/iou-settlements/[id]/edit`
- **Purpose:** Records staged or final actual expenses against an issued IOU (`DRAFT -> SUBMITTED -> APPROVED / REJECTED / CANCELLED`).
- **Dual Expense Line Classification:**
  1. **Existing Budgeted Component:** Links to a `JobCostItem` from the Job's quotation without mutating the immutable baseline cost, displaying prior Supplier Invoice and approved IOU spend on that item.
  2. **New / Unbudgeted Component (`isUnbudgeted = true`):** Captures unexpected job purchases without fabricating or altering `JobCostItem` quotation rows.
- **Automatic Read-Only Reimbursement Calculation (Using Actual Fund Issued):** The Settlement form displays Job Number, Job Name, Component Name, `Original Component Amount`, `Requested IOU Amount`, `Approved IOU Amount`, and `Actual Fund Issued` (`IouRequestedComponent.issuedAmount` or proportional `Iou.amountIssued`), and automatically computes read-only `Employee Personal Contribution` and `Employee Reimbursement Payable` as `MAX(0, Actual Settlement Expense - Actual Fund Issued)` immediately as the employee enters `Actual Settlement Expense` (no manual reimbursement selection or editable reimbursement input). When positive, the form highlights `Company Must Pay Employee – LKR <amount>`; when `Actual < Actual Fund Issued`, reimbursement is `LKR 0.00` and `Unused Company Fund` flows into the existing `IouReturn` refund workflow. `computeComponentAutoReimbursement` and `resolveSettlementLineApprovedBaselinesTx` enforce `Decimal.js` 2dp calculations strictly against `Actual Fund Issued` (never Original Component Amount or Requested Amount). Any still-`PENDING` `AdditionalCostApproval` overrun on that settlement is automatically finalized alongside final settlement approval (`syncAutoEmployeeReimbursementsOnSettlementApprovalTx`) unless already explicitly decided (`REJECTED` / `PARTIALLY_APPROVED`). Editing or cancelling an approved settlement clears unpaid pending reimbursements and blocks if active reimbursement payments exist.
- **Attachments:** Bills and receipts are server-validated by binary magic bytes (`PDF`, `JPG/JPEG`, `PNG`, `WebP`, `DOC/DOCX` up to 15 MB) and stored in the private `iou-settlements` Supabase Storage bucket, accessible only via authenticated API routes with automatic orphan cleanup on DB failure.

---

### 3.13 Client PO Management
- **Routes:** `/admin/client-pos`, `/admin/client-pos/[id]`
- **Purpose:** Manages Customer Purchase Orders issued by clients to the company for Approved/Active Jobs (`ACTIVE`, `EXPIRING_SOON`, `EXPIRED`, `CANCELLED` derived dynamically in `Asia/Colombo` timezone), strictly separate from Supplier Purchase Orders and Job Quotation Revenue.
- **Attachments:** Private `client-pos` Supabase bucket downloaded/previewed via authenticated signed URLs (`/api/client-pos/[id]/document`).

---

### 3.14 Additional Cost Overrun Approvals
- **Routes:** `/admin/additional-approvals`, `/admin/additional-approvals/[id]`
- **Purpose:** Evaluates IOU settlement lines on submission against component-wise approved IOU allocations (`IouRequestedComponent`), generating `AdditionalCostApproval` overrun requests with `APPROVE`, `PARTIAL_APPROVE`, `REJECT`, and `CANCEL` decisions and strict self-approval segregation. Integrated into Centralized Dynamic Approval Stages for optional multi-stage routing.

---

### 3.15 Dynamic Approval Stages & Approval Template Management
- **Routes:** `/admin/approval-stages`, `/admin/approvals?tab=workflows`, `/admin/approval-workflows/[id]` (plus legacy `/admin/job-approval-settings` redirect)
- **Main Capabilities:**
  - **Unlimited Dynamic Stage Configuration:** No hardcoded stage cap (supports `1..25+` configurable stages per template, custom stage names/descriptions, stage activation, and move-up/down reordering).
  - **Cross-Module Policy Matrix:** Centralized control over `jobs` (`JOB_APPROVAL`), `purchaseOrders` (`PO_APPROVAL`), `additionalApprovals` (`ADDITIONAL_COST_APPROVAL`), `ious` (`IOU_APPROVAL`), `iouSettlements` (`IOU_SETTLEMENT_APPROVAL`), `supplierInvoices` (`SUPPLIER_INVOICE_APPROVAL`), and `supplierPayments` (`SUPPLIER_PAYMENT_APPROVAL`) with toggleable `requireApproval` and `isActive` controls.
  - **Multi-Approver Stage Rules:** Per-stage `ANY_ONE` (any single assigned approver advances the stage) or `ALL_REQUIRED` (every assigned approver must explicitly approve before advancing), backed by searchable active ERP user pickers.
  - **Immutable Runtime Snapshots:** Starting/submitting a workflow (`startApprovalWorkflowTx`) captures immutable copies of templates, stage names, order, rules, and approvers (`ApprovalWorkflow`, `ApprovalWorkflowStage`, `ApprovalWorkflowApprover`). Future template edits affect new workflows only.
  - **Strict Sequential Progression & Authorization:** Uses PostgreSQL `SELECT ... FOR UPDATE` row locking (`executeApprovalWorkflowActionTx`). Only the active `PENDING` stage can be decided, out-of-order requests return `422`, and only users explicitly assigned to that stage can approve or reject (`403` for unassigned users regardless of Admin/Supervisor role). Rejections mark remaining `WAITING` stages `SUPERSEDED`, preserve full `ApprovalActionHistory`, and support new cycle resubmission.
  - **Deduplicated Notifications & Centralized Queue:** Dispatches idempotent `Notification` alerts (`category: "APPROVAL_WORKFLOW"`, `dedupKey`) on stage activation, completion, rejection, and finalization, and renders inline stage trackers on Job Details, PO Details, IOU Details, IOU Settlement Details, Additional Approval Details, and the Approval Center queue.

---

### 3.16 Employee Reimbursements & Automatic Personal Money Tracking
- **Route:** `/admin/employee-reimbursements`
- **Purpose:** Dedicated Finance workspace and settlement-level payable panel (`Employee Reimbursement Payable`) backed by the `EmployeeReimbursement` (`employee_reimbursements`) relational ledger, automatically generated upon final `APPROVED` IOU Settlements when `Actual Settlement Expense > Actual Fund Issued`.
- **Capabilities:**
  - **Automatic Creation Strictly Upon Final Approval:** Neither `DRAFT`, `SUBMITTED`, intermediate workflow stages, nor `REJECTED` settlements create `EmployeeReimbursement` records (`ERB-YYYY-XXXX`). Only final `APPROVED` status triggers `syncAutoEmployeeReimbursementsOnSettlementApprovalTx` inside the Prisma approval transaction (across both `/api/iou-settlements/[id]/workflow` and `/api/approval-workflows/[id]/action`). If actual expense is equal to or lower than the actual fund issued (`Actual <= Actual Fund Issued`), no positive reimbursement record is created; any unused company fund remains tracked on the IOU (`remainingBalance`) for return via `IouReturn`.
  - **Concurrency & Duplicate Prevention:** Acquires row-level PostgreSQL locks (`SELECT ... FOR UPDATE`) and enforces a database `@unique` constraint on `settlementExpenseItemId` so repeated or concurrent settlement approval calls never create duplicate reimbursement records.
  - **Complete Record Metadata & Employee-Wise Views:** Stores and displays Employee Name & ID (`EMP-XXXXXX`), Job Number & Name, Component Name, `Original Component Amount`, `Requested IOU Amount`, `Approved IOU Amount`, `Actual Fund Issued`, `Actual Settlement Expense`, `Employee Personal Contribution`, `Reimbursement Payable Amount`, `Paid Amount`, `Outstanding Balance`, IOU Settlement Reference, `Settlement Approval Date`, `Created Date`, `PaymentStatus` (`PENDING`, `PARTIALLY_PAID`, `PAID`), and interactive per-record Payment History modals.
  - Supports employee-wise filtering & summary pills, search by employee/component/ERB/IOU/settlement/job, status/job/date filters, partial & full reimbursement payments (`EmployeeReimbursementPayment`, numbered `ERMB-YYYY-XXXX`) with overpayment guards (`FOR UPDATE`), receipt upload/download in `iou-settlements`, mandatory-reason audited payment reversals, `AuditLog` + `IouSettlementAuditLog` trails, `IOU_REIMBURSEMENT` notifications, and Excel/print exports.
- **RBAC Enforcement:** Governed by `iouSettlements:recordPersonalContribution`, `iouSettlements:viewReimbursements`, `iouSettlements:recordReimbursement`, and `iouSettlements:reverseReimbursement` (alongside `viewOwn` / `viewTeam` / `viewAll` visibility filtering).

---

### 3.17 Centralized Company Branding (PDF & Excel Documents)
- **Centralized Helper:** `src/lib/company-info.ts` (`COMPANY_NAME = "Reflect Total Solutions (Pvt) Ltd"`, `COMPANY_ADDRESS = "803, ONE GALLE FACE TOWER, COLOMBO 01"`) and `<CompanyPrintHeader />` (`src/components/admin/ui/company-print-header.tsx`).
- **Document Coverage:** Renders the exact corporate address `803, ONE GALLE FACE TOWER, COLOMBO 01` consistently across all print/PDF templates and Excel/CSV exports: Purchase Orders (preview, print popup, Excel workbook, CSV), Client Invoices, Supplier Invoices, Supplier Payment Reports & History, Job Details & Quotation Costing Excel exports, Profit & Loss reports/workbooks, IOU Requests (print/Excel/CSV), IOU Settlements (print/Excel/CSV), and Employee Reimbursements (print/Excel).

---

## 4. Financial Invariants & Core Accounting Logic

```
Approved Job Revenue (Quotation Value)
  │
  ├─► LESS: Total Actual Cost
  │     ├── Actual Supplier Invoices (Active, non-cancelled)
  │     ├── Job Additional Expenses (Transport, Labour, Fuel, etc.)
  │     └── Approved IOU Settlement Expenses (Budgeted & Unbudgeted)
  │
  └─► EQUALS: Realized Gross Profit
        │
        └─► Profit Margin (%) = (Realized Gross Profit / Approved Revenue) * 100
```

### 4.1 Formula Reference

All calculations are computed using `Decimal.js` with exact 2-decimal financial rounding (`ROUND_HALF_UP`):

$$\text{Original Cost} = \sum_{i \in \text{JobCostItems}} \text{Item}_i.\text{totalCost}$$

$$\text{Actual Supplier Cost} = \sum_{j \in \text{ActiveInvoices}} \text{Invoice}_j.\text{totalAmount}$$

$$\text{Additional Expenses} = \sum_{k \in \text{ActiveExpenses}} \text{Expense}_k.\text{amount} \quad (\text{where } \text{linkedInvoiceId} = \text{null})$$

$$\text{Approved IOU Settlement Expenses} = \sum_{m \in \text{ActiveItems of APPROVED IouSettlements}} \text{Item}_m.\text{amount}$$

$$\text{Total Actual Cost} = \text{Actual Supplier Cost} + \text{Additional Expenses} + \text{Approved IOU Settlement Expenses}$$

$$\text{Cost Difference} = \text{Original Cost} - \text{Actual Supplier Cost}$$

$$\text{Cost Saving} = \max(\text{Cost Difference}, 0)$$

$$\text{Cost Overrun} = \max(-\text{Cost Difference}, 0) = \max(\text{Actual Supplier Cost} - \text{Original Cost}, 0)$$

$$\text{Gross Profit} = \text{Approved Job Revenue} - \text{Total Actual Cost}$$

$$\text{Profit Margin (\%)} = \begin{cases} \left( \frac{\text{Gross Profit}}{\text{Approved Job Revenue}} \right) \times 100 & \text{if } \text{Approved Job Revenue} > 0 \\ \text{null (N/A)} & \text{if } \text{Approved Job Revenue} \le 0 \end{cases}$$

---

### 4.2 Separation of Procurement Commitments vs Realized Costs

> [!IMPORTANT]
> **Purchase Orders are excluded from P&L expenses.**
> A Purchase Order is a legally binding commitment to procure goods/services at an agreed rate. It does **not** constitute an incurred expense in accounting terms until the vendor delivers the goods and issues a commercial **Supplier Invoice**. Adding PO values to P&L would double-count expenses once invoices are registered.

---

### 4.3 Accounts Payable Settlement vs Incurred Project Expense

> [!NOTE]
> **Supplier Payments affect cash flow and AP liabilities, NOT job expense.**
> When a Supplier Payment of \$5,000 is paid towards a \$10,000 invoice:
> - Project Actual Invoiced Cost remains \$10,000.
> - Job Realized Gross Profit is **unaffected**.
> - Accounts Payable reduces by \$5,000, and Cash/Bank reduces by \$5,000.
> - The invoice's `outstandingBalance` drops from \$10,000 to \$5,000.

---

### 4.4 Prevention of Double-Counting

> [!CAUTION]
> **Cost Saving is NEVER added to Gross Profit.**
> A common accounting mistake is adding Cost Savings to Revenue or Gross Profit. A cost saving simply means actual expenditure was lower than the internal ceiling estimate; it does not produce additional external cash. Gross Profit is strictly calculated as:
> $$\text{Gross Profit} = \text{Revenue} - \text{Actual Expenses}$$
> 
> Furthermore, operational expenses recorded under `JobAdditionalExpense` must check:
> `linkedSupplierInvoiceId === null`
> This prevents an item already claimed on an invoice from being added again as a direct job expense.

> [!IMPORTANT]
> **IOU Accounting Rules (No Double-Counting):**
> - An IOU Advance (`Iou.amountRequested`, `amountApproved`, `amountIssued`) is a temporary advance to an employee and is **NEVER** a Job expense.
> - Only `IouSettlementExpenseItem` rows (`status = ACTIVE`) belonging to an **`APPROVED`** `IouSettlement` contribute to **Total Actual Cost** and **Profit & Loss**. Draft, Submitted, Rejected, or Cancelled settlements do **NOT** affect Job P&L.
> - Cash returns (`IouReturn`) reduce `remainingBalance` only; they are never negative Job expenses.
> - Employee reimbursements (`IouReimbursement` and settlement-level `EmployeeReimbursementPayment`) settle employee-funded or excess expenses (`EmployeeReimbursementPayable = EmployeePersonalContribution - ReimbursementPaidAmount`) and are **never** counted as a second Job expense — actual expenses enter Job P&L solely through active items of `APPROVED` settlements.
> - Unused Company Advance (`UnusedCompanyAdvance = max(0, AmountIssued - CompanyAdvanceUtilized)`) tracks advance cash returned or still held by the employee independently from personal contribution.
> - Budgeted IOU items link to `JobCostItem` without mutating the immutable original quotation cost (`totalCost`); unbudgeted items (`isUnbudgeted = true`, `jobCostItemId = null`) track additional job costs separately.

---

## 5. Database Architecture & Data Models

### 5.1 Entity Relationship Overview

```mermaid
erDiagram
    User ||--o{ UserRole : has
    Role ||--o{ UserRole : assigned_to
    Role ||--o{ RolePermission : defines
    Permission ||--o{ RolePermission : granted_in
    User ||--o{ UserPermission : custom_override
    User ||--o{ PermissionAuditLog : audit_target
    User ||--o{ Job : creates
    User ||--o{ PurchaseOrder : creates

    Job ||--o{ JobCostCategory : contains
    JobCostCategory ||--o{ JobCostItem : contains
    Job ||--o{ JobDocument : attaches
    Job ||--o{ JobApproval : undergoes
    Job ||--o{ SupplierInvoice : incurs
    Job ||--o{ PurchaseOrder : orders
    Job ||--o{ JobAdditionalExpense : logs

    Supplier ||--o{ SupplierInvoice : bills
    Supplier ||--o{ PurchaseOrder : contracted_in

    SupplierInvoice ||--o{ SupplierInvoiceItem : itemizes
    SupplierInvoice ||--o{ SupplierInvoiceAttachment : files
    SupplierInvoice ||--o{ SupplierPayment : settles
    SupplierInvoice ||--o{ SupplierInvoiceAuditLog : logs

    JobCostItem ||--o{ SupplierInvoiceItem : links_to
    PurchaseOrder ||--o{ PurchaseOrderItem : itemizes
    PurchaseOrder ||--o{ PurchaseOrderDepartmentAllocation : allocates
    PurchaseOrder ||--o{ PurchaseOrderAttachment : files
    PurchaseOrder ||--o{ PurchaseOrderApprovalHistory : tracks

    SupplierPayment ||--o{ SupplierPaymentAuditLog : audits
    JobAdditionalExpense ||--o{ JobAdditionalExpenseAuditLog : audits

    Job ||--o{ Iou : advances
    Job ||--o{ IouRequestedComponent : scopes_components
    Job ||--o{ IouSettlement : expenses
    Iou ||--o{ IouRequestedComponent : requests_components
    Iou ||--o{ IouApprovalHistory : tracks
    Iou ||--o{ IouAuditLog : audits
    Iou ||--o{ IouSettlement : settled_by
    Iou ||--o{ IouReturn : refunded_by
    Iou ||--o{ IouReimbursement : reimbursed_by
    JobCostCategory ||--o{ IouRequestedComponent : categorizes_iou_req
    JobCostItem ||--o{ IouRequestedComponent : requested_in_iou
    IouSettlement ||--o{ IouSettlementExpenseItem : itemizes
    IouSettlement ||--o{ IouSettlementAttachment : attaches
    IouSettlement ||--o{ IouSettlementAuditLog : audits
    JobCostItem ||--o{ IouSettlementExpenseItem : settles_budgeted
    IouSettlementExpenseItem ||--o{ IouSettlementAttachment : line_receipts
    JobCostItem ||--o| PoComponentLock : locked_by_po_trace
    PurchaseOrder ||--o{ PoComponentLock : holds_locks
    IouSettlement ||--o{ EmployeeReimbursement : generates_reimbursements
    EmployeeReimbursement ||--o{ EmployeeReimbursementPayment : settles_item_reimbursement
    IouSettlement ||--o{ EmployeeReimbursementPayment : reimburses_personal_spend
    User ||--o{ EmployeeReimbursementPayment : receives_reimbursement
```

---

### 5.2 Model Dictionary (53 Tables)

| Model Name | Table Name | Purpose | Key Relations |
|---|---|---|---|
| `Role` | `roles` | System roles (`admin`, `supervisor`, `employee`) | `UserRole`, `RolePermission` |
| `Permission` | `permissions` | Granular action-resource pairs (e.g. `jobs:create`) | `RolePermission`, `UserPermission` |
| `UserRole` | `user_roles` | Composite junction linking users to roles | `User`, `Role` |
| `RolePermission` | `role_permissions` | Default permission assignments per role | `Role`, `Permission` |
| `UserPermission` | `user_permissions` | Individual user permission overrides | `User`, `Permission` |
| `PermissionAuditLog` | `permission_audit_logs` | Immutable audit log of permission changes | `targetUser`, `changedBy` |
| `User` | `users` | User accounts, credentials, contact, department | `supervisor`, `roles`, `jobs`, `auditLogs` |
| `Supplier` | `suppliers` | Vendor directory, credit terms, bank accounts | `invoices`, `purchaseOrders` |
| `LoginAttempt` | `login_attempts` | Rate limiting and IP tracking for logins | `User` |
| `RevokedToken` | `revoked_tokens` | Blacklist for logged-out JWT tokens | `User` |
| `AuditLog` | `audit_logs` | System-wide entity modification logs | `User` |
| `Job` | `jobs` | Core projects, client details, approved value | `categories`, `invoices`, `pos`, `expenses` |
| `JobCostCategory` | `job_cost_categories` | Quotation cost groupings (e.g., Materials) | `Job`, `items` |
| `JobCostItem` | `job_cost_items` | Individual quotation estimated cost lines | `JobCostCategory`, `invoiceItems` |
| `JobCostSummary` | `job_cost_summaries` | Precomputed rollups for rapid querying | `Job` |
| `JobDocument` | `job_documents` | File attachments stored in Supabase | `Job`, `uploadedBy` |
| `JobUploadLog` | `job_upload_logs` | History of parsed quotation Excel sheets | `Job`, `uploadedBy` |
| `JobApproval` | `job_approvals` | Multi-stage review and sign-off records | `Job`, `reviewer` |
| `Invoice` | `invoices` | Customer-facing billings / revisions | `Job`, `revisions` |
| `InvoiceRevision` | `invoice_revisions` | Revision snapshots of client invoices | `Invoice` |
| `SupplierInvoice` | `supplier_invoices` | Invoices received from vendors | `Job`, `Supplier`, `items`, `payments` |
| `SupplierInvoiceItem` | `supplier_invoice_items` | Invoiced line items linked to JobCostItems | `SupplierInvoice`, `JobCostItem` |
| `SupplierInvoiceAttachment` | `supplier_invoice_attachments` | Scanned vendor invoice documents | `SupplierInvoice` |
| `SupplierInvoiceAuditLog` | `supplier_invoice_audit_logs` | Change logs for supplier invoices | `SupplierInvoice`, `actor` |
| `Department` | `departments` | Organizational cost centers for PO allocations | `poAllocations` |
| `PurchaseOrderSettings` | `purchase_order_settings` | Global prefix, sequence padding, T&C defaults | Singleton record |
| `PurchaseOrderNumberSequence` | `purchase_order_number_sequences` | Atomic sequence generator for PO numbers | Department / Period |
| `PurchaseOrder` | `purchase_orders` | Procurement POs with two-sheet export data | `Supplier`, `Job`, `items`, `allocations` |
| `PurchaseOrderItem` | `purchase_order_items` | Itemized goods/services on POs | `PurchaseOrder` |
| `PurchaseOrderDepartmentAllocation`| `po_department_allocations` | Departmental cost splits for POs | `PurchaseOrder`, `Department` |
| `PurchaseOrderAttachment` | `po_attachments` | Signed vendor acknowledgments, quotes | `PurchaseOrder` |
| `PurchaseOrderApprovalHistory` | `po_approval_history` | Step-by-step PO sign-off audit records | `PurchaseOrder`, `actor` |
| `PurchaseOrderAuditLog` | `po_audit_logs` | Field-level modification history for POs | `PurchaseOrder`, `actor` |
| `SupplierPayment` | `supplier_payments` | Accounts payable cash settlements | `SupplierInvoice`, `audits` |
| `SupplierPaymentAuditLog` | `supplier_payment_audit_logs` | Payment creation, reversal, and notes logs | `SupplierPayment`, `actor` |
| `SupplierPaymentSettings` | `supplier_payment_settings` | Notification thresholds and grace periods | Singleton record |
| `Notification` | `notifications` | System and payment reminder notification center | `User` |
| `JobAdditionalExpense` | `job_additional_expenses` | Direct site expenses (transport, fuel, labour) | `Job`, `audits` |
| `JobAdditionalExpenseAuditLog` | `job_additional_expense_audit_logs` | Audit trail for job expense modifications | `JobAdditionalExpense`, `actor` |
| `IouNumberSequence` | `iou_number_sequences` | Atomic yearly sequences for `IOU`, `IOU-SET`, `IOU-RET`, `IOU-RMB`, `ERB`, `ERMB` | Series key (`prefix-YYYY`) |
| `Iou` | `ious` | Employee job cash advances and live balance rollups | `Job`, `requestedBy`, `requestedComponents`, `settlements`, `returns`, `reimbursements` |
| `IouRequestedComponent` | `iou_requested_components` | Relational join linking an IOU Request to individual `JobCostCategory` & `JobCostItem` components with `estimatedTotalCost`, `requestedAmount`, `approvedAmount`, and `issuedAmount` | `Iou`, `Job`, `JobCostCategory`, `JobCostItem` |
| `IouApprovalHistory` | `iou_approval_history` | Step-by-step workflow transition log for IOUs | `Iou`, `user` |
| `IouAuditLog` | `iou_audit_logs` | Immutable JSON change audit trail for IOUs | `Iou`, `user` |
| `IouSettlement` | `iou_settlements` | Staged or full expense settlement headers against issued IOUs | `Iou`, `Job`, `employee`, `items`, `attachments` |
| `IouSettlementExpenseItem` | `iou_settlement_expense_items` | Budgeted (`JobCostItem`) & unbudgeted actual spend lines | `IouSettlement`, `Job`, `JobCostItem` |
| `IouSettlementAttachment` | `iou_settlement_attachments` | Private bill/receipt metadata & SHA-256 hashes (Supabase `iou-settlements`) | `IouSettlement`, `IouSettlementExpenseItem` |
| `IouReturn` | `iou_returns` | Unspent IOU cash returned by employees (`RECORDED` / `CANCELLED`) | `Iou`, `Job`, `receivedBy` |
| `IouReimbursement` | `iou_reimbursements` | Employee reimbursement records when approved spend exceeds issued advance | `Iou`, `IouSettlement`, `employee` |
| `IouSettlementAuditLog` | `iou_settlement_audit_logs` | Immutable audit log for settlements, approvals, and attachments | `IouSettlement`, `Iou`, `user` |
| `ClientPo` | `client_pos` | Customer Purchase Orders linked to Approved/Active Jobs | `Job`, `auditLogs`, `createdBy` |
| `ClientPoAuditLog` | `client_po_audit_logs` | Immutable audit log for Client PO actions and expiry updates | `ClientPo`, `user` |
| `AdditionalCostApproval` | `additional_cost_approvals` | Overrun authorization requests triggered when IOU settlement exceeds baseline | `Iou`, `IouSettlement`, `Job`, `history` |
| `AdditionalCostApprovalHistory` | `additional_cost_approval_history` | Decision timeline for overrun approvals (`APPROVE`, `PARTIAL_APPROVE`, `REJECT`) | `AdditionalCostApproval`, `user` |
| `ApprovalTemplate` | `approval_templates` | Reusable cross-module multi-stage approval workflow templates (`isDefault`, `requireApproval`) | `stages`, `workflows`, `createdBy` |
| `ApprovalTemplateStage` | `approval_template_stages` | Ordered unlimited stage definitions (`stageOrder`, `approvalRule`: `ANY_ONE`/`ALL_REQUIRED`) | `ApprovalTemplate`, `approvers` |
| `ApprovalTemplateStageApprover` | `approval_template_stage_approvers` | Assigned active ERP users authorized to review a template stage | `ApprovalTemplateStage`, `User` |
| `ApprovalWorkflow` | `approval_workflows` | Immutable runtime workflow instance per record/cycle (`WF-YYYY-XXXX`) | `ApprovalTemplate`, `stages`, `histories`, `notifications` |
| `ApprovalWorkflowStage` | `approval_workflow_stages` | Runtime snapshot of each sequential stage (`WAITING`, `PENDING`, `APPROVED`, `REJECTED`, `SUPERSEDED`) | `ApprovalWorkflow`, `approvers` |
| `ApprovalWorkflowApprover` | `approval_workflow_approvers` | Snapshot of assigned stage reviewers and individual approvals/rejections | `ApprovalWorkflowStage`, `User` |
| `ApprovalActionHistory` | `approval_action_histories` | Immutable audit timeline of submissions, stage approvals, comments, and rejections | `ApprovalWorkflow`, `actorUser` |
| `PoComponentLock` | `po_component_locks` | Exclusive active lock on a `JobCostItem` while a submitted PO Trace (`PENDING`/`UNDER_REVIEW`) awaits approval | `PurchaseOrder`, `JobCostItem`, `Job`, `lockedBy` |
| `EmployeeReimbursement` | `employee_reimbursements` | Auto-generated employee reimbursement records (`ERB-YYYY-XXXX`) created strictly upon final `APPROVED` IOU Settlement (`MAX(0, Actual Settlement Expense - Actual Fund Issued)`), storing original/requested/approved/issued/expense/personal/payable amounts with idempotent unique expense-item link | `IouSettlement`, `IouSettlementExpenseItem`, `Iou`, `IouRequestedComponent`, `Job`, `employee`, `payments` |
| `EmployeeReimbursementPayment` | `employee_reimbursement_payments` | Partial/full repayment records (`ERMB-YYYY-XXXX`) settling employee reimbursements (`EmployeeReimbursement`) on an approved IOU settlement, with receipt metadata and reversal audit fields | `EmployeeReimbursement`, `IouSettlement`, `Iou`, `Job`, `employee`, `paidBy`, `reversedBy` |

---

## 6. Security, Authentication & Session Strategy

### 6.1 Password Security (Argon2id)
All user passwords are encrypted using `argon2id`, the winner of the Password Hashing Competition (PHC), optimized to resist GPU-based cracking:
- **Algorithm:** Argon2id (`argon2.argon2id`)
- **Memory Cost:** 64 MB (`65536` KiB)
- **Time Cost:** 3 iterations
- **Parallelism:** 4 threads
- **Enforcement:** First-time logins must update their initial password (`mustChangePassword: true`).

### 6.2 Stateless JWT Cookie Architecture
- Authentication tokens are generated using the high-performance `jose` library with `HS256`.
- **Payload:** User ID, Email, Role, Session ID, Issued At (`iat`), and Expiration (`exp`).
- **Storage:** Persisted strictly inside an `HttpOnly`, `SameSite=Lax`, `Path=/` cookie named `erp_session`.
- **Security Flags:** Automatically sets `Secure: true` in production HTTPS environments while allowing local HTTP development (`localhost:3100`).
- **Revocation:** Tokens can be invalidated immediately upon user logout or password reset via the `RevokedToken` table.

### 6.3 Brute-Force Rate Limiting
- Login requests are throttled via the `LoginAttempt` table:
  - 5 consecutive failed attempts trigger progressive backoff delays.
  - Accounts with repetitive failed logins are locked out temporarily, requiring administrative unlock or password reset.
  - Mobile virtual keyboards and password autofill mechanisms are supported without triggering unwanted lockout clearing.

### 6.4 Route Guarding & Authorization Middleware
- **Next.js Middleware (`src/middleware.ts`):** Intercepts requests to `/admin/*` and protected `/api/*` endpoints. Verifies JWT authenticity before the request hits the route handler.
- **Granular Server-Side Checks:** Handlers execute `checkSessionPermission(req, module, action)` to verify whether the user's role or individual user override grants permission for that specific action.

---

## 7. API Route Catalog

### Authentication & Users
| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/auth/login` | Validates credentials, checks rate limits, issues `erp_session` cookie |
| `POST` | `/api/auth/logout` | Revokes JWT token, clears session cookie |
| `GET` | `/api/auth/me` | Returns current user profile and authorized module permissions |
| `POST` | `/api/auth/change-password` | Updates password, clears `mustChangePassword` flag |
| `GET/POST`| `/api/users` | List users / Create new employee or supervisor |
| `GET/PUT` | `/api/users/[id]` | Get user profile / Update permissions and department |

### Job Management & Estimations
| Method | Endpoint | Description |
|---|---|---|
| `GET/POST`| `/api/jobs` | Paginated job list with search / Create new job |
| `GET/PUT` | `/api/jobs/[id]` | Job details with cost categories / Update job header |
| `POST` | `/api/upload` | Upload and parse Excel quotation estimates |
| `POST` | `/api/jobs/[id]/additional-expenses` | Add direct operational job expense (transport, fuel) |
| `PUT/DELETE`| `/api/jobs/[id]/additional-expenses/[expId]` | Edit or cancel an operational job expense |

### Suppliers & Procurement
| Method | Endpoint | Description |
|---|---|---|
| `GET/POST`| `/api/suppliers` | List active suppliers / Create new supplier |
| `GET/PUT` | `/api/suppliers/[id]` | Supplier ledger & profile / Update payment terms |
| `GET/POST`| `/api/purchase-orders` | List purchase orders / Create two-sheet PO & acquire `PoComponentLock` on submit |
| `GET` | `/api/purchase-orders/job-cost-items` | List Job cost items with PO remaining budget & live component lock availability |
| `GET/PUT` | `/api/purchase-orders/[id]` | PO details & item lines / Update PO and sync/release component locks |
| `POST` | `/api/purchase-orders/[id]/approve` | Transition PO (`SUBMIT`, `APPROVE`, `REJECT`, `ISSUE`) & manage component locks |
| `GET` | `/api/purchase-orders/[id]/export/excel` | Export two-sheet PO workbook with centralized company address header |

### Invoices & Supplier Payments
| Method | Endpoint | Description |
|---|---|---|
| `GET/POST`| `/api/supplier-invoices` | List invoices with aging / Register new supplier invoice |
| `GET/PUT` | `/api/supplier-invoices/[id]` | Invoice breakdown with job item links / Update invoice |
| `POST` | `/api/supplier-payments` | Record partial or full payment with receipt upload |
| `POST` | `/api/supplier-payments/[id]/reverse` | Reverses a payment with mandatory audit reason |
| `GET/PUT` | `/api/supplier-payments/settings` | Notification thresholds, grace days, email settings |

### Reports & Compliance
| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/reports/profit-loss` | Filtered Profit & Loss dataset with summary aggregates |
| `GET` | `/api/reports/profit-loss/export` | Multi-sheet Excel workbook export of P&L |
| `GET` | `/api/audit` | Query immutable system audit logs |
| `POST` | `/api/cron/payment-reminders` | Scheduled runner for payment reminder emails/alerts |

### IOU Management & IOU Settlement
| Method | Endpoint | Description |
|---|---|---|
| `GET/POST` | `/api/ious` | List IOUs (filtered & paginated) / Create draft or submitted IOU |
| `GET` | `/api/ious/meta` | Eligible Jobs, authorized employees, and (`?jobId=...`) Job cost categories/components |
| `GET` | `/api/ious/eligible` | Issued IOUs eligible for settlement with Job cost components |
| `GET/PATCH/DELETE` | `/api/ious/[id]` | IOU detail with settlements/returns/reimbursements/audit / Update / Soft-delete |
| `POST` | `/api/ious/[id]/workflow` | Transition IOU (`SUBMIT`, `APPROVE`, `REJECT`, `ISSUE`, `CANCEL`, `RETURN_TO_DRAFT`) |
| `POST` | `/api/ious/[id]/returns` | Record cash return of unspent IOU funds |
| `PATCH` | `/api/ious/[id]/returns/[returnId]` | Cancel a recorded IOU cash return with mandatory reason |
| `POST` | `/api/ious/[id]/reimbursements` | Record employee reimbursement for overspent approved settlements |
| `GET/PATCH` | `/api/ious/[id]/reimbursements/[reimbursementId]` | View / Approve / Mark Paid / Cancel reimbursement + download receipt |
| `GET/POST` | `/api/iou-settlements` | List settlements / Create multi-line settlement with multipart receipt uploads |
| `GET/PATCH/DELETE` | `/api/iou-settlements/[id]` | Settlement detail / Update draft or approved-reapproval / Soft-delete |
| `POST` | `/api/iou-settlements/[id]/workflow` | Transition settlement (`SUBMIT`, `APPROVE`, `REJECT`, `CANCEL`, `RETURN_TO_DRAFT`) |
| `POST` | `/api/iou-settlements/[id]/attachments` | Upload additional settlement-level or line-level bills/receipts |
| `GET/DELETE` | `/api/iou-settlements/attachments/[attId]` | Authenticated download / Delete bill attachment from DB + Supabase |
| `GET/POST` | `/api/employee-reimbursements` | Auto-generated `EmployeeReimbursement` register (employee/job/date/status filters & employee-wise summary) / Record partial or full payout (`ERMB-YYYY-XXXX`) against `employeeReimbursementId` or `settlementId` |
| `POST` | `/api/employee-reimbursements/payments/[paymentId]/reverse` | Reverse a recorded reimbursement payment with mandatory audit reason |
| `GET` | `/api/employee-reimbursements/payments/[paymentId]/receipt` | Authenticated signed URL preview/download for reimbursement proof in `iou-settlements` |

### Centralized Approval Stages, Templates & Workflows
| Method | Endpoint | Description |
|---|---|---|
| `GET/POST` | `/api/approval-stages/templates` | List templates, ERP approval operations registry & active users / Create multi-stage template (`1..N` stages) |
| `GET/PATCH/DELETE` | `/api/approval-stages/templates/[id]` | View template / Update future template stages, rules, or `requireApproval` / Safe deactivate or delete |
| `GET/POST` | `/api/approval-workflows` | Centralized workflow dashboard queue (`my-pending`, `my-completed`, `all`, `rejected`, `completed`) / Start workflow |
| `GET` | `/api/approval-workflows/[id]` | Full workflow details with ordered stage snapshots, approvers & action history |
| `POST` | `/api/approval-workflows/[id]/action` | Transactional `APPROVE`, `REJECT`, or `COMMENT` with `FOR UPDATE` locking & business record status sync |
| `GET/POST` | `/api/jobs/[id]/approval` | Multi-stage job quotation `APPROVE` / `REJECT` / `MOVE_TO_PENDING` (`RESUBMIT`) and approval history |
| `POST` | `/api/purchase-orders/[id]/approval` | Multi-stage PO `SUBMIT`, `APPROVE`, `REJECT`, `ISSUE`, `RETURN_TO_DRAFT`, `CANCEL` (aliased at `/approve`) |
| `GET/POST` | `/api/additional-approvals/[id]` & `/decision` | View overrun approval details / Multi-stage decision (`APPROVE`, `PARTIAL_APPROVE`, `REJECT`, `CANCEL`) |
| `GET/POST` | `/api/client-pos` & `/api/client-pos/[id]/document` | Manage Client Purchase Orders & stream private Client PO documents via signed URLs |

---

## 8. Environment Configuration & Variables Guide

Create a `.env` file in the project root by copying `.env.example`:

```bash
cp .env.example .env
```

| Variable Name | Required | Default / Example | Purpose |
|---|---|---|---|
| `DATABASE_URL` | **Yes** | `postgresql://postgres:pass@localhost:5432/Erp?schema=public` | Active PostgreSQL connection string used by Prisma at runtime and CLI migrations (switch local/Neon by commenting/uncommenting `DATABASE_URL`) |
| `JWT_SECRET` | **Yes** | 64-byte random hex string | Cryptographic key used by Jose to sign and verify session JWTs |
| `ADMIN_EMAIL` | **Yes** | `admin@reflecterp.com` | Default super-admin email seeded on initial setup |
| `ADMIN_INITIAL_PASSWORD` | **Yes** | `ChangeMe@123!` | Initial password assigned to the seeded super-admin account |
| `NODE_ENV` | **Yes** | `development` / `production` | Node environment indicator |
| `NEXT_PUBLIC_APP_URL` | **Yes** | `http://localhost:3100` / `https://erp.reflectsolutions.lk` | Root domain URL used for absolute redirects and email link generation |
| `NEXT_PUBLIC_SUPABASE_URL` | **Yes** | `https://xyzcompany.supabase.co` | Supabase Cloud project endpoint |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | **Yes** | `eyJhbGciOi...` | Public client key for client-side uploads (if enabled) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Yes** | `eyJhbGciOi...` | Privileged service key used on the server to upload and manage documents |
| `SUPABASE_STORAGE_BUCKET` | Optional | `erp-documents` | Default bucket fallback |
| `RESEND_API_KEY` | Optional | `re_123456789...` | API key for Resend transactional email dispatch |
| `RESEND_FROM_EMAIL` | Optional | `finance@reflectsolutions.lk` | Verified sender address for payment reminder emails |

> [!TIP]
> **Generate a secure JWT Secret:**
> ```bash
> node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
> ```

---

## 9. Installation, Database Setup & Local Development

### Prerequisites
- **Node.js:** `v20.x` or `v22.x` (LTS recommended)
- **Package Manager:** `npm` (v10+)
- **Git**

### Step-by-Step Setup

1. **Clone the repository:**
   ```bash
   git clone https://github.com/Reflect-Total-Solutions/erp.git
   cd erp
   ```

2. **Install project dependencies:**
   ```bash
   npm install
   ```

3. **Configure Environment Variables:**
   Copy `.env.example` to `.env` and fill in your Neon PostgreSQL and Supabase credentials.

4. **Initialize Supabase Storage Buckets:**
   Ensure the following storage buckets exist in your Supabase dashboard (set to **Private** or protected access):
   - `erp-documents`
   - `supplier-invoices`
   - `purchase-orders`
   - `supplier-payments`
   - `job-additional-expenses`
   - `iou-settlements` *(Required **Private** bucket for IOU settlement bills, receipts, and reimbursement proofs)*

5. **Synchronize Database Schema:**
   Apply the Prisma schema to your PostgreSQL database:
   ```bash
   npx prisma db push
   ```
   *(Or for formal migration tracking: `npx prisma migrate deploy`)*

6. **Seed Initial Roles, Permissions & Admin Account:**
   Execute the idempotent database seeder:
   ```bash
   npm run db:seed
   ```
   *This seeds the default roles (`admin`, `supervisor`, `employee`), the complete granular permissions matrix (including `ious` and `iouSettlements` modules), default PO sequences, default company departments, payment settings, and creates the primary administrator account.*

7. **Run Automated Verification Tests:**
   ```bash
   npm test
   npm run test:permissions
   npm run test:po-reimb:db
   ```

8. **Launch the Development Server:**
   ```bash
   npm run dev
   ```
   The ERP application will be available at **[http://localhost:3100](http://localhost:3100)**.

9. **Log In:**
   - **Email:** `admin@reflecterp.com`
   - **Password:** Value of `ADMIN_INITIAL_PASSWORD` in your `.env` (e.g. `ChangeMe@123!`)
   - Upon first login, you will be prompted to set a new password.

---

## 10. Production Deployment Guide (Vercel & Cloud Infrastructure)

### Deploying to Vercel

1. **Link Repository:** Connect the GitHub repository to your Vercel team account.
2. **Build & Development Settings:**
   - **Framework Preset:** `Next.js`
   - **Build Command:** `npm run build` *(runs `prisma generate && next build`)*
   - **Output Directory:** `.next`
   - **Install Command:** `npm install`
3. **Configure Environment Variables:** Add all production variables in the Vercel Project Settings (`DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_INITIAL_PASSWORD`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`).
4. **Next.js 16 Build Compatibility:**
   - [next.config.mjs](file:///d:/Reflective/erp/next.config.mjs) is configured with `serverExternalPackages: ["argon2"]` to bundle binary cryptographic bindings cleanly.
   - Dynamic route parameters across `/admin/jobs/[id]`, `/admin/purchase-orders/[id]`, etc., are wrapped with `<Suspense>` boundaries to satisfy Next.js 16 Partial Prerendering and Cache Component requirements.
5. **Database Connection Pooling:** Ensure `DATABASE_URL` points to the **Neon connection pooler** host (containing `-pooler` in the domain name) to prevent connection pool exhaustion during serverless function scaling.

---

## 11. Troubleshooting & Operational Runbook

### Issue 1: `TypeError: Cannot read properties of undefined (reading 'findUnique')`
- **Cause:** Prisma client delegates were not regenerated after a schema update, or multiple competing Prisma client instances were initialized.
- **Resolution:**
  1. Run `npx prisma generate`.
  2. The database singleton in `src/lib/prisma.ts` includes defensive fallbacks and `503 PRISMA_CLIENT_STALE` protections. Restart the server process.

### Issue 2: `Route /admin/...: Next.js encountered uncached or runtime data during prerendering`
- **Cause:** Next.js 16 Cache Components disallow accessing un-awaited `params` or `searchParams` on the server during static prerendering outside a `<Suspense>` boundary.
- **Resolution:** Always wrap dynamic route children in a `<Suspense fallback={<LoadingSpinner />}>` component and await `params` within the child component.

### Issue 3: Mobile Login Fails with `401 Unauthorized`
- **Cause:** Mobile device virtual keyboards (Gboard/Samsung Keyboard) and aggressive autofill wipe password fields when clearing decoy elements.
- **Resolution:**
  - Password fields use `autoCapitalize="none"`, `autoCorrect="off"`, and standard HTML input bindings.
  - The authentication cookie in `src/lib/auth.ts` uses protocol-aware cookie flags (`secure: process.env.NODE_ENV === "production"`).

### Issue 4: Supplier Payment Reversal
- **Operational Procedure:**
  1. Navigate to `/admin/supplier-payments`.
  2. Locate the specific payment entry.
  3. Click **Reverse Payment**.
  4. Provide a mandatory operational justification (e.g., "Cheque returned by bank", "Duplicate transfer entry").
  5. The system reverses the payment, updates the invoice `paidAmount` and `outstandingBalance`, and logs an immutable entry to `SupplierPaymentAuditLog`.

---

## 12. Recent Extensions: Client PO, Component-Wise IOU Allocation, Additional Approval, Cost Approval & Multi-Stage Job Approval

1. **Client PO Management (`/admin/client-pos`, `/admin/client-pos/[id]`)**
   - Manages **customer Purchase Orders** linked to Approved/Active Jobs (`ClientPo`, `ClientPoAuditLog`, `ClientPoStatus`), kept strictly separate from Supplier Purchase Orders and Approved Job Quotation Revenue.
   - Requires Customer PO Number, Job, Expiry Date, PO Value, and Original Document upload stored in private Supabase Storage bucket `client-pos` (`uploadClientPoDocument`, downloaded/previewed via signed URLs at `/api/client-pos/[id]/document`).
   - Dynamically computes expiry status in `Asia/Colombo` timezone (`ACTIVE`, `EXPIRING_SOON` ≤ 14 days, `EXPIRED`, `CANCELLED`) and appears in a dedicated **Client POs** tab on Job Details (`/admin/jobs/[id]`).
2. **Component-Wise IOU Amount Allocation (`IouRequestedComponent`)**
   - Extends IOU Request creation/editing (`/admin/ious`) so users select individual `JobCostItem` components and specify a **Requested IOU Amount** per component; the sum drives `amountRequested` without altering immutable original Job quotation estimates.
   - `POST /api/ious/[id]/workflow` (`APPROVE`) records component-level `approvedAmount` baselines as the reference cap for settlement overrun detection.
3. **Additional Approval for IOU Settlement Overruns (`/admin/additional-approvals`, `/admin/additional-approvals/[id]`)**
   - Automatically evaluates active expense lines against approved component allocations whenever an `IouSettlement` transitions to `SUBMITTED`, generating `AdditionalCostApproval` + `AdditionalCostApprovalHistory` records for any `actualExpenseAmount > approvedIouAmount` overrun (including unbudgeted items).
   - Supports `APPROVE`, `PARTIAL_APPROVE`, `REJECT`, and `CANCEL` decisions with mandatory reason enforcement, receipt previewing, and strict self-approval prevention.
   - **P&L Accounting Integrity:** `src/lib/profit-loss-report.ts` and `GET /api/reports/profit-loss/export` expose `approvedOverrunAdditionalCost`, `pendingOverrunAdditionalCost`, and `rejectedOverrunAdditionalCost` transparently as informational breakdowns while actual settlement incurred expenses remain the sole source in `totalActualCost` (zero double-counting).
4. **Cost Approval (`/admin/approvals`)**
   - Renamed visible navigation, page titles, and module display name from *Approval* / *Approval Management* to **Cost Approval** while preserving internal RBAC module key `approvals` for backwards compatibility with existing role/user permission policies and audit trails.
5. **Configurable Multi-Stage Job Approval (`/admin/approval-stages` & `/admin/job-approval-settings`)**
   - Unified under the centralized **Dynamic Approval Stages & Approval Template Management System** (`/admin/approval-stages`), replacing fixed 2/3/4 stage caps with unlimited sequential stages (`ApprovalTemplate`, `ApprovalTemplateStage`, `ApprovalWorkflow`, `ApprovalWorkflowStage`, `ApprovalWorkflowApprover`, `ApprovalActionHistory`) across Jobs, Purchase Orders, Additional Cost Approvals, IOUs, IOU Settlements, Supplier Invoices, and Supplier Payments.
   - `POST /api/jobs/[id]/approval` and `POST /api/approval-workflows/[id]/action` enforce strict sequential progression (`Stage 1 -> Stage 2 -> ...`), `ANY_ONE` vs `ALL_REQUIRED` multi-approver rules, block unassigned users (including Administrators) with HTTP `403` when a stage specifies assigned approvers, halt on rejection (`SUPERSEDED` remaining stages), preserve prior cycles intact on resubmission, dispatch deduplicated `Notification` alerts (`category: "APPROVAL_WORKFLOW"`), and render reusable `<ApprovalWorkflowTracker />` timelines across module detail pages and the Approval Center queue.
6. **RBAC Additions:** Registered granular module keys `approvalStages`, `clientPos`, `additionalApprovals`, and `jobApprovals` in `src/lib/permissions.ts` and `src/components/admin/views/access-control-view.tsx`.
7. **Automated Verification:** Added unit tests (`scripts/test-enhancements-suite.ts`, `scripts/test-dynamic-approvals.ts`) and live PostgreSQL integration verification (`scripts/test-enhancements-db.ts` via `npm run test:db` and `scripts/test-dynamic-approvals-db.ts` via `npm run test:dynamic:db`).

---

## 13. Recent Extensions: PO Component Locking, Centralized Company Address & Employee Reimbursement Tracking

1. **PO Trace Component Locking (`PoComponentLock`)**
   - Prevents multiple concurrent or duplicate pending PO Traces against the same `JobCostItem`: submitting a PO to `PENDING` / `UNDER_REVIEW` locks its `JobCostItem` components (`lockStatus = "LOCKED"`, UI badge `Pending PO Trace (<PO Number>)`, `Add` control disabled, server returns `409 Conflict` on concurrent submission via `FOR UPDATE` + `po_component_locks` unique constraint).
   - Transitioning the PO to `APPROVED`, `REJECTED`, `CANCELLED`, `DRAFT`, or soft-deleting immediately releases all held component locks (`Available Again` status in UI) while preserving PO history and logging `COMPONENT_LOCKED` / `COMPONENT_RELEASED` entries to `PurchaseOrderAuditLog`.
   - Governed by `purchaseOrders:viewComponentAvailability`, `purchaseOrders:create`, `purchaseOrders:approve`, and `purchaseOrders:reject`.
2. **Centralized Company Address on All PDF/Print & Excel Documents**
   - `src/lib/company-info.ts` and `<CompanyPrintHeader />` establish `Reflect Total Solutions (Pvt) Ltd` and `803, ONE GALLE FACE TOWER, COLOMBO 01` across Purchase Orders (preview, print popup, Excel, CSV), Client Invoices, Supplier Invoices, Supplier Payment Reports & History, Job Quotation Costing Excel & Job Details Print, Profit & Loss Excel & Print (`src/app/api/reports/profit-loss/export/route.ts`), IOU Requests (`src/lib/iou-excel-generator.ts`), IOU Settlements, and Employee Reimbursements.
3. **IOU Employee Personal Money, Advance Override & Reimbursement Tracking (`/admin/employee-reimbursements`)**
   - Separates `amountRequested`, `amountApproved`, and `amountIssued` on `Iou`; exceeding `amountRequested` requires `ious:overrideAdvanceAmount` plus a mandatory `advanceOverrideReason`.
   - Adds per-line `paymentSource` (`COMPANY_ADVANCE`, `EMPLOYEE_PERSONAL`, `SPLIT`) and `companyAdvanceAmount` / `personalMoneyAmount` on `IouSettlementExpenseItem` with exact `Decimal.js` 2dp equality validation (`companyAdvanceUtilized`, `employeePersonalContribution`, `unusedCompanyAdvance`, `reimbursementPaidAmount`, `employeeReimbursementPayable`, `reimbursementStatus`).
   - Finance users record partial or full payouts via `EmployeeReimbursementPayment` (`ERMB-YYYY-XXXX`) **only once the parent `IouSettlement` reaches `APPROVED`**, upload receipts to private Supabase `iou-settlements`, view/download via signed URLs, or reverse payments with mandatory audit reasons. Notifications (`category: "IOU_REIMBURSEMENT"`) notify Finance reviewers and the employee upon settlement approval, partial payment, and full settlement without duplicate alerts or P&L double-counting.
   - Covered by RBAC permissions `ious:overrideAdvanceAmount`, `iouSettlements:recordPersonalContribution`, `iouSettlements:viewReimbursements`, `iouSettlements:recordReimbursement`, and `iouSettlements:reverseReimbursement`, and verified via `scripts/test-po-company-reimbursement-suite.ts` (`npm test`) and `scripts/test-po-locks-and-reimbursements-db.ts` (`npm run test:po-reimb:db`).

---

## 14. Recent Extensions: Individual Expense-Level Approval & Rejection in IOU Settlements

1. **Database Schema & Migration (`20261214160000_add_individual_expense_item_approvals`)**
   - Added `PARTIALLY_APPROVED` to `IouSettlementStatus`, introduced enum `IouSettlementItemApprovalStatus` (`PENDING`, `APPROVED`, `REJECTED`), and added `approved_expense_amount`, `rejected_expense_amount`, and `pending_expense_amount` summary columns on `IouSettlement`.
   - Added per-item approval tracking (`approval_status`, `approved_by_id`, `approved_at`, `rejected_by_id`, `rejected_at`, `decided_by_id`, `decided_at`, `approver_comment`) on `IouSettlementExpenseItem`.
   - Created `IouSettlementExpenseApprovalHistory` (`iou_settlement_expense_approval_histories`) to maintain an immutable chronological audit log of every item decision (`APPROVED`, `REJECTED`, `RESET_TO_PENDING`), workflow stage, actor, comment/reason, and status transition.
   - Pre-existing `APPROVED` and `REJECTED` settlements were backfilled without altering historical financial values; `src/lib/prisma.ts` and `src/lib/db-schema-compat.ts` (`hasItemLevelApprovals`) enforce runtime detection and safe fallback on un-restarted or unmigrated processes.
2. **Backend Engine, API Endpoints & Concurrency Control (`src/lib/iou-settlement-item-approvals.ts`)**
   - `POST /api/iou-settlements/[id]/items/[itemId]/approve`, `POST /api/iou-settlements/[id]/items/[itemId]/reject`, and `POST /api/iou-settlements/[id]/items/[itemId]/decision` process individual expense decisions transactionally using PostgreSQL `SELECT ... FOR UPDATE` row locks across settlement, IOU, expense item, and active workflow rows.
   - `GET /api/iou-settlements/[id]/items/[itemId]/history` returns per-item decision history; `GET /api/iou-settlements/[id]/item-approvals` returns settlement-level submitted, approved, rejected, and pending totals plus item statuses and histories.
   - Prevents duplicate decisions on already-decided items (`409 Conflict`), mandates a rejection reason (`min 3 characters`), enforces active Dynamic Approval Workflow stage & assigned-approver restrictions (`403 Forbidden`), and blocks settlement/stage finalization (`422`) whenever any active expense item remains `PENDING`.
3. **Settlement Status, Job P&L & Employee Reimbursement Rules**
   - `PENDING` items and `REJECTED` items NEVER contribute to Job Actual Cost, Profit & Loss (`src/lib/job-financial-analysis.ts`, `src/lib/financial-recalculation.ts`, `src/lib/profit-loss-report.ts`), IOU settled totals (`src/lib/iou-calculations.ts`), or `EmployeeReimbursement` records (`syncAutoEmployeeReimbursementsOnSettlementApprovalTx`).
   - Mixed item decisions finalize to `PARTIALLY_APPROVED` once all items are decided and all workflow stages complete (`APPROVED` if 100% approved, `REJECTED` if 100% rejected), preserving any prior `EmployeeReimbursementPayment` records and history cleanly across re-approval cycles.
4. **UI & Exports (`/admin/iou-settlements/[id]`, `src/lib/iou-excel-generator.ts`)**
   - Replaced the passive flat breakdown table on `/admin/iou-settlements/[id]` (`src/components/admin/views/iou-settlement-details-view.tsx`) with individual expense item approval cards showing Component Name, Category, Original/Requested/Approved/Fund Issued amounts, Actual Expense, Personal Contribution, Reimbursement Payable, Description, Bills/Receipts, Status Badge, Approver Comments, independent **Approve** & **Reject** modals, and expandable item history without page reload.
5. **Automated Verification**
   - Verified via unit tests (`scripts/test-item-level-approvals-suite.ts` via `npm test`) and live PostgreSQL integration tests (`scripts/test-item-level-approvals-db.ts` via `npm run test:item-approvals:db`).

---

*Documentation maintained by the Engineering Team at Reflect Total Solutions (Pvt) Ltd.*  
*For support or technical inquiries, contact:* `admin@reflecterp.com`
