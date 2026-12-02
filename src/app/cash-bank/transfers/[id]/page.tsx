import { notFound } from "next/navigation";
import { CashTransferDetailPage } from "@/modules/accounting/pages";
import { isCashTransfersEnabled } from "@/lib/features/cashTransfers";
import { isValidUuid } from "@/lib/auth/validate";

export const dynamic = "force-dynamic";

/** TR-1: one transfer; a 404 while CASH_TRANSFERS is off or for an id that is not one. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  if (!isCashTransfersEnabled()) notFound();
  const { id } = await params;
  if (!isValidUuid(id)) notFound();
  return <CashTransferDetailPage id={id} />;
}
