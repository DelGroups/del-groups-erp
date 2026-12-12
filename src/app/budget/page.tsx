import { Suspense } from "react";
import { notFound } from "next/navigation";
import { isBudgetEnabled } from "@/lib/features/budget";
import PageClient from "./page.client";

export const dynamic = "force-dynamic";

/** B1: the yearly budget (cycles, the CEO board, a head's units); every RPC checks the user's rights. A 404 while BUDGET is off. */
export default function Page() {
  if (!isBudgetEnabled()) notFound();
  return (
    <Suspense>
      <PageClient />
    </Suspense>
  );
}
