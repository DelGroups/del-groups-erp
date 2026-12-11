"use client";

import { useEffect, useMemo, useState } from "react";
import { fetchSaleStockAction } from "@/lib/actions/saleStock";
import { saleStockShortages, type SaleStockData, type SaleStockLine, type SaleStockShortage } from "@/lib/sales/saleStock";

/**
 * KIT-3: stock of the products on an invoice's lines (and of the components of its kits) in every warehouse.
 * Read again when the products change or `version` does (opened, posted, amending). `stock` is null until it is loaded, or
 * when it cannot be read: the form then does not warn, and posting checks the stock in the database.
 */
export function useSaleStock(
  lines: readonly SaleStockLine[],
  saleId: string | null,
  enabled: boolean,
  version: string
): { stock: SaleStockData | null; shortages: SaleStockShortage[] } {
  const idsKey = useMemo(() => [...new Set(lines.map((line) => line.product_id).filter(Boolean))].sort().join(","), [lines]);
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

  const stock = enabled && loaded?.scope === scope ? loaded.data : null;
  const shortages = useMemo(() => saleStockShortages(stock, lines), [stock, lines]);
  return { stock, shortages };
}
