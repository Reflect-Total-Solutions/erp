import type { Metadata } from "next";
import { Suspense } from "react";
import { ClientPoDetailsView } from "@/components/admin/views/client-po-details-view";

export const metadata: Metadata = {
  title: "Client PO Details — Reflect Total Solutions ERP",
  description: "Inspect Client PO details, download original customer PO document, and view audit trail.",
};

async function ClientPoDetailsContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ClientPoDetailsView clientPoId={id} />;
}

export default function ClientPoDetailsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading Client PO Details...
        </div>
      }
    >
      <ClientPoDetailsContent params={params} />
    </Suspense>
  );
}
