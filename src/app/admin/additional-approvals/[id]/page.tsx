import type { Metadata } from "next";
import { Suspense } from "react";
import { AdditionalApprovalDetailsView } from "@/components/admin/views/additional-approval-details-view";

export const metadata: Metadata = {
  title: "Additional Cost Request Details — Reflect Total Solutions ERP",
  description: "Inspect IOU overrun comparison, receipt evidence, and decision history.",
};

async function AdditionalApprovalContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <AdditionalApprovalDetailsView requestId={id} />;
}

export default function AdditionalApprovalDetailsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading Overrun Request...
        </div>
      }
    >
      <AdditionalApprovalContent params={params} />
    </Suspense>
  );
}
