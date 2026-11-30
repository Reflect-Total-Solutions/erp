import type { Metadata } from "next";
import { Suspense } from "react";
import { AdditionalApprovalsListView } from "@/components/admin/views/additional-approvals-list-view";

export const metadata: Metadata = {
  title: "Additional Approval (IOU Overruns) — Reflect Total Solutions ERP",
  description:
    "Review, approve, partially approve, or reject IOU settlement expenses exceeding approved component allocations.",
};

export default function AdditionalApprovalsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading Additional Approvals...
        </div>
      }
    >
      <AdditionalApprovalsListView />
    </Suspense>
  );
}
