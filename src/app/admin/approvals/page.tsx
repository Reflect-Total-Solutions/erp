import type { Metadata } from "next";
import { Suspense } from "react";
import { ApprovalsView } from "@/components/admin/views/approvals-view";

export const metadata: Metadata = {
  title: "Cost Approval Center (Jobs & Purchase Orders) — Reflect Total Solutions ERP",
  description:
    "Cost Approval queue: review, authorize, reject, or manage pending project cost quotations and Purchase Orders.",
};

export default function ApprovalsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading Cost Approval Center...
        </div>
      }
    >
      <ApprovalsView />
    </Suspense>
  );
}
