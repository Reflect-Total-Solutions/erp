-- Additive Migration: Automatic Employee Reimbursements (`employee_reimbursements`)
-- Links each auto-generated employee reimbursement record to IOU Settlement,
-- Settlement Expense Item, IOU Request, Job, Component, and Employee,
-- and connects EmployeeReimbursementPayment rows cleanly.

CREATE TABLE IF NOT EXISTS "employee_reimbursements" (
  "id" TEXT NOT NULL,
  "reimbursement_number" TEXT NOT NULL,
  "settlement_id" TEXT NOT NULL,
  "settlement_expense_item_id" TEXT,
  "iou_id" TEXT NOT NULL,
  "iou_requested_component_id" TEXT,
  "job_id" TEXT NOT NULL,
  "job_cost_category_id" TEXT,
  "job_cost_item_id" TEXT,
  "employee_id" TEXT NOT NULL,
  "component_name" TEXT NOT NULL,
  "original_component_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "requested_iou_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "approved_iou_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "actual_settlement_expense" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "reimbursement_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "paid_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "outstanding_balance" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "payment_status" "EmployeeReimbursementStatus" NOT NULL DEFAULT 'PENDING',
  "settlement_approval_date" TIMESTAMP(3) NOT NULL,
  "created_by_id" TEXT,
  "updated_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employee_reimbursements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "employee_reimbursements_reimbursement_number_key"
  ON "employee_reimbursements"("reimbursement_number");
CREATE UNIQUE INDEX IF NOT EXISTS "employee_reimbursements_settlement_expense_item_id_key"
  ON "employee_reimbursements"("settlement_expense_item_id");
CREATE INDEX IF NOT EXISTS "employee_reimbursements_settlement_id_idx"
  ON "employee_reimbursements"("settlement_id");
CREATE INDEX IF NOT EXISTS "employee_reimbursements_iou_id_idx"
  ON "employee_reimbursements"("iou_id");
CREATE INDEX IF NOT EXISTS "employee_reimbursements_job_id_idx"
  ON "employee_reimbursements"("job_id");
CREATE INDEX IF NOT EXISTS "employee_reimbursements_employee_id_payment_status_idx"
  ON "employee_reimbursements"("employee_id", "payment_status");
CREATE INDEX IF NOT EXISTS "employee_reimbursements_payment_status_settlement_approval_da_idx"
  ON "employee_reimbursements"("payment_status", "settlement_approval_date");

DO $$ BEGIN
  ALTER TABLE "employee_reimbursements"
    ADD CONSTRAINT "employee_reimbursements_settlement_id_fkey"
    FOREIGN KEY ("settlement_id") REFERENCES "iou_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursements"
    ADD CONSTRAINT "employee_reimbursements_settlement_expense_item_id_fkey"
    FOREIGN KEY ("settlement_expense_item_id") REFERENCES "iou_settlement_expense_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursements"
    ADD CONSTRAINT "employee_reimbursements_iou_id_fkey"
    FOREIGN KEY ("iou_id") REFERENCES "ious"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursements"
    ADD CONSTRAINT "employee_reimbursements_iou_requested_component_id_fkey"
    FOREIGN KEY ("iou_requested_component_id") REFERENCES "iou_requested_components"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursements"
    ADD CONSTRAINT "employee_reimbursements_job_id_fkey"
    FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursements"
    ADD CONSTRAINT "employee_reimbursements_job_cost_category_id_fkey"
    FOREIGN KEY ("job_cost_category_id") REFERENCES "job_cost_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursements"
    ADD CONSTRAINT "employee_reimbursements_job_cost_item_id_fkey"
    FOREIGN KEY ("job_cost_item_id") REFERENCES "job_cost_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursements"
    ADD CONSTRAINT "employee_reimbursements_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursements"
    ADD CONSTRAINT "employee_reimbursements_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "employee_reimbursements"
    ADD CONSTRAINT "employee_reimbursements_updated_by_id_fkey"
    FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "employee_reimbursement_payments"
  ADD COLUMN IF NOT EXISTS "employee_reimbursement_id" TEXT;

CREATE INDEX IF NOT EXISTS "employee_reimbursement_payments_employee_reimbursement_id_sta_idx"
  ON "employee_reimbursement_payments"("employee_reimbursement_id", "status");

DO $$ BEGIN
  ALTER TABLE "employee_reimbursement_payments"
    ADD CONSTRAINT "employee_reimbursement_payments_employee_reimbursement_id_fkey"
    FOREIGN KEY ("employee_reimbursement_id") REFERENCES "employee_reimbursements"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Safe additive backfill for existing APPROVED settlements that already have positive personal_money_amount on active items
WITH eligible_items AS (
  SELECT
    i.id AS item_id,
    s.id AS settlement_id,
    s.iou_id,
    s.job_id,
    s.employee_id,
    COALESCE(s.approved_at, s.updated_at, CURRENT_TIMESTAMP) AS approval_date,
    s.approved_by_id,
    i.job_cost_category_id,
    i.job_cost_item_id,
    i.component_name,
    i.amount AS actual_amount,
    i.personal_money_amount AS reimb_amount,
    rc.id AS req_comp_id,
    COALESCE(jci.total_cost, rc.estimated_total_cost, 0) AS orig_comp_amount,
    COALESCE(rc.requested_amount, u.amount_requested, 0) AS req_iou_amount,
    COALESCE(NULLIF(rc.approved_amount, 0), GREATEST(i.amount - i.personal_money_amount, 0)) AS appr_iou_amount,
    ROW_NUMBER() OVER (ORDER BY s.created_at ASC, i.row_number ASC, i.id ASC) AS seq_no
  FROM "iou_settlement_expense_items" i
  JOIN "iou_settlements" s ON s.id = i.settlement_id
  JOIN "ious" u ON u.id = s.iou_id
  LEFT JOIN "iou_requested_components" rc
    ON rc.iou_id = s.iou_id AND rc.job_cost_item_id = i.job_cost_item_id
  LEFT JOIN "job_cost_items" jci
    ON jci.id = i.job_cost_item_id
  WHERE s.deleted_at IS NULL
    AND s.status = 'APPROVED'
    AND i.status = 'ACTIVE'
    AND i.personal_money_amount > 0
    AND NOT EXISTS (
      SELECT 1 FROM "employee_reimbursements" er WHERE er.settlement_expense_item_id = i.id
    )
)
INSERT INTO "employee_reimbursements" (
  "id",
  "reimbursement_number",
  "settlement_id",
  "settlement_expense_item_id",
  "iou_id",
  "iou_requested_component_id",
  "job_id",
  "job_cost_category_id",
  "job_cost_item_id",
  "employee_id",
  "component_name",
  "original_component_amount",
  "requested_iou_amount",
  "approved_iou_amount",
  "actual_settlement_expense",
  "reimbursement_amount",
  "paid_amount",
  "outstanding_balance",
  "payment_status",
  "settlement_approval_date",
  "created_by_id",
  "updated_by_id"
)
SELECT
  'erb_' || substring(md5(ei.item_id) from 1 for 20),
  'ERB-' || EXTRACT(YEAR FROM ei.approval_date)::int::text || '-' || LPAD(ei.seq_no::text, 4, '0'),
  ei.settlement_id,
  ei.item_id,
  ei.iou_id,
  ei.req_comp_id,
  ei.job_id,
  ei.job_cost_category_id,
  ei.job_cost_item_id,
  ei.employee_id,
  ei.component_name,
  ei.orig_comp_amount,
  ei.req_iou_amount,
  ei.appr_iou_amount,
  ei.actual_amount,
  ei.reimb_amount,
  0,
  ei.reimb_amount,
  'PENDING'::"EmployeeReimbursementStatus",
  ei.approval_date,
  ei.approved_by_id,
  ei.approved_by_id
FROM eligible_items ei
ON CONFLICT ("settlement_expense_item_id") DO NOTHING;

-- Attach existing active payment rows to single-record settlements and sync paid_amount/outstanding_balance
WITH single_erb AS (
  SELECT "settlement_id", MIN("id") AS erb_id
  FROM "employee_reimbursements"
  GROUP BY "settlement_id"
  HAVING COUNT(*) = 1
)
UPDATE "employee_reimbursement_payments" p
SET "employee_reimbursement_id" = se.erb_id
FROM single_erb se
WHERE p."settlement_id" = se."settlement_id"
  AND p."employee_reimbursement_id" IS NULL;

WITH paid_by_erb AS (
  SELECT "employee_reimbursement_id" AS erb_id, COALESCE(SUM("amount"), 0) AS paid_sum
  FROM "employee_reimbursement_payments"
  WHERE "status" = 'ACTIVE' AND "employee_reimbursement_id" IS NOT NULL
  GROUP BY "employee_reimbursement_id"
)
UPDATE "employee_reimbursements" er
SET
  "paid_amount" = LEAST(er."reimbursement_amount", pbe.paid_sum),
  "outstanding_balance" = GREATEST(er."reimbursement_amount" - LEAST(er."reimbursement_amount", pbe.paid_sum), 0),
  "payment_status" = CASE
    WHEN er."reimbursement_amount" <= 0 THEN 'NONE'::"EmployeeReimbursementStatus"
    WHEN LEAST(er."reimbursement_amount", pbe.paid_sum) >= er."reimbursement_amount" THEN 'PAID'::"EmployeeReimbursementStatus"
    WHEN LEAST(er."reimbursement_amount", pbe.paid_sum) > 0 THEN 'PARTIALLY_PAID'::"EmployeeReimbursementStatus"
    ELSE 'PENDING'::"EmployeeReimbursementStatus"
  END
FROM paid_by_erb pbe
WHERE er."id" = pbe.erb_id;

-- Advance iou_number_sequences for any backfilled ERB-YYYY series
WITH max_erb AS (
  SELECT
    SUBSTRING("reimbursement_number" FROM '^ERB-[0-9]{4}') AS series_key,
    MAX(COALESCE(NULLIF(SPLIT_PART("reimbursement_number", '-', 3), ''), '0')::int) AS max_seq
  FROM "employee_reimbursements"
  WHERE "reimbursement_number" ~ '^ERB-[0-9]{4}-[0-9]+$'
  GROUP BY 1
)
INSERT INTO "iou_number_sequences" ("id", "series_key", "last_sequence", "updated_at")
SELECT
  'seq_' || md5(m.series_key),
  m.series_key,
  m.max_seq,
  CURRENT_TIMESTAMP
FROM max_erb m
ON CONFLICT ("series_key") DO UPDATE
SET "last_sequence" = GREATEST("iou_number_sequences"."last_sequence", EXCLUDED."last_sequence"),
    "updated_at" = CURRENT_TIMESTAMP;
