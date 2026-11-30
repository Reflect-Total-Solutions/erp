import type { Metadata } from "next";
import { Suspense } from "react";
import { IousListView } from "@/components/admin/views/ious-list-view";

export const metadata: Metadata = {
  title: "IOU Management — Reflect Total Solutions ERP",
  description:
    "Create, approve, issue, and track employee cash advances (IOUs) linked to Jobs.",
};

async function IousListContent({
  searchParams,
}: {
  searchParams: Promise<{ jobId?: string | string[]; status?: string | string[] }>;
}) {
  const sp = await searchParams;
  const initialJobId = Array.isArray(sp?.jobId) ? sp.jobId[0] : sp?.jobId;
  const initialStatus = Array.isArray(sp?.status) ? sp.status[0] : sp?.status;

  return <IousListView initialJobId={initialJobId} initialStatus={initialStatus} />;
}

export default function IousPage({
  searchParams,
}: {
  searchParams: Promise<{ jobId?: string | string[]; status?: string | string[] }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">Loading IOU Management...</div>
      }
    >
      <IousListContent searchParams={searchParams} />
    </Suspense>
  );
}
