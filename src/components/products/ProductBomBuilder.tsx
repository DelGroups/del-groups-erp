"use client";

import { Plus, Trash2 } from "lucide-react";
import { UnifiedControl } from "@/components/ui/UnifiedControl";
import { useAuth } from "@/components/auth/AuthProvider";
import { formatMoney } from "@/lib/dates/localeDate";
import { kitSum } from "@/lib/sales/saleKits";
import { canDelegateInvoiceIssuer, type Product } from "@/types/database.types";
import { useI18n } from "@/i18n/I18nProvider";
import Button from "@/components/ui/button";
import { formInputClass, formSelectClass } from "@/components/ui/form-field-styles";

export type BomBuilderRow = {
  id: string;
  componentProductId: string;
  quantity: string;
};

type ProductBomBuilderProps = {
  products: Product[];
  parentProductId?: string;
  rows: BomBuilderRow[];
  onChange: (rows: BomBuilderRow[]) => void;
};

function newRow(): BomBuilderRow {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    componentProductId: "",
    quantity: "1",
  };
}

export default function ProductBomBuilder({
  products,
  parentProductId,
  rows,
  onChange,
}: ProductBomBuilderProps) {
  const { t, locale } = useI18n();
  const { profile } = useAuth();
  const showCost = canDelegateInvoiceIssuer(profile?.role);
  const cost = kitSum(
    rows.map((row) => ({ productId: row.componentProductId, quantity: Number(row.quantity) || 0 })),
    (id) => Number(products.find((p) => p.id === id)?.buy_price)
  );

  const componentOptions = products.filter((p) => p.id !== parentProductId && !p.is_composite);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {t("products.bom.title")}
        </h3>
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...rows, newRow()])}>
          <Plus className="h-4 w-4" />
          {t("products.bom.addComponent")}
        </Button>
      </div>

      {rows.length === 0 ? (
        <p className="text-xs text-app-muted">{t("products.bom.empty")}</p>
      ) : (
        <div className="space-y-2">
          {rows.map((row) => (
            <div key={row.id} className="grid grid-cols-12 gap-2">
              <UnifiedControl className="col-span-8">
                <select
                  value={row.componentProductId}
                  onChange={(e) =>
                    onChange(
                      rows.map((item) =>
                        item.id === row.id ? { ...item, componentProductId: e.target.value } : item
                      )
                    )
                  }
                  className={`${formSelectClass} col-span-8`}
                >
                  <option value="">{t("products.bom.selectComponent")}</option>
                  {componentOptions.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.code} — {product.name}
                    </option>
                  ))}
                </select>
              </UnifiedControl>
              <input
                type="number"
                min="0.0001"
                step="0.0001"
                value={row.quantity}
                onChange={(e) =>
                  onChange(
                    rows.map((item) =>
                      item.id === row.id ? { ...item, quantity: e.target.value } : item
                    )
                  )
                }
                className={`${formInputClass} col-span-3`}
                required
                aria-label={t("products.bom.quantity")}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="col-span-1 px-2"
                onClick={() => onChange(rows.filter((item) => item.id !== row.id))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          {showCost ? (
            <p className="flex justify-between gap-2 border-t border-app pt-2 text-xs text-app-muted">
              <span>{t("products.bom.costSum")}</span>
              <strong className="text-app">{formatMoney(cost, locale, { currency: "AZN" })}</strong>
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
