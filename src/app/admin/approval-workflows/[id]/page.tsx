import type { Metadata } from "next";
import { Suspense } from "react";
import { ApprovalWorkflowDetailView } from "@/components/admin/views/approval-workflow-detail-view";

export const metadata: Metadata = {
  title: "Approval Workflow Details — Reflect Total Solutions ERP",
};

export default async function ApprovalWorkflowDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading Approval Workflow Details...
        </div>
      }
    >
      <ApprovalWorkflowDetailView workflowId={id} />
    </Suspense>
  );
}
