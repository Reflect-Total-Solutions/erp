import type { Metadata } from "next";
import { Suspense } from "react";
import { ClientPosListView } from "@/components/admin/views/client-pos-list-view";

export const metadata: Metadata = {
  title: "Client PO Management — Reflect Total Solutions ERP",
  description:
    "Manage customer Purchase Orders linked to approved Jobs, store original PO documents, and monitor expiry dates.",
};

async function ClientPosContent({
  searchParams,
}: {
  searchParams: Promise<{ jobId?: string }>;
}) {
  const sp = await searchParams;
  return <ClientPosListView initialJobId={sp?.jobId || ""} />;
}

export default function ClientPosPage({
  searchParams,
}: {
  searchParams: Promise<{ jobId?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading Client PO Management...
        </div>
      }
    >
      <ClientPosContent searchParams={searchParams} />
    </Suspense>
  );
}
