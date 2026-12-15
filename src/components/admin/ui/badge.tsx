import React from "react";
import { cn } from "@/lib/utils";
import { JobStatus, InvoiceStatus, ExcelFileStatus } from "@/types/admin";

interface BadgeProps {
  children: React.ReactNode;
  variant?: "default" | "success" | "warning" | "danger" | "info" | "neutral" | "outline";
  className?: string;
}

export function Badge({ children, variant = "default", className }: BadgeProps) {
  const variantStyles = {
    default: "bg-blue-50 text-blue-700 border-blue-200/80",
    success: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
    warning: "bg-amber-50 text-amber-700 border-amber-200/80",
    danger: "bg-rose-50 text-rose-700 border-rose-200/80",
    info: "bg-sky-50 text-sky-700 border-sky-200/80",
    neutral: "bg-slate-100 text-slate-700 border-slate-200",
    outline: "bg-transparent text-slate-600 border-slate-300",
  };

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide transition-colors",
        variantStyles[variant],
        className
      )}
    >
      <span
        className={cn(
          "h-1.5 w-1.5 rounded-full",
          variant === "success" && "bg-emerald-500",
          variant === "warning" && "bg-amber-500",
          variant === "danger" && "bg-rose-500",
          variant === "info" && "bg-sky-500",
          variant === "default" && "bg-blue-500",
          variant === "neutral" && "bg-slate-400",
          variant === "outline" && "bg-slate-400"
        )}
      />
      {children}
    </span>
  );
}

export function StatusBadge({ status }: { status: JobStatus | InvoiceStatus | ExcelFileStatus | string }) {
  const raw = String(status || "").trim();
  const norm = raw.toLowerCase();

  if (norm === "pending_approval" || norm === "pending approval") {
    return <Badge variant="warning">Pending Approval</Badge>;
  }
  if (norm === "pending") {
    return <Badge variant="warning">Pending</Badge>;
  }
  if (norm === "approved") {
    return <Badge variant="success">Approved</Badge>;
  }
  if (norm === "partially_approved" || norm === "partially approved") {
    return <Badge variant="info">Partially Approved</Badge>;
  }
  if (norm === "issued") {
    return <Badge variant="default">Issued</Badge>;
  }
  if (norm === "rejected") {
    return <Badge variant="danger">Rejected</Badge>;
  }
  if (norm === "cancelled") {
    return <Badge variant="danger">Cancelled</Badge>;
  }
  if (norm === "unpaid") {
    return <Badge variant="warning">Unpaid</Badge>;
  }
  if (norm === "partially_paid" || norm === "partially paid" || norm === "partial") {
    return <Badge variant="info">Partially Paid</Badge>;
  }
  if (norm === "overdue") {
    return <Badge variant="danger">Overdue</Badge>;
  }
  if (norm === "reversed") {
    return <Badge variant="danger">Reversed</Badge>;
  }
  if (norm === "success") {
    return <Badge variant="success">Completed</Badge>;
  }
  if (norm === "paid") {
    return <Badge variant="success">Paid</Badge>;
  }
  if (norm === "submitted") {
    return <Badge variant="info">Submitted</Badge>;
  }
  if (norm === "partially_settled" || norm === "partially settled") {
    return <Badge variant="warning">Partially Settled</Badge>;
  }
  if (norm === "awaiting_reimbursement" || norm === "awaiting reimbursement") {
    return <Badge variant="info">Awaiting Reimbursement</Badge>;
  }
  if (norm === "settled") {
    return <Badge variant="success">Settled</Badge>;
  }
  if (norm === "recorded") {
    return <Badge variant="success">Recorded</Badge>;
  }
  if (norm === "draft") {
    return <Badge variant="neutral">Draft</Badge>;
  }
  if (norm === "invoice_generated" || norm === "invoice generated") {
    return <Badge variant="info">Invoice Generated</Badge>;
  }
  if (norm.includes("reject")) {
    return <Badge variant="danger">{raw}</Badge>;
  }
  if (norm === "active" || norm === "processed") {
    return <Badge variant="success">{raw}</Badge>;
  }
  if (norm.includes("pending")) {
    return <Badge variant="warning">{raw}</Badge>;
  }
  if (norm.includes("issued")) {
    return <Badge variant="default">{raw}</Badge>;
  }
  if (norm.includes("review") || norm.includes("analyz")) {
    return <Badge variant="info">{raw}</Badge>;
  }

  return <Badge variant="neutral">{raw}</Badge>;
}
