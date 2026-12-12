import { notFound } from "next/navigation";
import { isOrgChartEnabled } from "@/lib/features/orgChart";
import OrgChartPageClient from "./page.client";

export const dynamic = "force-dynamic";

/** ORG-1: HR › organisation chart; a 404 while ORG_CHART is off (the route needs can_view_hr). */
export default function Page() {
  if (!isOrgChartEnabled()) notFound();
  return <OrgChartPageClient />;
}
