import { Suspense } from "react";
import { notFound } from "next/navigation";
import { PlByDimensionPage } from "@/modules/accounting/pages";
import { isCostCentersEnabled } from "@/lib/features/costCenters";

export const dynamic = "force-dynamic";

/**
 * CC-3: the P&L by Şöbə / Layihə; a 404 while COST_CENTERS is off. It has no route permission of its own: unit heads
 * open it without the finance rights, and the report RPCs decide what each user sees (finance and admins everything,
 * a unit head their units, anyone else a refusal).
 */
export default function Page() {
  if (!isCostCentersEnabled()) notFound();
  return (
    <Suspense fallback={null}>
      <PlByDimensionPage />
    </Suspense>
  );
}
