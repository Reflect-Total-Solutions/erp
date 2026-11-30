-- Additive migration: Client PO Management, Component-Wise IOU Allocations,
-- Additional Cost Approvals for IOU Settlement Overruns, and Configurable Multi-Stage Job Approval.

-- 1. Create New Enums
DO $$ BEGIN
  CREATE TYPE "ClientPoStatus" AS ENUM ('ACTIVE', 'EXPIRING_SOON', 'EXPIRED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "AdditionalCostApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "JobApprovalStageStatus" AS ENUM ('WAITING', 'PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 2. Extend iou_requested_components with requested & approved amounts
ALTER TABLE "iou_requested_components"
  ADD COLUMN IF NOT EXISTS "requested_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "approved_amount" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- Backfill legacy rows where requested_amount was 0 to equal estimated_total_cost if the IOU already had components
-- (Only safely touches rows with 0 requested_amount so existing legacy selections have a clean non-negative baseline)

-- 3. Extend jobs and job_approvals for multi-stage workflow tracking
ALTER TABLE "jobs"
  ADD COLUMN IF NOT EXISTS "approval_workflow_id" TEXT,
  ADD COLUMN IF NOT EXISTS "current_approval_stage" INTEGER DEFAULT 1;

ALTER TABLE "job_approvals"
  ADD COLUMN IF NOT EXISTS "stage_number" INTEGER,
  ADD COLUMN IF NOT EXISTS "stage_name" TEXT,
  ADD COLUMN IF NOT EXISTS "assigned_approver_name" TEXT;

-- 4. Create Client PO tables
CREATE TABLE IF NOT EXISTS "client_pos" (
  "id" TEXT NOT NULL,
  "po_number" TEXT NOT NULL,
  "job_id" TEXT NOT NULL,
  "client_name" TEXT,
  "po_date" TIMESTAMP(3),
  "expiry_date" TIMESTAMP(3) NOT NULL,
  "po_value" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'LKR',
  "status" "ClientPoStatus" NOT NULL DEFAULT 'ACTIVE',
  "description" TEXT,
  "file_name" TEXT NOT NULL,
  "original_file_name" TEXT NOT NULL,
  "stored_file_name" TEXT NOT NULL,
  "bucket_name" TEXT NOT NULL DEFAULT 'client-pos',
  "storage_path" TEXT NOT NULL,
  "file_size" TEXT,
  "file_type" TEXT NOT NULL,
  "mime_type" TEXT,
  "file_url" TEXT,
  "file_hash" TEXT,
  "created_by_id" TEXT,
  "updated_by_id" TEXT,
  "cancelled_by_id" TEXT,
  "cancelled_at" TIMESTAMP(3),
  "cancellation_reason" TEXT,
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "client_pos_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "client_po_audit_logs" (
  "id" TEXT NOT NULL,
  "client_po_id" TEXT NOT NULL,
  "user_id" TEXT,
  "action" TEXT NOT NULL,
  "reason" TEXT,
  "previous_data" JSONB,
  "new_data" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "client_po_audit_logs_pkey" PRIMARY KEY ("id")
);

-- 5. Create Additional Cost Approval tables
CREATE TABLE IF NOT EXISTS "additional_cost_approvals" (
  "id" TEXT NOT NULL,
  "request_number" TEXT NOT NULL,
  "iou_id" TEXT NOT NULL,
  "settlement_id" TEXT NOT NULL,
  "settlement_expense_item_id" TEXT NOT NULL,
  "iou_requested_component_id" TEXT,
  "job_id" TEXT NOT NULL,
  "job_cost_category_id" TEXT,
  "job_cost_item_id" TEXT,
  "employee_id" TEXT NOT NULL,
  "component_name" TEXT NOT NULL,
  "is_unbudgeted" BOOLEAN NOT NULL DEFAULT false,
  "approved_iou_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "actual_expense_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "additional_amount_requested" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "approved_additional_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "rejected_additional_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  "status" "AdditionalCostApprovalStatus" NOT NULL DEFAULT 'PENDING',
  "decision_notes" TEXT,
  "rejection_reason" TEXT,
  "decided_by_id" TEXT,
  "decided_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "additional_cost_approvals_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "additional_cost_approval_histories" (
  "id" TEXT NOT NULL,
  "additional_cost_approval_id" TEXT NOT NULL,
  "user_id" TEXT,
  "action" TEXT NOT NULL,
  "previous_status" TEXT NOT NULL,
  "new_status" TEXT NOT NULL,
  "approved_amount" DECIMAL(18,2),
  "rejected_amount" DECIMAL(18,2),
  "reason" TEXT,
  "notes" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "additional_cost_approval_histories_pkey" PRIMARY KEY ("id")
);

-- 6. Create Configurable Multi-Stage Job Approval tables
CREATE TABLE IF NOT EXISTS "job_approval_workflows" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "stage_count" INTEGER NOT NULL,
  "is_default" BOOLEAN NOT NULL DEFAULT false,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by_id" TEXT,
  "updated_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "job_approval_workflows_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "job_approval_workflow_stages" (
  "id" TEXT NOT NULL,
  "workflow_id" TEXT NOT NULL,
  "stage_number" INTEGER NOT NULL,
  "stage_name" TEXT NOT NULL,
  "assigned_approver_id" TEXT,
  "substitute_approver_id" TEXT,
  "is_required" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "job_approval_workflow_stages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "job_approval_stage_instances" (
  "id" TEXT NOT NULL,
  "job_id" TEXT NOT NULL,
  "cycle_number" INTEGER NOT NULL DEFAULT 1,
  "workflow_id" TEXT,
  "workflow_name" TEXT NOT NULL,
  "stage_number" INTEGER NOT NULL,
  "stage_name" TEXT NOT NULL,
  "assigned_approver_id" TEXT,
  "assigned_approver_name" TEXT,
  "substitute_approver_id" TEXT,
  "substitute_approver_name" TEXT,
  "status" "JobApprovalStageStatus" NOT NULL DEFAULT 'WAITING',
  "decision" TEXT,
  "actual_reviewer_id" TEXT,
  "actual_reviewer_name" TEXT,
  "comments" TEXT,
  "rejection_reason" TEXT,
  "decided_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "job_approval_stage_instances_pkey" PRIMARY KEY ("id")
);

-- 7. Indexes & Uniques
CREATE INDEX IF NOT EXISTS "client_pos_job_id_deleted_at_idx" ON "client_pos"("job_id", "deleted_at");
CREATE INDEX IF NOT EXISTS "client_pos_po_number_deleted_at_idx" ON "client_pos"("po_number", "deleted_at");
CREATE INDEX IF NOT EXISTS "client_pos_expiry_date_deleted_at_idx" ON "client_pos"("expiry_date", "deleted_at");
CREATE INDEX IF NOT EXISTS "client_pos_status_deleted_at_idx" ON "client_pos"("status", "deleted_at");
CREATE INDEX IF NOT EXISTS "client_po_audit_logs_client_po_id_created_at_idx" ON "client_po_audit_logs"("client_po_id", "created_at");

CREATE UNIQUE INDEX IF NOT EXISTS "additional_cost_approvals_request_number_key" ON "additional_cost_approvals"("request_number");
CREATE UNIQUE INDEX IF NOT EXISTS "additional_cost_approvals_settlement_expense_item_id_key" ON "additional_cost_approvals"("settlement_expense_item_id");
CREATE INDEX IF NOT EXISTS "additional_cost_approvals_status_created_at_idx" ON "additional_cost_approvals"("status", "created_at");
CREATE INDEX IF NOT EXISTS "additional_cost_approvals_job_id_status_idx" ON "additional_cost_approvals"("job_id", "status");
CREATE INDEX IF NOT EXISTS "additional_cost_approvals_iou_id_status_idx" ON "additional_cost_approvals"("iou_id", "status");
CREATE INDEX IF NOT EXISTS "additional_cost_approvals_settlement_id_idx" ON "additional_cost_approvals"("settlement_id");
CREATE INDEX IF NOT EXISTS "additional_cost_approvals_employee_id_idx" ON "additional_cost_approvals"("employee_id");
CREATE INDEX IF NOT EXISTS "additional_cost_approval_histories_additional_cost_approval_id_created_at_idx" ON "additional_cost_approval_histories"("additional_cost_approval_id", "created_at");

CREATE INDEX IF NOT EXISTS "job_approval_workflows_is_active_is_default_idx" ON "job_approval_workflows"("is_active", "is_default");
CREATE UNIQUE INDEX IF NOT EXISTS "job_approval_workflow_stages_workflow_id_stage_number_key" ON "job_approval_workflow_stages"("workflow_id", "stage_number");
CREATE INDEX IF NOT EXISTS "job_approval_workflow_stages_assigned_approver_id_idx" ON "job_approval_workflow_stages"("assigned_approver_id");
CREATE INDEX IF NOT EXISTS "job_approval_workflow_stages_substitute_approver_id_idx" ON "job_approval_workflow_stages"("substitute_approver_id");

CREATE UNIQUE INDEX IF NOT EXISTS "job_approval_stage_instances_job_id_cycle_number_stage_number_key" ON "job_approval_stage_instances"("job_id", "cycle_number", "stage_number");
CREATE INDEX IF NOT EXISTS "job_approval_stage_instances_job_id_status_idx" ON "job_approval_stage_instances"("job_id", "status");
CREATE INDEX IF NOT EXISTS "job_approval_stage_instances_assigned_approver_id_status_idx" ON "job_approval_stage_instances"("assigned_approver_id", "status");
CREATE INDEX IF NOT EXISTS "job_approval_stage_instances_substitute_approver_id_status_idx" ON "job_approval_stage_instances"("substitute_approver_id", "status");

-- 8. Foreign Keys (Idempotent DO guards)
DO $$ BEGIN
  ALTER TABLE "jobs" ADD CONSTRAINT "jobs_approval_workflow_id_fkey"
    FOREIGN KEY ("approval_workflow_id") REFERENCES "job_approval_workflows"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "client_pos" ADD CONSTRAINT "client_pos_job_id_fkey"
    FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "client_pos" ADD CONSTRAINT "client_pos_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "client_pos" ADD CONSTRAINT "client_pos_updated_by_id_fkey"
    FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "client_pos" ADD CONSTRAINT "client_pos_cancelled_by_id_fkey"
    FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "client_po_audit_logs" ADD CONSTRAINT "client_po_audit_logs_client_po_id_fkey"
    FOREIGN KEY ("client_po_id") REFERENCES "client_pos"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "client_po_audit_logs" ADD CONSTRAINT "client_po_audit_logs_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "additional_cost_approvals" ADD CONSTRAINT "additional_cost_approvals_iou_id_fkey"
    FOREIGN KEY ("iou_id") REFERENCES "ious"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "additional_cost_approvals" ADD CONSTRAINT "additional_cost_approvals_settlement_id_fkey"
    FOREIGN KEY ("settlement_id") REFERENCES "iou_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "additional_cost_approvals" ADD CONSTRAINT "additional_cost_approvals_settlement_expense_item_id_fkey"
    FOREIGN KEY ("settlement_expense_item_id") REFERENCES "iou_settlement_expense_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "additional_cost_approvals" ADD CONSTRAINT "additional_cost_approvals_iou_requested_component_id_fkey"
    FOREIGN KEY ("iou_requested_component_id") REFERENCES "iou_requested_components"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "additional_cost_approvals" ADD CONSTRAINT "additional_cost_approvals_job_id_fkey"
    FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "additional_cost_approvals" ADD CONSTRAINT "additional_cost_approvals_job_cost_category_id_fkey"
    FOREIGN KEY ("job_cost_category_id") REFERENCES "job_cost_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "additional_cost_approvals" ADD CONSTRAINT "additional_cost_approvals_job_cost_item_id_fkey"
    FOREIGN KEY ("job_cost_item_id") REFERENCES "job_cost_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "additional_cost_approvals" ADD CONSTRAINT "additional_cost_approvals_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "additional_cost_approvals" ADD CONSTRAINT "additional_cost_approvals_decided_by_id_fkey"
    FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "additional_cost_approval_histories" ADD CONSTRAINT "additional_cost_approval_histories_additional_cost_approval_id_fkey"
    FOREIGN KEY ("additional_cost_approval_id") REFERENCES "additional_cost_approvals"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "additional_cost_approval_histories" ADD CONSTRAINT "additional_cost_approval_histories_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "job_approval_workflows" ADD CONSTRAINT "job_approval_workflows_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "job_approval_workflows" ADD CONSTRAINT "job_approval_workflows_updated_by_id_fkey"
    FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "job_approval_workflow_stages" ADD CONSTRAINT "job_approval_workflow_stages_workflow_id_fkey"
    FOREIGN KEY ("workflow_id") REFERENCES "job_approval_workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "job_approval_workflow_stages" ADD CONSTRAINT "job_approval_workflow_stages_assigned_approver_id_fkey"
    FOREIGN KEY ("assigned_approver_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "job_approval_workflow_stages" ADD CONSTRAINT "job_approval_workflow_stages_substitute_approver_id_fkey"
    FOREIGN KEY ("substitute_approver_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "job_approval_stage_instances" ADD CONSTRAINT "job_approval_stage_instances_job_id_fkey"
    FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "job_approval_stage_instances" ADD CONSTRAINT "job_approval_stage_instances_assigned_approver_id_fkey"
    FOREIGN KEY ("assigned_approver_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "job_approval_stage_instances" ADD CONSTRAINT "job_approval_stage_instances_substitute_approver_id_fkey"
    FOREIGN KEY ("substitute_approver_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "job_approval_stage_instances" ADD CONSTRAINT "job_approval_stage_instances_actual_reviewer_id_fkey"
    FOREIGN KEY ("actual_reviewer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
