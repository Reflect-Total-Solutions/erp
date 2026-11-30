import type { Metadata } from "next";
import { Suspense } from "react";
import { IouSettlementDetailsView } from "@/components/admin/views/iou-settlement-details-view";

export const metadata: Metadata = {
  title: "IOU Settlement Details — Reflect Total Solutions ERP",
  description:
    "Inspect IOU settlement expense lines, bill receipts, approval workflow, and audit logs.",
};

async function IouSettlementDetailsContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <IouSettlementDetailsView settlementId={id || ""} />;
}

export default function IouSettlementDetailsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading settlement details...
        </div>
      }
    >
      <IouSettlementDetailsContent params={params} />
    </Suspense>
  );
}
