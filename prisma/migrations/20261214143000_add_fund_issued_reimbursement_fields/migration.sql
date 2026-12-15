-- Additive Migration: Fund Issued tracking per IOU component (`issued_amount`)
-- and explicit `actual_fund_issued` + `employee_personal_contribution` on `employee_reimbursements`.

ALTER TABLE "iou_requested_components"
  ADD COLUMN IF NOT EXISTS "issued_amount" DECIMAL(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "employee_reimbursements"
  ADD COLUMN IF NOT EXISTS "actual_fund_issued" DECIMAL(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "employee_personal_contribution" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- Backfill single-component issued IOUs safely without mutating other records
WITH comp_counts AS (
  SELECT "iou_id", COUNT(*) AS cnt
  FROM "iou_requested_components"
  GROUP BY "iou_id"
)
UPDATE "iou_requested_components" rc
SET "issued_amount" = u."amount_issued"
FROM "ious" u
JOIN comp_counts cc ON cc."iou_id" = u."id"
WHERE rc."iou_id" = u."id"
  AND rc."issued_amount" = 0
  AND u."amount_issued" > 0
  AND cc.cnt = 1;

-- For multi-component issued IOUs where approved_amount matches amount_issued, preserve approved_amount as issued_amount
UPDATE "iou_requested_components" rc
SET "issued_amount" = rc."approved_amount"
FROM "ious" u
WHERE rc."iou_id" = u."id"
  AND rc."issued_amount" = 0
  AND u."amount_issued" > 0
  AND u."amount_issued" = u."amount_approved"
  AND rc."approved_amount" > 0;

-- Backfill employee_reimbursements.actual_fund_issued and employee_personal_contribution safely
UPDATE "employee_reimbursements" er
SET
  "actual_fund_issued" = CASE
    WHEN er."actual_fund_issued" > 0 THEN er."actual_fund_issued"
    WHEN COALESCE(rc."issued_amount", 0) > 0 THEN rc."issued_amount"
    ELSE GREATEST(er."actual_settlement_expense" - er."reimbursement_amount", 0)
  END,
  "employee_personal_contribution" = CASE
    WHEN er."employee_personal_contribution" > 0 THEN er."employee_personal_contribution"
    ELSE er."reimbursement_amount"
  END
FROM "iou_requested_components" rc
WHERE er."iou_requested_component_id" = rc."id";

UPDATE "employee_reimbursements"
SET
  "actual_fund_issued" = CASE
    WHEN "actual_fund_issued" > 0 THEN "actual_fund_issued"
    ELSE GREATEST("actual_settlement_expense" - "reimbursement_amount", 0)
  END,
  "employee_personal_contribution" = CASE
    WHEN "employee_personal_contribution" > 0 THEN "employee_personal_contribution"
    ELSE "reimbursement_amount"
  END
WHERE "iou_requested_component_id" IS NULL;
