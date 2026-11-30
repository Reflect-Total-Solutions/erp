import type { Metadata } from "next";
import { Suspense } from "react";
import { IouSettlementFormView } from "@/components/admin/views/iou-settlement-form-view";

export const metadata: Metadata = {
  title: "Create IOU Settlement — Reflect Total Solutions ERP",
  description:
    "Settle an issued IOU with Job cost component mapping, unbudgeted items, and bill uploads.",
};

async function CreateSettlementContent({
  searchParams,
}: {
  searchParams: Promise<{ iouId?: string | string[] }>;
}) {
  const sp = await searchParams;
  const initialIouId = Array.isArray(sp?.iouId) ? sp.iouId[0] : sp?.iouId;

  return <IouSettlementFormView initialIouId={initialIouId || ""} />;
}

export default function CreateIouSettlementPage({
  searchParams,
}: {
  searchParams: Promise<{ iouId?: string | string[] }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading IOU Settlement form...
        </div>
      }
    >
      <CreateSettlementContent searchParams={searchParams} />
    </Suspense>
  );
}
