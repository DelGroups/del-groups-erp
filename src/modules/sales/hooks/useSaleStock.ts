"use client";

import { useEffect, useMemo, useState } from "react";
import { fetchSaleStockAction } from "@/lib/actions/saleStock";
import { withPendingKits, type PendingKit } from "@/lib/sales/saleKits";
import { saleStockShortages, type SaleStockData, type SaleStockLine, type SaleStockShortage } from "@/lib/sales/saleStock";

const NO_KITS: readonly PendingKit[] = [];

/**
 * KIT-3: stock of the products on an invoice's lines (and of the components of its kits) in every warehouse.
 * Read again when the products change or `version` does (opened, posted, amending). `stock` is null until it is loaded, or
 * when it cannot be read: the form then does not warn, and posting checks the stock in the database.
 * KIT-UI: `newKits` are kits of this invoice that have no product yet.
 */
export function useSaleStock(
  lines: readonly SaleStockLine[],
  saleId: string | null,
  enabled: boolean,
  version: string,
  newKits: readonly PendingKit[] = NO_KITS
): { stock: SaleStockData | null; shortages: SaleStockShortage[] } {
  const idsKey = useMemo(
    () =>
      [...new Set([...lines.map((line) => line.product_id), ...newKits.flatMap((kit) => kit.components.map((c) => c.productId))].filter(Boolean))]
        .sort()
        .join(","),
    [lines, newKits]
  );
  const [loaded, setLoaded] = useState<{ scope: string; data: SaleStockData } | null>(null);
  const scope = `${saleId ?? ""}|${version}`;

  useEffect(() => {
    if (!enabled || !idsKey) return;
    let active = true;
    void fetchSaleStockAction(idsKey.split(","), saleId).then((result) => {
      if (active && result.success) setLoaded({ scope, data: result.data });
    });
    return () => {
      active = false;
    };
  }, [enabled, idsKey, saleId, scope]);

  const base = enabled && loaded?.scope === scope ? loaded.data : null;
  const stock = useMemo(() => withPendingKits(base, newKits), [base, newKits]);
  const shortages = useMemo(() => saleStockShortages(stock, lines), [stock, lines]);
  return { stock, shortages };
}
