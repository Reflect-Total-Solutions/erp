-- Additive migration:
-- 1. PO Trace / Purchase Order Component Locks (`po_component_locks`)
-- 2. Centralized Company Address defaults on PurchaseOrderSettings
-- 3. IOU Settlement Employee Personal Contribution & Employee Reimbursement Payment Tracking

DO $$ BEGIN
  CREATE TYPE "IouExpensePaymentSource" AS ENUM ('COMPANY_ADVANCE', 'EMPLOYEE_PERSONAL', 'SPLIT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "EmployeeReimbursementStatus" AS ENUM ('NONE', 'PENDING', 'PARTIALLY_PAID', 'PAID');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "employee_code" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "users_employee_code_key" ON "users"("employee_code");

ALTER TABLE "ious"
  ADD COLUMN IF NOT EXISTS "advance_override_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "company_advance_utilized" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "employee_personal_contribution" DECIMAL(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "iou_settlements"
  ADD COLUMN IF NOT EXISTS "company_advance_utilized" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "employee_personal_contribution" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "unused_company_advance" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "reimbursement_paid_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "employee_reimbursement_payable" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "reimbursement_status" "EmployeeReimbursementStatus" NOT NULL DEFAULT 'NONE';

ALTER TABLE "iou_settlement_expense_items"
  ADD COLUMN IF NOT EXISTS "payment_source" "IouExpensePaymentSource" NOT NULL DEFAULT 'COMPANY_ADVANCE',
  ADD COLUMN IF NOT EXISTS "company_advance_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "personal_money_amount" DECIMAL(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "purchase_order_settings"
  ALTER COLUMN "company_address" SET DEFAULT '803, ONE GALLE FACE TOWER, COLOMBO 01',
  ALTER COLUMN "default_deliver_to_address" SET DEFAULT '803, ONE GALLE FACE TOWER, COLOMBO 01';

UPDATE "purchase_order_settings"
SET "company_address" = '803, ONE GALLE FACE TOWER, COLOMBO 01'
WHERE LOWER(COALESCE("company_address", '')) IN (
  '',
  '13/2, sri dharmapala mw, mount lavinia, sri lanka.',
  '13/2, sri dharmapala mw, mount lavinia.'
);

UPDATE "purchase_order_settings"
SET "default_deliver_to_address" = '803, ONE GALLE FACE TOWER, COLOMBO 01'
WHERE LOWER(COALESCE("default_deliver_to_address", '')) IN (
  '',
  '13/2, sri dharmapala mw, mount lavinia, sri lanka.',
  '13/2, sri dharmapala mw, mount lavinia.'
);

-- Create PO Component Lock table
CREATE TABLE IF NOT EXISTS "po_component_locks" (
  "id" TEXT NOT NULL,
  "job_id" TEXT NOT NULL,
  "job_cost_item_id" TEXT NOT NULL,
  "purchase_order_id" TEXT NOT NULL,
  "po_number" TEXT NOT NULL,
  "po_status" TEXT NOT NULL DEFAULT 'PENDING',
  "locked_by_id" TEXT,
  "locked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "po_component_locks_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "po_component_locks_job_cost_item_id_key" ON "po_component_locks"("job_cost_item_id");
CREATE INDEX IF NOT EXISTS "po_component_locks_purchase_order_id_idx" ON "po_component_locks"("purchase_order_id");
CREATE INDEX IF NOT EXISTS "po_component_locks_job_id_idx" ON "po_component_locks"("job_id");

DO $$ BEGIN
  ALTER TABLE "po_component_locks"
    ADD CONSTRAINT "po_component_locks_job_id_fkey"
    FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "po_component_locks"
    ADD CONSTRAINT "po_component_locks_job_cost_item_id_fkey"
    FOREIGN KEY ("job_cost_item_id") REFERENCES "job_cost_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "po_component_locks"
    ADD CONSTRAINT "po_component_locks_purchase_order_id_fkey"
    FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "po_component_locks"
    ADD CONSTRAINT "po_component_locks_locked_by_id_fkey"
    FOREIGN KEY ("locked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Create Employee Reimbursement Payments table
CREATE TABLE IF NOT EXISTS "employee_reimbursement_payments" (
  "id" TEXT NOT NULL,
  "payment_number" TEXT NOT NULL,
  "settlement_id" TEXT NOT NULL,
  "iou_id" TEXT NOT NULL,
  "job_id" TEXT NOT NULL,
  "employee_id" TEXT NOT NULL,
  "payment_date" TIMESTAMP(3) NOT NULL,
  "amount" DECIMAL(18,2) NOT NULL,
  "payment_method" TEXT NOT NULL,
  "reference_number" TEXT,
  "notes" TEXT,
  "attachment_name" TEXT,
  "attachment_original_name" TEXT,
  "attachment_bucket" TEXT DEFAULT 'iou-settlements',
  "attachment_storage_path" TEXT,
  "attachment_size" TEXT,
  "attachment_mime_type" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "reversed_at" TIMESTAMP(3),
  "reversed_by_id" TEXT,
  "reversal_reason" TEXT,
  "created_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employee_reimbursement_payments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "employee_reimbursement_payments_payment_number_key" ON "employee_reimbursement_payments"("payment_number");
CREATE INDEX IF NOT EXISTS "employee_reimbursement_payments_settlement_id_status_idx" ON "employee_reimbursement_payments"("settlement_id", "status");
CREATE INDEX IF NOT EXISTS "employee_reimbursement_payments_iou_id_status_idx" ON "employee_reimbursement_payments"("iou_id", "status");
CREATE INDEX IF NOT EXISTS "employee_reimbursement_payments_employee_id_status_idx" ON "employee_reimbursement_payments"("employee_id", "status");
CREATE INDEX IF NOT EXISTS "employee_reimbursement_payments_job_id_idx" ON "employee_reimbursement_payments"("job_id");
CREATE INDEX IF NOT EXISTS "employee_reimbursement_payments_payment_date_idx" ON "employee_reimbursement_payments"("payment_date");

DO $$ BEGIN
  ALTER TABLE "employee_reimbursement_payments"
    ADD CONSTRAINT "employee_reimbursement_payments_settlement_id_fkey"
    FOREIGN KEY ("settlement_id") REFERENCES "iou_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursement_payments"
    ADD CONSTRAINT "employee_reimbursement_payments_iou_id_fkey"
    FOREIGN KEY ("iou_id") REFERENCES "ious"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursement_payments"
    ADD CONSTRAINT "employee_reimbursement_payments_job_id_fkey"
    FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursement_payments"
    ADD CONSTRAINT "employee_reimbursement_payments_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursement_payments"
    ADD CONSTRAINT "employee_reimbursement_payments_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursement_payments"
    ADD CONSTRAINT "employee_reimbursement_payments_reversed_by_id_fkey"
    FOREIGN KEY ("reversed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Safe data backfill for pre-existing records
UPDATE "iou_settlement_expense_items"
SET "company_advance_amount" = "amount"
WHERE "company_advance_amount" = 0 AND "personal_money_amount" = 0 AND "amount" > 0;

UPDATE "iou_settlements"
SET "company_advance_utilized" = "total_expense_amount"
WHERE "company_advance_utilized" = 0 AND "employee_personal_contribution" = 0 AND "total_expense_amount" > 0;

-- Backfill locks for any currently pending POs with Job Cost Items
INSERT INTO "po_component_locks" ("id", "job_id", "job_cost_item_id", "purchase_order_id", "po_number", "po_status", "locked_by_id", "locked_at")
SELECT DISTINCT ON (poi."job_cost_item_id")
  ('lock_' || substr(md5(poi."job_cost_item_id" || po."id"), 1, 20)),
  po."job_id",
  poi."job_cost_item_id",
  po."id",
  po."po_number",
  po."status",
  COALESCE(po."submitted_by_id", po."created_by_id"),
  COALESCE(po."submitted_at", po."updated_at")
FROM "purchase_order_items" poi
JOIN "purchase_orders" po ON po."id" = poi."purchase_order_id"
WHERE poi."job_cost_item_id" IS NOT NULL
  AND po."deleted_at" IS NULL
  AND UPPER(po."status") IN ('PENDING', 'UNDER_REVIEW')
ORDER BY poi."job_cost_item_id", po."submitted_at" ASC NULLS LAST
ON CONFLICT ("job_cost_item_id") DO NOTHING;
