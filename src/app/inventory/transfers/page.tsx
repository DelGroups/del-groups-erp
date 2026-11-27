import { notFound } from "next/navigation";
import { StockTransfersListPage } from "@/modules/inventory/pages";
import { isStockTransfersV2Enabled } from "@/lib/features/stockTransfersV2";

export const dynamic = "force-dynamic";

/** STK-1: the stock transfer list; a 404 while STOCK_TRANSFERS_V2 is off (the route needs can_manage_warehouses). */
export default function Page() {
  if (!isStockTransfersV2Enabled()) notFound();
  return <StockTransfersListPage />;
}
