-- Add relational linking between IOU Requests and individual Job Cost Categories / Items

CREATE TABLE IF NOT EXISTS "iou_requested_components" (
    "id" TEXT NOT NULL,
    "iou_id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "job_cost_category_id" TEXT,
    "job_cost_item_id" TEXT NOT NULL,
    "category_name" TEXT NOT NULL,
    "item_number" INTEGER,
    "item_description" TEXT NOT NULL,
    "rc_nrc" TEXT,
    "estimated_quantity" DECIMAL(18,4) NOT NULL DEFAULT 1,
    "estimated_rate" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "estimated_total_cost" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "iou_requested_components_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "iou_requested_components_iou_id_job_cost_item_id_key" ON "iou_requested_components"("iou_id", "job_cost_item_id");
CREATE INDEX IF NOT EXISTS "iou_requested_components_iou_id_idx" ON "iou_requested_components"("iou_id");
CREATE INDEX IF NOT EXISTS "iou_requested_components_job_id_idx" ON "iou_requested_components"("job_id");
CREATE INDEX IF NOT EXISTS "iou_requested_components_job_cost_category_id_idx" ON "iou_requested_components"("job_cost_category_id");
CREATE INDEX IF NOT EXISTS "iou_requested_components_job_cost_item_id_idx" ON "iou_requested_components"("job_cost_item_id");

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_requested_components_iou_id_fkey') THEN
        ALTER TABLE "iou_requested_components"
            ADD CONSTRAINT "iou_requested_components_iou_id_fkey"
            FOREIGN KEY ("iou_id") REFERENCES "ious"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_requested_components_job_id_fkey') THEN
        ALTER TABLE "iou_requested_components"
            ADD CONSTRAINT "iou_requested_components_job_id_fkey"
            FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_requested_components_job_cost_category_id_fkey') THEN
        ALTER TABLE "iou_requested_components"
            ADD CONSTRAINT "iou_requested_components_job_cost_category_id_fkey"
            FOREIGN KEY ("job_cost_category_id") REFERENCES "job_cost_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'iou_requested_components_job_cost_item_id_fkey') THEN
        ALTER TABLE "iou_requested_components"
            ADD CONSTRAINT "iou_requested_components_job_cost_item_id_fkey"
            FOREIGN KEY ("job_cost_item_id") REFERENCES "job_cost_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;
