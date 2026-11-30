-- Additive migration: Dynamic Approval Stages & Approval Template Management System

-- 1. Create Enums
DO $$ BEGIN
  CREATE TYPE "StageApprovalRule" AS ENUM ('ANY_ONE', 'ALL_REQUIRED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ApprovalWorkflowStatus" AS ENUM ('IN_PROGRESS', 'APPROVED', 'REJECTED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ApprovalStageInstanceStatus" AS ENUM ('WAITING', 'PENDING', 'APPROVED', 'REJECTED', 'SKIPPED', 'SUPERSEDED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 2. Extend notifications table with optional approval_workflow_id
ALTER TABLE "notifications"
  ADD COLUMN IF NOT EXISTS "approval_workflow_id" TEXT;

-- 3. Create Template & Workflow Tables
CREATE TABLE IF NOT EXISTS "approval_templates" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "module_key" TEXT NOT NULL,
  "operation_key" TEXT NOT NULL,
  "description" TEXT,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "is_default" BOOLEAN NOT NULL DEFAULT false,
  "require_approval" BOOLEAN NOT NULL DEFAULT true,
  "created_by_id" TEXT,
  "updated_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "approval_templates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "approval_template_stages" (
  "id" TEXT NOT NULL,
  "template_id" TEXT NOT NULL,
  "stage_order" INTEGER NOT NULL,
  "stage_name" TEXT NOT NULL,
  "description" TEXT,
  "approval_rule" "StageApprovalRule" NOT NULL DEFAULT 'ANY_ONE',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "approval_template_stages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "approval_template_stage_approvers" (
  "id" TEXT NOT NULL,
  "template_stage_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "is_required" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "approval_template_stage_approvers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "approval_workflows" (
  "id" TEXT NOT NULL,
  "workflow_number" TEXT NOT NULL,
  "template_id" TEXT,
  "template_name_snapshot" TEXT NOT NULL,
  "module_key" TEXT NOT NULL,
  "operation_key" TEXT NOT NULL,
  "record_id" TEXT NOT NULL,
  "record_reference" TEXT NOT NULL,
  "record_title" TEXT,
  "record_link_url" TEXT,
  "job_id" TEXT,
  "cycle_number" INTEGER NOT NULL DEFAULT 1,
  "current_stage_order" INTEGER NOT NULL DEFAULT 1,
  "total_stages" INTEGER NOT NULL DEFAULT 1,
  "status" "ApprovalWorkflowStatus" NOT NULL DEFAULT 'IN_PROGRESS',
  "submitted_by_id" TEXT,
  "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  "rejected_by_id" TEXT,
  "rejected_at" TIMESTAMP(3),
  "rejection_reason" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "approval_workflows_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "approval_workflow_stages" (
  "id" TEXT NOT NULL,
  "workflow_id" TEXT NOT NULL,
  "stage_order" INTEGER NOT NULL,
  "stage_name" TEXT NOT NULL,
  "description" TEXT,
  "approval_rule" "StageApprovalRule" NOT NULL DEFAULT 'ANY_ONE',
  "status" "ApprovalStageInstanceStatus" NOT NULL DEFAULT 'WAITING',
  "activated_at" TIMESTAMP(3),
  "completed_at" TIMESTAMP(3),
  "decided_by_summary" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "approval_workflow_stages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "approval_workflow_approvers" (
  "id" TEXT NOT NULL,
  "workflow_stage_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "user_name_snapshot" TEXT NOT NULL,
  "user_email_snapshot" TEXT,
  "has_approved" BOOLEAN NOT NULL DEFAULT false,
  "has_rejected" BOOLEAN NOT NULL DEFAULT false,
  "decision" TEXT,
  "comment" TEXT,
  "decided_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "approval_workflow_approvers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "approval_action_histories" (
  "id" TEXT NOT NULL,
  "workflow_id" TEXT NOT NULL,
  "workflow_stage_id" TEXT,
  "stage_order" INTEGER,
  "stage_name" TEXT,
  "actor_user_id" TEXT,
  "actor_name_snapshot" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "comment" TEXT,
  "previous_status" TEXT NOT NULL,
  "new_status" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "approval_action_histories_pkey" PRIMARY KEY ("id")
);

-- 4. Indexes & Uniques
CREATE INDEX IF NOT EXISTS "approval_templates_module_key_operation_key_is_active_idx"
  ON "approval_templates"("module_key", "operation_key", "is_active");
CREATE INDEX IF NOT EXISTS "approval_templates_is_default_is_active_idx"
  ON "approval_templates"("is_default", "is_active");

CREATE UNIQUE INDEX IF NOT EXISTS "approval_template_stages_template_id_stage_order_key"
  ON "approval_template_stages"("template_id", "stage_order");
CREATE INDEX IF NOT EXISTS "approval_template_stages_template_id_is_active_idx"
  ON "approval_template_stages"("template_id", "is_active");

CREATE UNIQUE INDEX IF NOT EXISTS "approval_template_stage_approvers_template_stage_id_user_id_key"
  ON "approval_template_stage_approvers"("template_stage_id", "user_id");
CREATE INDEX IF NOT EXISTS "approval_template_stage_approvers_user_id_idx"
  ON "approval_template_stage_approvers"("user_id");

CREATE UNIQUE INDEX IF NOT EXISTS "approval_workflows_workflow_number_key"
  ON "approval_workflows"("workflow_number");
CREATE UNIQUE INDEX IF NOT EXISTS "approval_workflows_module_key_operation_key_record_id_cycle_number_key"
  ON "approval_workflows"("module_key", "operation_key", "record_id", "cycle_number");
CREATE INDEX IF NOT EXISTS "approval_workflows_status_created_at_idx"
  ON "approval_workflows"("status", "created_at");
CREATE INDEX IF NOT EXISTS "approval_workflows_module_key_operation_key_status_idx"
  ON "approval_workflows"("module_key", "operation_key", "status");
CREATE INDEX IF NOT EXISTS "approval_workflows_record_id_idx"
  ON "approval_workflows"("record_id");
CREATE INDEX IF NOT EXISTS "approval_workflows_job_id_idx"
  ON "approval_workflows"("job_id");
CREATE INDEX IF NOT EXISTS "approval_workflows_submitted_by_id_idx"
  ON "approval_workflows"("submitted_by_id");

CREATE UNIQUE INDEX IF NOT EXISTS "approval_workflow_stages_workflow_id_stage_order_key"
  ON "approval_workflow_stages"("workflow_id", "stage_order");
CREATE INDEX IF NOT EXISTS "approval_workflow_stages_workflow_id_status_idx"
  ON "approval_workflow_stages"("workflow_id", "status");

CREATE UNIQUE INDEX IF NOT EXISTS "approval_workflow_approvers_workflow_stage_id_user_id_key"
  ON "approval_workflow_approvers"("workflow_stage_id", "user_id");
CREATE INDEX IF NOT EXISTS "approval_workflow_approvers_user_id_has_approved_has_rejected_idx"
  ON "approval_workflow_approvers"("user_id", "has_approved", "has_rejected");

CREATE INDEX IF NOT EXISTS "approval_action_histories_workflow_id_created_at_idx"
  ON "approval_action_histories"("workflow_id", "created_at");
CREATE INDEX IF NOT EXISTS "approval_action_histories_actor_user_id_created_at_idx"
  ON "approval_action_histories"("actor_user_id", "created_at");

-- 5. Foreign Keys
DO $$ BEGIN
  ALTER TABLE "notifications" ADD CONSTRAINT "notifications_approval_workflow_id_fkey"
    FOREIGN KEY ("approval_workflow_id") REFERENCES "approval_workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "approval_templates" ADD CONSTRAINT "approval_templates_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "approval_templates" ADD CONSTRAINT "approval_templates_updated_by_id_fkey"
    FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "approval_template_stages" ADD CONSTRAINT "approval_template_stages_template_id_fkey"
    FOREIGN KEY ("template_id") REFERENCES "approval_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "approval_template_stage_approvers" ADD CONSTRAINT "approval_template_stage_approvers_template_stage_id_fkey"
    FOREIGN KEY ("template_stage_id") REFERENCES "approval_template_stages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "approval_template_stage_approvers" ADD CONSTRAINT "approval_template_stage_approvers_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "approval_workflows" ADD CONSTRAINT "approval_workflows_template_id_fkey"
    FOREIGN KEY ("template_id") REFERENCES "approval_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "approval_workflows" ADD CONSTRAINT "approval_workflows_job_id_fkey"
    FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "approval_workflows" ADD CONSTRAINT "approval_workflows_submitted_by_id_fkey"
    FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "approval_workflows" ADD CONSTRAINT "approval_workflows_rejected_by_id_fkey"
    FOREIGN KEY ("rejected_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "approval_workflow_stages" ADD CONSTRAINT "approval_workflow_stages_workflow_id_fkey"
    FOREIGN KEY ("workflow_id") REFERENCES "approval_workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "approval_workflow_approvers" ADD CONSTRAINT "approval_workflow_approvers_workflow_stage_id_fkey"
    FOREIGN KEY ("workflow_stage_id") REFERENCES "approval_workflow_stages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "approval_workflow_approvers" ADD CONSTRAINT "approval_workflow_approvers_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "approval_action_histories" ADD CONSTRAINT "approval_action_histories_workflow_id_fkey"
    FOREIGN KEY ("workflow_id") REFERENCES "approval_workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "approval_action_histories" ADD CONSTRAINT "approval_action_histories_workflow_stage_id_fkey"
    FOREIGN KEY ("workflow_stage_id") REFERENCES "approval_workflow_stages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "approval_action_histories" ADD CONSTRAINT "approval_action_histories_actor_user_id_fkey"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
