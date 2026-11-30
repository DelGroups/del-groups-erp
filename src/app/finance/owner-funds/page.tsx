import { notFound } from "next/navigation";
import { OwnerFundsPage } from "@/modules/accounting/pages";
import { isOwnerFundsEnabled } from "@/lib/features/ownerFunds";

export const dynamic = "force-dynamic";

/** OWN-1: owner / founder money; a 404 while OWNER_FUNDS is off (the route needs can_view_finance). */
export default function Page() {
  if (!isOwnerFundsEnabled()) notFound();
  return <OwnerFundsPage />;
}
