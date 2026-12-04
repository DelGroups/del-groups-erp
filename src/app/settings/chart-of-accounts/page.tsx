import { notFound } from "next/navigation";
import { isCoaSettingsEnabled } from "@/lib/features/coaSettings";
import PageClient from "./page.client";

export const dynamic = "force-dynamic";

/** COA-4: the chart of accounts settings (admins and can_manage_finance); a 404 while COA_SETTINGS is off. */
export default function Page() {
  if (!isCoaSettingsEnabled()) notFound();
  return <PageClient />;
}
