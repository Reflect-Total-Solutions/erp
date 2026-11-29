# Reflect Total Solutions ERP — Comprehensive System Documentation

> **System Version:** 1.0.0 (Production Release)  
> **Target Framework:** Next.js 16.4.2 (App Router & Turbopack) / React 19.3.0  
> **Database:** PostgreSQL (Neon.tech Serverless Postgres with Connection Pooling)  
> **Object Storage:** Supabase Cloud Storage  
> **Organization:** Reflect Total Solutions (Pvt) Ltd.  
> **Document Last Updated:** November 2026  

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
│   • Granular 11-Module RBAC      • Decimal.js Financial Rounding      │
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
│   • 39 Relational Tables     │   │   • job-additional-expenses        │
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
  - **Status Transitions:** `DRAFT` $\rightarrow$ `SUBMITTED` $\rightarrow$ `APPROVED` $\rightarrow$ `ISSUED` $\rightarrow$ `CANCELLED`.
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
  - **11 System Modules:** `dashboard`, `jobs`, `suppliers`, `purchaseOrders`, `approvals`, `supplierInvoices`, `supplierPayments`, `invoices`, `profitLoss`, `accessControl`, `auditController`.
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
- **Data Captured:** User ID, Target Entity (`Job`, `SupplierInvoice`, `PurchaseOrder`, `SupplierPayment`, `User`), Action (`CREATE`, `UPDATE`, `DELETE`, `APPROVE`, `REVERSE`), Previous State JSON, New State JSON, IP Address, and User Agent.

---

## 4. Financial Invariants & Core Accounting Logic

```
Approved Job Revenue (Quotation Value)
  │
  ├─► LESS: Total Actual Cost
  │     ├── Actual Supplier Invoices (Active, non-cancelled)
  │     └── Job Additional Expenses (Transport, Labour, Fuel, etc.)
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

$$\text{Total Actual Cost} = \text{Actual Supplier Cost} + \text{Additional Expenses}$$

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
```

---

### 5.2 Model Dictionary (39 Tables)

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
| `GET/POST`| `/api/purchase-orders` | List purchase orders / Create two-sheet PO |
| `GET/PUT` | `/api/purchase-orders/[id]` | PO details & item lines / Update draft PO |
| `POST` | `/api/purchase-orders/[id]/approve` | Transition PO to `APPROVED` or `ISSUED` |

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

---

## 8. Environment Configuration & Variables Guide

Create a `.env` file in the project root by copying `.env.example`:

```bash
cp .env.example .env
```

| Variable Name | Required | Default / Example | Purpose |
|---|---|---|---|
| `DATABASE_URL` | **Yes** | `postgresql://user:pass@ep-spring-...-pooler...neon.tech/neondb?sslmode=require` | Pooled connection string (port 5432 / pgbouncer) used by Prisma at runtime |
| `DIRECT_URL` | **Yes** | `postgresql://user:pass@ep-spring-...neon.tech/neondb?sslmode=require` | Direct database connection string used for Prisma migrations and schema push |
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
   *This seeds the default roles (`admin`, `supervisor`, `employee`), the complete granular permissions matrix, default PO sequences, default company departments, payment settings, and creates the primary administrator account.*

7. **Launch the Development Server:**
   ```bash
   npm run dev
   ```
   The ERP application will be available at **[http://localhost:3100](http://localhost:3100)**.

8. **Log In:**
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
3. **Configure Environment Variables:** Add all production variables in the Vercel Project Settings (`DATABASE_URL`, `DIRECT_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_INITIAL_PASSWORD`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`).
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

*Documentation maintained by the Engineering Team at Reflect Total Solutions (Pvt) Ltd.*  
*For support or technical inquiries, contact:* `admin@reflecterp.com`
