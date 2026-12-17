import { redirect } from "next/navigation";

export default function AdminRosterTimesheetsPage() {
  redirect("/admin/scheduling?view=timesheets");
}
