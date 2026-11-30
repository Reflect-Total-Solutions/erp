import { redirect } from "next/navigation";

export default function LegacyJobApprovalSettingsRedirectPage() {
  redirect("/admin/approval-stages");
}
