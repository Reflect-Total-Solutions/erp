import type { Metadata } from "next";
import { Suspense } from "react";
import { IouSettlementFormView } from "@/components/admin/views/iou-settlement-form-view";

export const metadata: Metadata = {
  title: "Edit IOU Settlement — Reflect Total Solutions ERP",
  description: "Modify an IOU settlement or submit edits for re-approval.",
};

async function EditSettlementContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <IouSettlementFormView settlementId={id || ""} />;
}

export default function EditIouSettlementPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading settlement editor...
        </div>
      }
    >
      <EditSettlementContent params={params} />
    </Suspense>
  );
}
