import type { Metadata } from "next";
import { Suspense } from "react";
import { IouSettlementsListView } from "@/components/admin/views/iou-settlements-list-view";

export const metadata: Metadata = {
  title: "IOU Settlement — Reflect Total Solutions ERP",
  description:
    "Record, submit, and approve actual expense settlements against issued IOUs.",
};

async function IouSettlementsContent({
  searchParams,
}: {
  searchParams: Promise<{ iouId?: string | string[]; jobId?: string | string[] }>;
}) {
  const sp = await searchParams;
  const initialIouId = Array.isArray(sp?.iouId) ? sp.iouId[0] : sp?.iouId;
  const initialJobId = Array.isArray(sp?.jobId) ? sp.jobId[0] : sp?.jobId;

  return (
    <IouSettlementsListView
      initialIouId={initialIouId}
      initialJobId={initialJobId}
    />
  );
}

export default function IouSettlementsPage({
  searchParams,
}: {
  searchParams: Promise<{ iouId?: string | string[]; jobId?: string | string[] }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading IOU Settlements...
        </div>
      }
    >
      <IouSettlementsContent searchParams={searchParams} />
    </Suspense>
  );
}
