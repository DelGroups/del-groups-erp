import { notFound } from "next/navigation";
import { isCostCentersEnabled } from "@/lib/features/costCenters";
import PageClient from "./page.client";

export const dynamic = "force-dynamic";

/** CC-1: analytic dimensions (Şöbə, Layihə, split rules); admins and can_manage_finance; a 404 while COST_CENTERS is off. */
export default function Page() {
  if (!isCostCentersEnabled()) notFound();
  return <PageClient />;
}
