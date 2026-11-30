import type { Metadata } from "next";
import { Suspense } from "react";
import { ApprovalStagesView } from "@/components/admin/views/approval-stages-view";

export const metadata: Metadata = {
  title: "Approval Stages & Workflow Templates — Reflect Total Solutions ERP",
  description:
    "Configure dynamic, multi-stage approval workflows with customizable stages, rules, and approvers across all ERP modules.",
};

export default function ApprovalStagesPage() {
  return (
    <Suspense
      fallback={
        <div className="p-8 text-center text-xs text-slate-500">
          Loading Approval Stages Configuration...
        </div>
      }
    >
      <ApprovalStagesView />
    </Suspense>
  );
}
