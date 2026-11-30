import { notFound } from "next/navigation";
import { StockTransferDocPage } from "@/modules/inventory/pages";
import { isStockTransfersV2Enabled } from "@/lib/features/stockTransfersV2";
import { isValidUuid } from "@/lib/auth/validate";

export const dynamic = "force-dynamic";

/** STK-1: one stock transfer; a 404 while STOCK_TRANSFERS_V2 is off or for an id that is not one. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  if (!isStockTransfersV2Enabled()) notFound();
  const { id } = await params;
  if (!isValidUuid(id)) notFound();
  return <StockTransferDocPage id={id} />;
}
