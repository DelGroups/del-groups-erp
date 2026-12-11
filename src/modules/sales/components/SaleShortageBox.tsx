"use client";

import { AlertTriangle } from "lucide-react";
import { LookupScope } from "@/components/lookups/LookupScope";
import { useI18n } from "@/i18n/I18nProvider";
import { shortageElsewhere } from "@/lib/sales/saleKits";
import { formatStockQty, type SaleStockData, type SaleStockShortage } from "@/lib/sales/saleStock";

/** KIT-UI: what the invoice's warehouses lack for all its lines together (kit components and loose items), before posting. */
export function SaleShortageBox({ stock, shortages }: { stock: SaleStockData | null; shortages: readonly SaleStockShortage[] }) {
  const { t } = useI18n();
  if (shortages.length === 0) return null;
  return (
    <LookupScope>
      <section className="ds-kit-shortage" role="status" aria-label={t("invoice.kit.shortageTitle")}>
        <p className="font-semibold">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
          {t("invoice.kit.shortageTitle")}
        </p>
        <ul>
          {shortages.map((s) => {
            const elsewhere = shortageElsewhere(stock, s);
            return (
              <li key={`${s.productId}:${s.warehouseId ?? ""}`}>
                {t("invoice.kit.shortageLine", {
                  product: [s.code, s.name].filter(Boolean).join(" · "),
                  warehouse: s.warehouseName || "—",
                  needed: `${formatStockQty(s.needed)} ${s.unit}`.trim(),
                  available: `${formatStockQty(s.available)} ${s.unit}`.trim(),
                })}
                {elsewhere.length ? ` (${elsewhere.map((w) => `${w.name}: ${formatStockQty(w.quantity)}`).join(", ")})` : ""}
              </li>
            );
          })}
        </ul>
      </section>
    </LookupScope>
  );
}
