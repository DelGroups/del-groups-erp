import { notFound } from "next/navigation";
import { CashTransfersPage } from "@/modules/accounting/pages";
import { isCashTransfersEnabled } from "@/lib/features/cashTransfers";

export const dynamic = "force-dynamic";

/** TR-1: transfers between cash and bank accounts; a 404 while CASH_TRANSFERS is off (the route needs can_view_finance). */
export default function Page() {
  if (!isCashTransfersEnabled()) notFound();
  return <CashTransfersPage />;
}
