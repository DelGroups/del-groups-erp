import { Suspense } from "react";
import { notFound } from "next/navigation";
import { isCostCentersEnabled } from "@/lib/features/costCenters";
import PageClient from "./page.client";

export const dynamic = "force-dynamic";

/** CC-4: give old posted documents a Şöbə / Layihə in bulk; admins and can_manage_finance; a 404 while COST_CENTERS is off. */
export default function Page() {
  if (!isCostCentersEnabled()) notFound();
  return (
    <Suspense>
      <PageClient />
    </Suspense>
  );
}
