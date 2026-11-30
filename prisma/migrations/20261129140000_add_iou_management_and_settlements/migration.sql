-- Additive migration for IOU Management & IOU Settlement Modules
-- Preserves all existing ERP tables, Jobs, Cost Items, Supplier Invoices, Payments, and Additional Expenses.

-- CreateEnums (idempotent)
DO $$ BEGIN
  CREATE TYPE "IouStatus" AS ENUM (
    'DRAFT',
    'SUBMITTED',
    'APPROVED',
    'ISSUED',
    'PARTIALLY_SETTLED',
    'AWAITING_REIMBURSEMENT',
    'SETTLED',
    'REJECTED',
    'CANCELLED'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "IouSettlementStatus" AS ENUM (
    'DRAFT',
    'SUBMITTED',
    'APPROVED',
    'REJECTED',
    'CANCELLED'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "IouSettlementExpenseStatus" AS ENUM (
    'ACTIVE',
    'CANCELLED'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "IouReimbursementStatus" AS ENUM (
    'PENDING',
    'APPROVED',
    'PAID',
    'CANCELLED'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateTable: iou_number_sequences
CREATE TABLE IF NOT EXISTS "iou_number_sequences" (
    "id" TEXT NOT NULL,
    "series_key" TEXT NOT NULL,
    "last_sequence" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iou_number_sequences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "iou_number_sequences_series_key_key" ON "iou_number_sequences"("series_key");

-- CreateTable: ious
CREATE TABLE IF NOT EXISTS "ious" (
    "id" TEXT NOT NULL,
    "iou_number" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "requested_by_id" TEXT NOT NULL,
    "iou_date" TIMESTAMP(3) NOT NULL,
    "purpose" TEXT NOT NULL,
    "notes" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'LKR',
    "amount_requested" DECIMAL(18,2) NOT NULL,
    "amount_approved" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "amount_issued" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "total_settled_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "total_returned_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "total_reimbursed_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "remaining_balance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "reimbursement_due" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "status" "IouStatus" NOT NULL DEFAULT 'DRAFT',
    "issue_method" TEXT,
    "issue_reference" TEXT,
    "submitted_by_id" TEXT,
    "submitted_at" TIMESTAMP(3),
    "approved_by_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "rejected_by_id" TEXT,
    "rejected_at" TIMESTAMP(3),
    "rejection_reason" TEXT,
    "issued_by_id" TEXT,
    "issued_at" TIMESTAMP(3),
    "cancelled_by_id" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancellation_reason" TEXT,
    "settled_at" TIMESTAMP(3),
    "created_by_id" TEXT,
    "updated_by_id" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ious_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ious_iou_number_key" ON "ious"("iou_number");
CREATE INDEX IF NOT EXISTS "ious_job_id_deleted_at_idx" ON "ious"("job_id", "deleted_at");
CREATE INDEX IF NOT EXISTS "ious_requested_by_id_deleted_at_idx" ON "ious"("requested_by_id", "deleted_at");
CREATE INDEX IF NOT EXISTS "ious_status_deleted_at_idx" ON "ious"("status", "deleted_at");
CREATE INDEX IF NOT EXISTS "ious_iou_date_idx" ON "ious"("iou_date");
CREATE INDEX IF NOT EXISTS "ious_created_by_id_deleted_at_idx" ON "ious"("created_by_id", "deleted_at");

-- CreateTable: iou_approval_histories
CREATE TABLE IF NOT EXISTS "iou_approval_histories" (
    "id" TEXT NOT NULL,
    "iou_id" TEXT NOT NULL,
    "user_id" TEXT,
    "action" TEXT NOT NULL,
    "previous_status" TEXT NOT NULL,
    "new_status" TEXT NOT NULL,
    "reason" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iou_approval_histories_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "iou_approval_histories_iou_id_created_at_idx" ON "iou_approval_histories"("iou_id", "created_at");

-- CreateTable: iou_audit_logs
CREATE TABLE IF NOT EXISTS "iou_audit_logs" (
    "id" TEXT NOT NULL,
    "iou_id" TEXT NOT NULL,
    "user_id" TEXT,
    "action" TEXT NOT NULL,
    "reason" TEXT,
    "previous_data" JSONB,
    "new_data" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iou_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "iou_audit_logs_iou_id_created_at_idx" ON "iou_audit_logs"("iou_id", "created_at");

-- CreateTable: iou_settlements
CREATE TABLE IF NOT EXISTS "iou_settlements" (
    "id" TEXT NOT NULL,
    "settlement_number" TEXT NOT NULL,
    "iou_id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "settlement_date" TIMESTAMP(3) NOT NULL,
    "status" "IouSettlementStatus" NOT NULL DEFAULT 'DRAFT',
    "total_expense_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "requires_reapproval" BOOLEAN NOT NULL DEFAULT false,
    "reapproval_reason" TEXT,
    "submitted_by_id" TEXT,
    "submitted_at" TIMESTAMP(3),
    "approved_by_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "rejected_by_id" TEXT,
    "rejected_at" TIMESTAMP(3),
    "rejection_reason" TEXT,
    "cancelled_by_id" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancellation_reason" TEXT,
    "created_by_id" TEXT,
    "updated_by_id" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iou_settlements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "iou_settlements_settlement_number_key" ON "iou_settlements"("settlement_number");
CREATE INDEX IF NOT EXISTS "iou_settlements_iou_id_status_idx" ON "iou_settlements"("iou_id", "status");
CREATE INDEX IF NOT EXISTS "iou_settlements_job_id_status_idx" ON "iou_settlements"("job_id", "status");
CREATE INDEX IF NOT EXISTS "iou_settlements_employee_id_status_idx" ON "iou_settlements"("employee_id", "status");
CREATE INDEX IF NOT EXISTS "iou_settlements_settlement_date_idx" ON "iou_settlements"("settlement_date");
CREATE INDEX IF NOT EXISTS "iou_settlements_deleted_at_created_at_idx" ON "iou_settlements"("deleted_at", "created_at");

-- CreateTable: iou_settlement_expense_items
CREATE TABLE IF NOT EXISTS "iou_settlement_expense_items" (
    "id" TEXT NOT NULL,
    "settlement_id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "row_number" INTEGER NOT NULL DEFAULT 1,
    "expense_date" TIMESTAMP(3) NOT NULL,
    "is_unbudgeted" BOOLEAN NOT NULL DEFAULT false,
    "job_cost_category_id" TEXT,
    "job_cost_category_name" TEXT,
    "job_cost_item_id" TEXT,
    "component_name" TEXT NOT NULL,
    "expense_classification" TEXT,
    "description" TEXT NOT NULL,
    "vendor_name" TEXT,
    "receipt_number" TEXT,
    "quantity" DECIMAL(18,4),
    "unit" TEXT,
    "unit_price" DECIMAL(18,2),
    "amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "status" "IouSettlementExpenseStatus" NOT NULL DEFAULT 'ACTIVE',
    "cancellation_reason" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iou_settlement_expense_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "iou_settlement_expense_items_settlement_id_idx" ON "iou_settlement_expense_items"("settlement_id");
CREATE INDEX IF NOT EXISTS "iou_settlement_expense_items_job_id_status_idx" ON "iou_settlement_expense_items"("job_id", "status");
CREATE INDEX IF NOT EXISTS "iou_settlement_expense_items_job_cost_item_id_idx" ON "iou_settlement_expense_items"("job_cost_item_id");

-- CreateTable: iou_settlement_attachments
CREATE TABLE IF NOT EXISTS "iou_settlement_attachments" (
    "id" TEXT NOT NULL,
    "settlement_id" TEXT NOT NULL,
    "expense_item_id" TEXT,
    "iou_id" TEXT,
    "job_id" TEXT,
    "scope" TEXT NOT NULL DEFAULT 'LINE_RECEIPT',
    "file_name" TEXT NOT NULL,
    "original_file_name" TEXT,
    "stored_file_name" TEXT,
    "bucket_name" TEXT NOT NULL DEFAULT 'iou-settlements',
    "storage_path" TEXT NOT NULL,
    "file_size" TEXT NOT NULL,
    "file_type" TEXT,
    "mime_type" TEXT NOT NULL,
    "file_url" TEXT NOT NULL,
    "file_hash" TEXT,
    "uploaded_by_id" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iou_settlement_attachments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "iou_settlement_attachments_settlement_id_deleted_at_idx" ON "iou_settlement_attachments"("settlement_id", "deleted_at");
CREATE INDEX IF NOT EXISTS "iou_settlement_attachments_expense_item_id_deleted_at_idx" ON "iou_settlement_attachments"("expense_item_id", "deleted_at");
CREATE INDEX IF NOT EXISTS "iou_settlement_attachments_iou_id_idx" ON "iou_settlement_attachments"("iou_id");
CREATE INDEX IF NOT EXISTS "iou_settlement_attachments_job_id_idx" ON "iou_settlement_attachments"("job_id");

-- CreateTable: iou_returns
CREATE TABLE IF NOT EXISTS "iou_returns" (
    "id" TEXT NOT NULL,
    "return_number" TEXT NOT NULL,
    "iou_id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "return_date" TIMESTAMP(3) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "payment_method" TEXT NOT NULL,
    "reference_number" TEXT,
    "received_by_id" TEXT,
    "returned_by_id" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RECORDED',
    "cancellation_reason" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_id" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iou_returns_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "iou_returns_return_number_key" ON "iou_returns"("return_number");
CREATE INDEX IF NOT EXISTS "iou_returns_iou_id_status_idx" ON "iou_returns"("iou_id", "status");
CREATE INDEX IF NOT EXISTS "iou_returns_job_id_idx" ON "iou_returns"("job_id");

-- CreateTable: iou_reimbursements
CREATE TABLE IF NOT EXISTS "iou_reimbursements" (
    "id" TEXT NOT NULL,
    "reimbursement_number" TEXT NOT NULL,
    "iou_id" TEXT NOT NULL,
    "settlement_id" TEXT,
    "job_id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "status" "IouReimbursementStatus" NOT NULL DEFAULT 'PENDING',
    "payment_date" TIMESTAMP(3),
    "payment_method" TEXT,
    "reference_number" TEXT,
    "notes" TEXT,
    "attachment_name" TEXT,
    "attachment_original_name" TEXT,
    "attachment_bucket" TEXT DEFAULT 'iou-settlements',
    "attachment_storage_path" TEXT,
    "attachment_size" TEXT,
    "attachment_mime_type" TEXT,
    "authorized_by_id" TEXT,
    "authorized_at" TIMESTAMP(3),
    "paid_by_id" TEXT,
    "paid_at" TIMESTAMP(3),
    "cancelled_by_id" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancellation_reason" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iou_reimbursements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "iou_reimbursements_reimbursement_number_key" ON "iou_reimbursements"("reimbursement_number");
CREATE INDEX IF NOT EXISTS "iou_reimbursements_iou_id_status_idx" ON "iou_reimbursements"("iou_id", "status");
CREATE INDEX IF NOT EXISTS "iou_reimbursements_job_id_idx" ON "iou_reimbursements"("job_id");
CREATE INDEX IF NOT EXISTS "iou_reimbursements_employee_id_idx" ON "iou_reimbursements"("employee_id");

-- CreateTable: iou_settlement_audit_logs
CREATE TABLE IF NOT EXISTS "iou_settlement_audit_logs" (
    "id" TEXT NOT NULL,
    "settlement_id" TEXT NOT NULL,
    "iou_id" TEXT NOT NULL,
    "user_id" TEXT,
    "action" TEXT NOT NULL,
    "reason" TEXT,
    "previous_data" JSONB,
    "new_data" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iou_settlement_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "iou_settlement_audit_logs_settlement_id_created_at_idx" ON "iou_settlement_audit_logs"("settlement_id", "created_at");
CREATE INDEX IF NOT EXISTS "iou_settlement_audit_logs_iou_id_created_at_idx" ON "iou_settlement_audit_logs"("iou_id", "created_at");

-- AddForeignKeys safely
DO $$
BEGIN
  -- ious
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ious_job_id_fkey') THEN
    ALTER TABLE "ious" ADD CONSTRAINT "ious_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ious_requested_by_id_fkey') THEN
    ALTER TABLE "ious" ADD CONSTRAINT "ious_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ious_created_by_id_fkey') THEN
    ALTER TABLE "ious" ADD CONSTRAINT "ious_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ious_updated_by_id_fkey') THEN
    ALTER TABLE "ious" ADD CONSTRAINT "ious_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ious_submitted_by_id_fkey') THEN
    ALTER TABLE "ious" ADD CONSTRAINT "ious_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ious_approved_by_id_fkey') THEN
    ALTER TABLE "ious" ADD CONSTRAINT "ious_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ious_rejected_by_id_fkey') THEN
    ALTER TABLE "ious" ADD CONSTRAINT "ious_rejected_by_id_fkey" FOREIGN KEY ("rejected_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ious_issued_by_id_fkey') THEN
    ALTER TABLE "ious" ADD CONSTRAINT "ious_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ious_cancelled_by_id_fkey') THEN
    ALTER TABLE "ious" ADD CONSTRAINT "ious_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- iou_approval_histories
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_approval_histories_iou_id_fkey') THEN
    ALTER TABLE "iou_approval_histories" ADD CONSTRAINT "iou_approval_histories_iou_id_fkey" FOREIGN KEY ("iou_id") REFERENCES "ious"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_approval_histories_user_id_fkey') THEN
    ALTER TABLE "iou_approval_histories" ADD CONSTRAINT "iou_approval_histories_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- iou_audit_logs
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_audit_logs_iou_id_fkey') THEN
    ALTER TABLE "iou_audit_logs" ADD CONSTRAINT "iou_audit_logs_iou_id_fkey" FOREIGN KEY ("iou_id") REFERENCES "ious"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_audit_logs_user_id_fkey') THEN
    ALTER TABLE "iou_audit_logs" ADD CONSTRAINT "iou_audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- iou_settlements
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlements_iou_id_fkey') THEN
    ALTER TABLE "iou_settlements" ADD CONSTRAINT "iou_settlements_iou_id_fkey" FOREIGN KEY ("iou_id") REFERENCES "ious"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlements_job_id_fkey') THEN
    ALTER TABLE "iou_settlements" ADD CONSTRAINT "iou_settlements_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlements_employee_id_fkey') THEN
    ALTER TABLE "iou_settlements" ADD CONSTRAINT "iou_settlements_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlements_created_by_id_fkey') THEN
    ALTER TABLE "iou_settlements" ADD CONSTRAINT "iou_settlements_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlements_updated_by_id_fkey') THEN
    ALTER TABLE "iou_settlements" ADD CONSTRAINT "iou_settlements_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlements_submitted_by_id_fkey') THEN
    ALTER TABLE "iou_settlements" ADD CONSTRAINT "iou_settlements_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlements_approved_by_id_fkey') THEN
    ALTER TABLE "iou_settlements" ADD CONSTRAINT "iou_settlements_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlements_rejected_by_id_fkey') THEN
    ALTER TABLE "iou_settlements" ADD CONSTRAINT "iou_settlements_rejected_by_id_fkey" FOREIGN KEY ("rejected_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlements_cancelled_by_id_fkey') THEN
    ALTER TABLE "iou_settlements" ADD CONSTRAINT "iou_settlements_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- iou_settlement_expense_items
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlement_expense_items_settlement_id_fkey') THEN
    ALTER TABLE "iou_settlement_expense_items" ADD CONSTRAINT "iou_settlement_expense_items_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "iou_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlement_expense_items_job_id_fkey') THEN
    ALTER TABLE "iou_settlement_expense_items" ADD CONSTRAINT "iou_settlement_expense_items_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlement_expense_items_job_cost_item_id_fkey') THEN
    ALTER TABLE "iou_settlement_expense_items" ADD CONSTRAINT "iou_settlement_expense_items_job_cost_item_id_fkey" FOREIGN KEY ("job_cost_item_id") REFERENCES "job_cost_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlement_expense_items_cancelled_by_id_fkey') THEN
    ALTER TABLE "iou_settlement_expense_items" ADD CONSTRAINT "iou_settlement_expense_items_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- iou_settlement_attachments
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlement_attachments_settlement_id_fkey') THEN
    ALTER TABLE "iou_settlement_attachments" ADD CONSTRAINT "iou_settlement_attachments_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "iou_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlement_attachments_expense_item_id_fkey') THEN
    ALTER TABLE "iou_settlement_attachments" ADD CONSTRAINT "iou_settlement_attachments_expense_item_id_fkey" FOREIGN KEY ("expense_item_id") REFERENCES "iou_settlement_expense_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlement_attachments_uploaded_by_id_fkey') THEN
    ALTER TABLE "iou_settlement_attachments" ADD CONSTRAINT "iou_settlement_attachments_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- iou_returns
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_returns_iou_id_fkey') THEN
    ALTER TABLE "iou_returns" ADD CONSTRAINT "iou_returns_iou_id_fkey" FOREIGN KEY ("iou_id") REFERENCES "ious"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_returns_job_id_fkey') THEN
    ALTER TABLE "iou_returns" ADD CONSTRAINT "iou_returns_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_returns_received_by_id_fkey') THEN
    ALTER TABLE "iou_returns" ADD CONSTRAINT "iou_returns_received_by_id_fkey" FOREIGN KEY ("received_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_returns_returned_by_id_fkey') THEN
    ALTER TABLE "iou_returns" ADD CONSTRAINT "iou_returns_returned_by_id_fkey" FOREIGN KEY ("returned_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_returns_created_by_id_fkey') THEN
    ALTER TABLE "iou_returns" ADD CONSTRAINT "iou_returns_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_returns_cancelled_by_id_fkey') THEN
    ALTER TABLE "iou_returns" ADD CONSTRAINT "iou_returns_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- iou_reimbursements
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_reimbursements_iou_id_fkey') THEN
    ALTER TABLE "iou_reimbursements" ADD CONSTRAINT "iou_reimbursements_iou_id_fkey" FOREIGN KEY ("iou_id") REFERENCES "ious"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_reimbursements_settlement_id_fkey') THEN
    ALTER TABLE "iou_reimbursements" ADD CONSTRAINT "iou_reimbursements_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "iou_settlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_reimbursements_job_id_fkey') THEN
    ALTER TABLE "iou_reimbursements" ADD CONSTRAINT "iou_reimbursements_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_reimbursements_employee_id_fkey') THEN
    ALTER TABLE "iou_reimbursements" ADD CONSTRAINT "iou_reimbursements_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_reimbursements_authorized_by_id_fkey') THEN
    ALTER TABLE "iou_reimbursements" ADD CONSTRAINT "iou_reimbursements_authorized_by_id_fkey" FOREIGN KEY ("authorized_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_reimbursements_paid_by_id_fkey') THEN
    ALTER TABLE "iou_reimbursements" ADD CONSTRAINT "iou_reimbursements_paid_by_id_fkey" FOREIGN KEY ("paid_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_reimbursements_cancelled_by_id_fkey') THEN
    ALTER TABLE "iou_reimbursements" ADD CONSTRAINT "iou_reimbursements_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_reimbursements_created_by_id_fkey') THEN
    ALTER TABLE "iou_reimbursements" ADD CONSTRAINT "iou_reimbursements_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- iou_settlement_audit_logs
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlement_audit_logs_settlement_id_fkey') THEN
    ALTER TABLE "iou_settlement_audit_logs" ADD CONSTRAINT "iou_settlement_audit_logs_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "iou_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_settlement_audit_logs_user_id_fkey') THEN
    ALTER TABLE "iou_settlement_audit_logs" ADD CONSTRAINT "iou_settlement_audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
