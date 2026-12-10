import type { Metadata } from "next";
import { EmployeeReimbursementsView } from "@/components/admin/views/employee-reimbursements-view";

export const metadata: Metadata = {
  title: "Employee Reimbursements — Reflect Total Solutions ERP",
  description:
    "Track employee personal money spent on Job IOUs, partial repayments, and outstanding reimbursement payables.",
};

export default function EmployeeReimbursementsPage() {
  return <EmployeeReimbursementsView />;
}
