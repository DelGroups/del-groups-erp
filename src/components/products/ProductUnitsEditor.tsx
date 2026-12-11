"use client";

import { Plus, Trash2 } from "lucide-react";
import Button from "@/components/ui/button";
import { useUnifiedText } from "@/components/ui/UnifiedText";
import { LookupScope } from "@/components/lookups";
import { formInputClass } from "@/components/ui/form-field-styles";
import { Combobox } from "@/design-system/components";
import { comboboxLabels } from "@/i18n/uiStandardLabels";
import { formatQuantity } from "@/lib/dates/localeDate";
import { useI18n } from "@/i18n/I18nProvider";
import { IMPORT_UNITS } from "@/lib/products/productPriceUnits";
import { usePiecesGeneral } from "@/components/products/PiecesGeneral";
import { sameUnit, unitFactorValue, type ProductUnitDraft } from "@/lib/products/productUnits";

let seq = 0;
export function newProductUnitDraft(): ProductUnitDraft {
  seq += 1;
  return { key: `u${seq}`, unit: "", factor: "", forPurchase: true, forSale: true };
}

/** PRODUCT-UNITS: the other units a product is bought and sold in: "1 Paket = 50 Ədəd", for purchase, for sale. */
export default function ProductUnitsEditor({
  value,
  onChange,
  base,
}: {
  value: readonly ProductUnitDraft[];
  onChange: (rows: ProductUnitDraft[]) => void;
  /** The product's own unit. */
  base: string;
}) {
  const { t, locale } = useI18n();
  const tt = useUnifiedText();
  const prices = usePiecesGeneral();
  const update = (key: string, patch: Partial<ProductUnitDraft>) =>
    onChange(value.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  return (
    <div className="space-y-3 border-t border-[color:var(--erp-border-default)] pt-4">
      <div>
        <p className="text-sm font-semibold">{tt("products.units.title")}</p>
        <p className="text-xs text-app-muted">{t("products.units.hint", { unit: base })}</p>
      </div>
      {value.map((row) => {
        const options = IMPORT_UNITS.filter((u) => !sameUnit(u, base) && !value.some((r) => r.key !== row.key && sameUnit(r.unit, u)));
        const choices = row.unit && !options.some((u) => u === row.unit) ? [row.unit, ...options] : options;
        return (
          <div key={row.key} className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex min-w-0 flex-1 basis-72 items-center gap-2">
              <span aria-hidden>1</span>
              <div className="min-w-0 flex-1">
                <LookupScope>
                  <Combobox
                    value={row.unit || null}
                    onChange={(unit) => update(row.key, { unit: unit ?? "" })}
                    options={choices.map((u) => ({ value: u, label: u }))}
                    labels={{ ...comboboxLabels(t), placeholder: t("products.units.choose") }}
                    locale={locale}
                    clearable={false}
                    width="full"
                    aria-label={t("products.units.unit")}
                  />
                </LookupScope>
              </div>
              <span aria-hidden>=</span>
              <input
                type="text"
                inputMode="decimal"
                value={row.factor}
                onChange={(e) => update(row.key, { factor: e.target.value })}
                className={`${formInputClass} !w-24 text-right tabular-nums`}
                title={prices ? t("products.units.factorHint") : undefined}
                aria-label={t("products.units.factor", { unit: row.unit || t("products.units.unit"), base })}
              />
              <span className="shrink-0">{base}</span>
            </div>
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-[color:var(--erp-color-primary)]" checked={row.forPurchase} onChange={(e) => update(row.key, { forPurchase: e.target.checked })} />
                {t("products.units.purchase")}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-[color:var(--erp-color-primary)]" checked={row.forSale} onChange={(e) => update(row.key, { forSale: e.target.checked })} />
                {t("products.units.sale")}
              </label>
              <Button type="button" variant="outline" size="sm" className="shrink-0 px-2" onClick={() => onChange(value.filter((r) => r.key !== row.key))} aria-label={t("products.units.remove")}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
            {prices ? (
              <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 ps-5">
                {([["salePrice", row.forSale], ["purchasePrice", row.forPurchase]] as const).map(([field, on]) =>
                  on ? (
                    <label key={field} className="flex items-center gap-2 text-sm">
                      {t(`products.units.${field}`, { unit: row.unit || t("products.units.unit") })}
                      <input
                        type="text"
                        inputMode="decimal"
                        value={row[field] ?? ""}
                        placeholder={t("products.units.priceAuto")}
                        onChange={(e) => update(row.key, { [field]: e.target.value })}
                        className={`${formInputClass} !w-28 text-right tabular-nums`}
                      />
                    </label>
                  ) : null
                )}
                <label className="flex items-center gap-2 text-sm" title={t("products.units.approxHint", { base })}>
                  <input type="checkbox" className="h-4 w-4 accent-[color:var(--erp-color-primary)]" checked={row.approx === true} onChange={(e) => update(row.key, { approx: e.target.checked })} />
                  {t("products.units.approx")}
                </label>
                {row.approx && unitFactorValue(row.factor) > 0 ? (
                  <span className="text-xs text-app-muted">{t("products.units.approxIs", { base, count: formatQuantity(1 / unitFactorValue(row.factor), locale, 0), unit: row.unit })}</span>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
      <Button type="button" variant="outline" size="sm" onClick={() => onChange([...value, newProductUnitDraft()])}>
        <Plus className="h-3.5 w-3.5" />
        {t("products.units.add")}
      </Button>
    </div>
  );
}
