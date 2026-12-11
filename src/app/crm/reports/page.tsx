import { notFound } from "next/navigation";
import { isNewCrmEnabled } from "@/lib/features/newCrm";
import NewCrmPage from "../newCrmPage.client";

export const dynamic = "force-dynamic";

/** CRM reports: funnel, forecast, win rate, lost reasons, targets (prompt 21). 404 unless NEW_CRM is on. */
export default function CrmReportsPage() {
  if (!isNewCrmEnabled()) notFound();
  return <NewCrmPage screen="reports" />;
}
