import type { Metadata } from "next";
import { Suspense } from "react";
import { IouDetailsView } from "@/components/admin/views/iou-details-view";

export const metadata: Metadata = {
  title: "IOU Details — Reflect Total Solutions ERP",
  description:
    "Inspect IOU approval history, issued funds, settlement breakdown, cash returns, and audit trail.",
};

async function IouDetailsContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <IouDetailsView iouId={id || ""} />;
}

export default function IouDetailsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">Loading IOU details...</div>
      }
    >
      <IouDetailsContent params={params} />
    </Suspense>
  );
}
