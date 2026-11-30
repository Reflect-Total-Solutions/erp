import { TableSkeleton } from "@/components/ui/loading/table-skeleton";

export default function IouSettlementsLoading() {
  return (
    <div className="space-y-4">
      <div className="h-12 bg-slate-100 rounded-xl animate-pulse" />
      <TableSkeleton rows={6} columns={8} />
    </div>
  );
}
