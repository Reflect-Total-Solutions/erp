-- Additive Migration: Individual Expense-Level Approval & Rejection in IOU Settlements

ALTER TYPE "IouSettlementStatus" ADD VALUE IF NOT EXISTS 'PARTIALLY_APPROVED';

DO $$
BEGIN
  CREATE TYPE "IouSettlementItemApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "iou_settlements"
  ADD COLUMN IF NOT EXISTS "approved_expense_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "rejected_expense_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "pending_expense_amount" DECIMAL(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "iou_settlement_expense_items"
  ADD COLUMN IF NOT EXISTS "approval_status" "IouSettlementItemApprovalStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "approved_by_id" TEXT,
  ADD COLUMN IF NOT EXISTS "approved_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "rejected_by_id" TEXT,
  ADD COLUMN IF NOT EXISTS "rejected_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "decided_by_id" TEXT,
  ADD COLUMN IF NOT EXISTS "decided_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "approver_comment" TEXT;

CREATE INDEX IF NOT EXISTS "iou_settlement_expense_items_settlement_id_approval_status_idx"
  ON "iou_settlement_expense_items"("settlement_id", "approval_status");

DO $$
BEGIN
  ALTER TABLE "iou_settlement_expense_items"
    ADD CONSTRAINT "iou_settlement_expense_items_approved_by_id_fkey"
    FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "iou_settlement_expense_items"
    ADD CONSTRAINT "iou_settlement_expense_items_rejected_by_id_fkey"
    FOREIGN KEY ("rejected_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "iou_settlement_expense_items"
    ADD CONSTRAINT "iou_settlement_expense_items_decided_by_id_fkey"
    FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "iou_settlement_expense_approval_histories" (
  "id" TEXT NOT NULL,
  "settlement_id" TEXT NOT NULL,
  "expense_item_id" TEXT NOT NULL,
  "workflow_id" TEXT,
  "workflow_stage_order" INTEGER,
  "workflow_stage_name" TEXT,
  "approver_user_id" TEXT,
  "approver_name_snapshot" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "comment" TEXT,
  "previous_status" TEXT NOT NULL,
  "new_status" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "iou_settlement_expense_approval_histories_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "iou_settlement_expense_approval_histories_settlement_id_created_at_idx"
  ON "iou_settlement_expense_approval_histories"("settlement_id", "created_at");

CREATE INDEX IF NOT EXISTS "iou_settlement_expense_approval_histories_expense_item_id_created_at_idx"
  ON "iou_settlement_expense_approval_histories"("expense_item_id", "created_at");

CREATE INDEX IF NOT EXISTS "iou_settlement_expense_approval_histories_approver_user_id_idx"
  ON "iou_settlement_expense_approval_histories"("approver_user_id");

DO $$
BEGIN
  ALTER TABLE "iou_settlement_expense_approval_histories"
    ADD CONSTRAINT "iou_settlement_expense_approval_histories_settlement_id_fkey"
    FOREIGN KEY ("settlement_id") REFERENCES "iou_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "iou_settlement_expense_approval_histories"
    ADD CONSTRAINT "iou_settlement_expense_approval_histories_expense_item_id_fkey"
    FOREIGN KEY ("expense_item_id") REFERENCES "iou_settlement_expense_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "iou_settlement_expense_approval_histories"
    ADD CONSTRAINT "iou_settlement_expense_approval_histories_approver_user_id_fkey"
    FOREIGN KEY ("approver_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Backfill pre-existing finalized settlements safely without altering historical values
UPDATE "iou_settlement_expense_items" item
SET
  "approval_status" = 'APPROVED'::"IouSettlementItemApprovalStatus",
  "approved_by_id" = s."approved_by_id",
  "approved_at" = COALESCE(s."approved_at", s."updated_at"),
  "decided_by_id" = s."approved_by_id",
  "decided_at" = COALESCE(s."approved_at", s."updated_at")
FROM "iou_settlements" s
WHERE item."settlement_id" = s."id"
  AND s."status"::text = 'APPROVED'
  AND item."approval_status" = 'PENDING'::"IouSettlementItemApprovalStatus";

UPDATE "iou_settlement_expense_items" item
SET
  "approval_status" = 'REJECTED'::"IouSettlementItemApprovalStatus",
  "rejected_by_id" = s."rejected_by_id",
  "rejected_at" = COALESCE(s."rejected_at", s."updated_at"),
  "decided_by_id" = s."rejected_by_id",
  "decided_at" = COALESCE(s."rejected_at", s."updated_at"),
  "approver_comment" = COALESCE(item."approver_comment", s."rejection_reason")
FROM "iou_settlements" s
WHERE item."settlement_id" = s."id"
  AND s."status"::text = 'REJECTED'
  AND item."approval_status" = 'PENDING'::"IouSettlementItemApprovalStatus";

-- Backfill approved / rejected / pending totals on iou_settlements
UPDATE "iou_settlements" s
SET
  "approved_expense_amount" = COALESCE((
    SELECT SUM(i."amount") FROM "iou_settlement_expense_items" i
    WHERE i."settlement_id" = s."id" AND i."status" = 'ACTIVE' AND i."approval_status" = 'APPROVED'::"IouSettlementItemApprovalStatus"
  ), 0),
  "rejected_expense_amount" = COALESCE((
    SELECT SUM(i."amount") FROM "iou_settlement_expense_items" i
    WHERE i."settlement_id" = s."id" AND i."status" = 'ACTIVE' AND i."approval_status" = 'REJECTED'::"IouSettlementItemApprovalStatus"
  ), 0),
  "pending_expense_amount" = COALESCE((
    SELECT SUM(i."amount") FROM "iou_settlement_expense_items" i
    WHERE i."settlement_id" = s."id" AND i."status" = 'ACTIVE' AND i."approval_status" = 'PENDING'::"IouSettlementItemApprovalStatus"
  ), 0);
