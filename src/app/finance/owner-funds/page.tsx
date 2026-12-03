import { notFound } from "next/navigation";
import { isFounder1cEnabled } from "@/lib/features/founder1c";
import { isOwnerFundsEnabled } from "@/lib/features/ownerFunds";
import OwnerFundsClient from "./page.client";

export const dynamic = "force-dynamic";

/**
 * OWN-1: owner / founder money; a 404 while OWNER_FUNDS is off (the route needs can_view_finance).
 * COA-5: FOUNDER_1C on shows the founder operations the 1C way.
 */
export default function Page() {
  if (!isOwnerFundsEnabled()) notFound();
  return <OwnerFundsClient founder1c={isFounder1cEnabled()} />;
}
