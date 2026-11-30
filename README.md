# Reflect Total Solutions ERP

[![Next.js 16](https://img.shields.io/badge/Next.js-16.4.2-black?style=flat-square&logo=next.js)](https://nextjs.org/)
[![React 19](https://img.shields.io/badge/React-19.3.0-61dafb?style=flat-square&logo=react)](https://react.dev/)
[![Tailwind CSS v4](https://img.shields.io/badge/Tailwind-v4-38bdf8?style=flat-square&logo=tailwindcss)](https://tailwindcss.com/)
[![Prisma ORM](https://img.shields.io/badge/Prisma-6.19.3-2d3748?style=flat-square&logo=prisma)](https://www.prisma.io/)
[![Neon Postgres](https://img.shields.io/badge/Database-Neon_Postgres-00e599?style=flat-square&logo=postgresql)](https://neon.tech/)
[![Supabase Storage](https://img.shields.io/badge/Storage-Supabase-3ecf8e?style=flat-square&logo=supabase)](https://supabase.com/)

An enterprise-grade Enterprise Resource Planning (ERP) platform purpose-built for **Reflect Total Solutions (Pvt) Ltd** to manage engineering, interior solutions, and construction projects from initial Excel quotation estimation to final supplier invoice settlement and executive Profit & Loss reporting.

> 📖 **Full System Manual:** For the complete, in-depth architectural breakdown, database models, accounting invariant proofs, API specifications, and operational runbooks, see **[PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md)**.

---

## 🌟 Key Features

- **📊 Executive Dashboard:** Real-time visibility into project revenue, actual costs, realized gross profit, and aging accounts payable.
- **📁 Job Management & Quotation Ingestion:** Automated parsing of Excel estimation sheets into categorized cost items (`JobCostCategory` & `JobCostItem`) while preserving immutable baseline budget records.
- **🏢 Supplier Directory & Vendor Ledgers:** Supplier profiles, flexible credit terms (Cash, Net 15, Net 30, Net 60, etc.), tax IDs, and real-time vendor ledger balances.
- **📝 Purchase Order (PO) Management:** Automated sequential numbering (`REF-PO-{DEPT}-{YYMM}-{0001}`), departmental cost allocations, multi-tier approvals, and two-sheet printable documents.
- **🧾 Supplier Invoicing & Budget Validation:** Invoices linked directly to quotation cost items with real-time remaining budget checks, multi-invoice tracking, and Supabase document attachments.
- **💳 Accounts Payable (AP) Aging & Payments:** Due date derivations, countdown urgency indicators, partial/full payments with serializable isolation, receipt uploads, and audited reversals.
- **🚚 Job Additional Expenses:** Site-level operational expenses (transport, delivery, labour, fuel, permits) with strict double-counting prevention.
- **💵 IOU Management & Advances:** Controlled employee Job cash advance workflow (`DRAFT -> SUBMITTED -> APPROVED -> ISSUED -> PARTIALLY_SETTLED / AWAITING_REIMBURSEMENT / SETTLED`), cash returns (`IouReturn`), and overspend reimbursements (`IouReimbursement`).
- **🧾 IOU Settlement & Receipts:** Staged expense settlements supporting budgeted `JobCostItem` lines and explicit unbudgeted lines (`isUnbudgeted`), double-counting protection, and server-validated bill/receipt attachments in the private `iou-settlements` Supabase bucket.
- **📈 Profit & Loss Statement:** Realized gross profit calculations, margin classifications, server-side filters, multi-sheet Excel exports, and print/PDF stylesheets.
- **🔐 Enterprise Security & RBAC:** Argon2id password hashing, Jose JWT stateless session cookies (`erp_session`), brute-force login throttling, and granular 13-module permissions with user overrides.
- **📜 Immutable Audit Controller:** Complete change audit trail across all transactions with before/after state snapshots and IP tracking.

---

## 📐 Accounting Invariants & Business Logic

| Metric | Formula | Note |
|---|---|---|
| **Original Estimated Cost** | $\sum \text{JobCostItem.totalCost}$ | Preserved baseline from quotation |
| **Actual Supplier Cost** | $\sum \text{SupplierInvoice.totalAmount}$ | Active, non-cancelled invoices |
| **Additional Expenses** | $\sum \text{JobAdditionalExpense.amount}$ | Non-invoice site expenses (`linkedSupplierInvoiceId == null`) |
| **Approved IOU Expenses** | $\sum \text{IouSettlementExpenseItem.amount}$ | Active lines on `APPROVED` settlements only (advances, returns & reimbursements excluded) |
| **Total Actual Cost** | $\text{Actual Supplier Cost} + \text{Additional Expenses} + \text{Approved IOU Expenses}$ | True project realization |
| **Cost Saving** | $\max(\text{Original Cost} - \text{Actual Supplier Cost}, 0)$ | Efficiency metric; **never added to Gross Profit** |
| **Cost Overrun** | $\max(\text{Actual Supplier Cost} - \text{Original Cost}, 0)$ | Budget excess warning |
| **Gross Profit** | $\text{Approved Revenue} - \text{Total Actual Cost}$ | Realized contract margin |
| **Profit Margin (%)** | $(\text{Gross Profit} / \text{Approved Revenue}) \times 100$ | Returns `N/A` if revenue $\le 0$ |

*Note: Purchase Orders represent procurement commitments and are excluded from realized P&L expenses until billed via a Supplier Invoice. Supplier Payments settle Accounts Payable and do not alter project gross profit.*

---

## 🛠️ Technology Stack

- **Framework:** [Next.js 16.4.2](https://nextjs.org/) (App Router, Turbopack, Cache Components)
- **Frontend:** [React 19.3.0](https://react.dev/), [Tailwind CSS v4](https://tailwindcss.com/), [Lucide React](https://lucide.dev/), Radix UI
- **Database:** [PostgreSQL](https://www.postgresql.org/) on [Neon.tech](https://neon.tech/) with connection pooling (Port 5432)
- **ORM:** [Prisma 6.19.3](https://www.prisma.io/)
- **File Storage:** [Supabase Storage](https://supabase.com/) (`erp-documents`, `supplier-invoices`, `purchase-orders`, `supplier-payments`, `job-additional-expenses`, `iou-settlements`)
- **Authentication & Security:** Argon2id (`argon2`), Jose (`jose`), Stateless HTTP-only JWT cookies
- **Spreadsheets:** SheetJS (`xlsx`) & `jszip`
- **Math Engine:** `decimal.js` for arbitrary-precision financial calculations

---

## 🚀 Quick Start Guide

### 1. Prerequisites
- Node.js `20.x` or `22.x` (LTS)
- npm `10+`
- PostgreSQL database (e.g. Neon.tech)
- Supabase project for object storage

### 2. Installation
```bash
# Clone the repository
git clone https://github.com/Reflect-Total-Solutions/erp.git
cd erp

# Install dependencies
npm install
```

### 3. Environment Configuration
Copy `.env.example` to `.env` and populate your credentials:
```bash
cp .env.example .env
```

Key environment variables:
```ini
# Switch between Local Postgres and Neon by commenting/uncommenting DATABASE_URL
DATABASE_URL="postgresql://postgres:password@localhost:5432/Erp?schema=public"
# DATABASE_URL="postgresql://user:password@ep-spring-...-pooler...neon.tech/neondb?sslmode=require"
JWT_SECRET="generate-with-node-crypto-randomBytes"
ADMIN_EMAIL="admin@reflecterp.com"
ADMIN_INITIAL_PASSWORD="ChangeMe@123!"
NEXT_PUBLIC_APP_URL="http://localhost:3100"
NEXT_PUBLIC_SUPABASE_URL="https://your-project.supabase.co"
SUPABASE_SERVICE_ROLE_KEY="your-supabase-service-role-key"
```

### 4. Database Setup & Seeding
```bash
# Synchronize database schema with PostgreSQL
npx prisma db push

# Seed default roles, permissions, departments, and default admin user
npm run db:seed
```

### 5. Run Development Server
```bash
npm run dev
```
Open **[http://localhost:3100](http://localhost:3100)** in your browser.

- **Default Admin Account:** `admin@reflecterp.com`
- **Default Password:** Value of `ADMIN_INITIAL_PASSWORD` in your `.env` (e.g., `ChangeMe@123!`)

---

## 📦 NPM Scripts

| Command | Action |
|---|---|
| `npm run dev` | Starts Next.js development server on port 3100 |
| `npm run build` | Generates Prisma client and creates production build |
| `npm run start` | Launches production server |
| `npm run lint` | Runs ESLint check across all code |
| `npm test` | Runs the IOU workflow, accounting, RBAC & attachment test suite |
| `npm run test:permissions` | Runs the 16-scenario RBAC permissions verification suite |
| `npm run db:seed` | Idempotently seeds roles, permissions, settings, and admin user |
| `npm run db:studio`| Launches Prisma Studio UI for database exploration |
| `npm run db:generate` | Regenerates Prisma TypeScript client |

---

## 🔒 Security Best Practices
- **Never commit `.env`** to Git version control.
- Ensure `DATABASE_URL` in production uses the pooled connection string (`-pooler`).
- Production deployments must run over HTTPS to enforce `Secure: true` cookie flags.
- Supabase storage buckets must be configured as private, managed solely through server-side service role signatures.

---

## 📄 License & Attribution
Proprietary software developed for and owned by **Reflect Total Solutions (Pvt) Ltd**.  
All rights reserved.
