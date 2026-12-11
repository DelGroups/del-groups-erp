"use client";

import { useMemo } from "react";
import { Ruler } from "lucide-react";
import { LineGrid, LineNumberCell, LineProductCell, LineSelectCell, LineText, sumLines, type LineColumn } from "@/components/line-grid";
import type { LookupRecord } from "@/components/lookups";
import { useI18n } from "@/i18n/I18nProvider";
import { lineGridLabels } from "@/i18n/uiStandardLabels";
import { formatMoney, formatQuantity } from "@/lib/dates/localeDate";
import MetricLinePriceHint from "@/components/polywood/MetricLinePriceHint";
import MetricStockIntakeFields, { type MetricIntakeValue } from "@/components/polywood/MetricStockIntakeFields";
import { unitChoices } from "@/lib/products/unitChoices";
import { allowedUnits, unitFactor, unitsOf, type ProductUnitsMap } from "@/lib/products/productUnits";
import { lineUnitPatch, stockQuantityMissing, stockUnit } from "@/lib/purchases/lineUnit";
import { isMetricProduct, resolveStandardBarLengthM } from "@/lib/polywood/metricReceive";
import type { InvoiceCurrency, Product, PurchaseLineItem } from "@/types/database.types";
import { lotLineColumns, useLotTracking } from "@/modules/inventory";

const CURRENCIES: readonly InvoiceCurrency[] = ["AZN", "USD", "EUR"];
const CURRENCY_COLUMNS: readonly string[] = ["currency", "exchange_rate"];
/** KIT-2: combined products (kits) are not offered: a purchase brings in their components. */
const PURCHASABLE_PRODUCTS = { is_composite: false } as const;

/**
 * The received products of a purchase (UI-3, behind UI_STANDARD): the standard LineGrid. One
 * line per row; the product is searched in its cell ("+ New product" creates one there), the
 * rate of a foreign-currency line is an optional column, and the bar lengths of a metric
 * product live in the line's details drawer. Prices, totals and metric rules stay in the form.
 */
export function PurchaseLinesGrid({
  items,
  productList,
  locked,
  isOfficial,
  hideCurrency,
  units,
  productUnits,
  saving,
  onUpdate,
  onProduct,
  onMetricChange,
  onAdd,
  onRemove,
  onDuplicate,
  onReorder,
  onBarcodeMiss,
}: {
  items: readonly PurchaseLineItem[];
  productList: readonly Product[];
  locked: boolean;
  isOfficial: boolean;
  /** CUR-4 (MULTI_CURRENCY): one currency in the header, so no currency columns on the lines. */
  hideCurrency?: boolean;
  /** PURCHASE-UNIT: the unit of a line can be changed (usePurchaseLineUnits). */
  units: boolean;
  /** PRODUCT-UNITS: the units each product is bought in; null: any unit, and the stock quantity is typed. */
  productUnits: ProductUnitsMap | null;
  saving: boolean;
  onUpdate: (id: string, patch: Partial<PurchaseLineItem>) => void;
  /** A product picked or created in a line's cell. */
  onProduct: (rowId: string, record: LookupRecord | null) => void;
  onMetricChange: (rowId: string, product: Product, value: MetricIntakeValue) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onDuplicate: (id: string) => void;
  onReorder: (ids: string[]) => void;
  onBarcodeMiss: (code: string) => void;
}) {
  const { t, locale } = useI18n();
  // LOT_TRACKING (LOT-2): optional lot fields per line (empty = an automatic lot when posted).
  const lotOn = useLotTracking();
  const products = useMemo(() => new Map(productList.map((p) => [p.id, p])), [productList]);
  const metricOf = (row: PurchaseLineItem) => {
    const product = products.get(row.product_id);
    return product && isMetricProduct(product) ? product : null;
  };
  const stockHint = (row: PurchaseLineItem) => {
    const product = products.get(row.product_id);
    return t("imports.stockUnitHint", { unit: row.unit, stock: product ? stockUnit(product) : "" });
  };
  const singleCurrency = new Set(items.map((r) => r.currency || "AZN")).size <= 1;
  const currency = items[0]?.currency || "AZN";

  const unitError = (row: PurchaseLineItem) => {
    const product = products.get(row.product_id);
    const extra = unitsOf(product, productUnits);
    return product && extra && unitFactor(product, extra, row.unit, "purchase") === null
      ? t("rpcErrors.unitNotAllowed", { product: product.name, unit: row.unit })
      : null;
  };

  // The line's unit; when one differs from its product's, also the quantity that goes into stock.
  const unitColumns: LineColumn<PurchaseLineItem>[] = [
    {
      key: "unit",
      header: t("imports.fields.purchaseUnit"),
      type: "text",
      width: 92,
      error: (row) => unitError(row),
      cell: (row, ctx) => {
        const product = products.get(row.product_id);
        const extra = unitsOf(product, productUnits);
        const choices = product && extra ? [...(unitError(row) ? [row.unit] : []), ...allowedUnits(product, extra, "purchase")] : unitChoices(product?.unit, row.unit);
        return (
          <LineSelectCell
            ctx={ctx}
            value={row.unit}
            options={choices.map((u) => ({ value: u, label: u }))}
            typedLabel={extra ? undefined : (unit) => t("imports.useUnit", { unit })}
            disabled={locked || !product || isMetricProduct(product)}
            onChange={(unit) => product && onUpdate(row.id, lineUnitPatch(row, unit, product))}
          />
        );
      },
    },
    ...(items.some((row) => row.stock_quantity != null)
      ? [
          {
            key: "stock_quantity",
            header: t("imports.fields.qtyStockShort"),
            type: "number",
            width: 96,
            warning: (row) => (stockQuantityMissing(row) && !unitError(row) ? stockHint(row) : null),
            cell: (row, ctx) => {
              const product = products.get(row.product_id);
              return row.stock_quantity == null ? (
                <LineText muted>—</LineText>
              ) : unitsOf(product, productUnits) ? (
                <LineText muted suffix={product ? stockUnit(product) : undefined}>{row.stock_quantity ? formatQuantity(row.stock_quantity, locale) : "—"}</LineText>
              ) : (
                <LineNumberCell
                  ctx={ctx}
                  value={row.stock_quantity || null}
                  suffix={product ? stockUnit(product) : undefined}
                  disabled={locked}
                  onChange={(v) => onUpdate(row.id, { stock_quantity: v ?? 0 })}
                />
              );
            },
          } satisfies LineColumn<PurchaseLineItem>,
        ]
      : []),
  ];

  const columns: LineColumn<PurchaseLineItem>[] = [
    {
      key: "product",
      header: t("dashboard.product"),
      type: "text",
      width: 280,
      cell: (row, ctx) => (
        <LineProductCell
          value={row.product_id || null}
          selectedLabel={row.product_name || undefined}
          placeholder={t("uiStandard.combobox.placeholder")}
          where={PURCHASABLE_PRODUCTS}
          ctx={ctx}
          onBarcodeMiss={onBarcodeMiss}
          onChange={(_id, record) => onProduct(row.id, record)}
        />
      ),
    },
    {
      key: "quantity",
      header: t("forms.quantity"),
      type: "number",
      width: 120,
      cell: (row, ctx) => {
        const metric = metricOf(row);
        if (metric && !ctx.inDrawer) {
          // The quantity of a metric product is the sum of its bar lengths, set in the details.
          return (
            <button type="button" className="ds-line-input ds-line-text" onClick={ctx.openDetails} aria-label={ctx.label} disabled={!ctx.openDetails}>
              <Ruler className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-end tabular-nums">{formatQuantity(row.quantity, locale)}</span>
              <span className="ds-line-suffix">m</span>
            </button>
          );
        }
        return <LineNumberCell ctx={ctx} value={row.quantity} suffix={units ? undefined : row.unit} disabled={locked} onChange={(v) => onUpdate(row.id, { quantity: v ?? 0 })} />;
      },
    },
    ...(units ? unitColumns : []),
    {
      key: "unit_price",
      header: t("forms.buyPrice"),
      type: "money",
      width: 120,
      cell: (row, ctx) => <LineNumberCell ctx={ctx} value={row.unit_price} disabled={locked} onChange={(v) => onUpdate(row.id, { unit_price: v ?? 0 })} />,
    },
    {
      key: "currency",
      header: t("invoice.lineCurrency"),
      type: "code",
      width: 88,
      cell: (row, ctx) => (
        <LineSelectCell
          ctx={ctx}
          value={row.currency || "AZN"}
          options={CURRENCIES.map((c) => ({ value: c, label: c }))}
          disabled={locked || isOfficial || !row.product_id}
          onChange={(next) => {
            const nextCurrency = next as InvoiceCurrency;
            onUpdate(row.id, { currency: nextCurrency, exchange_rate: nextCurrency === "AZN" ? 1 : row.exchange_rate || 1 });
          }}
        />
      ),
    },
    {
      key: "exchange_rate",
      header: t("invoice.exchangeRate"),
      type: "number",
      width: 104,
      optional: true,
      cell: (row, ctx) =>
        row.currency && row.currency !== "AZN" ? (
          <LineNumberCell ctx={ctx} value={row.exchange_rate || 1} disabled={locked} onChange={(v) => onUpdate(row.id, { exchange_rate: v || 1 })} />
        ) : (
          <LineText muted>—</LineText>
        ),
    },
    {
      key: "total",
      header: t("forms.lineTotal"),
      type: "money",
      width: 128,
      cell: (row) => <LineText className="font-semibold">{formatMoney(row.total, locale, { currency: row.currency || "AZN" })}</LineText>,
      total: singleCurrency ? <LineText>{formatMoney(sumLines(items, (r) => r.total), locale, { currency })}</LineText> : undefined,
    },
    ...(lotOn ? lotLineColumns<PurchaseLineItem>({ t, get: (r) => r.lot, set: (r, lot) => onUpdate(r.id, { lot }), optional: true }) : []),
  ];

  return (
    <LineGrid
      id="purchase-lines"
      label={t("forms.receivedProducts")}
      lines={items}
      lineKey={(row) => row.id}
      lineLabel={(row, index) => row.product_name || `#${index + 1}`}
      columns={hideCurrency ? columns.filter((c) => !CURRENCY_COLUMNS.includes(c.key)) : columns}
      labels={lineGridLabels(t)}
      editable={!locked && !saving}
      onAddLine={onAdd}
      onRemove={(index) => onRemove(items[index].id)}
      onDuplicate={(index) => onDuplicate(items[index].id)}
      onReorder={onReorder}
      details={(row) => {
        const metric = metricOf(row);
        if (!metric) return null;
        const barLengthM = resolveStandardBarLengthM(metric);
        return (
          <div className="flex flex-col gap-2">
            <MetricStockIntakeFields
              value={{ mode: row.metric_receive_mode || "full_bars", fullBarCount: row.metric_full_bar_count || 0, customLengths: row.metric_custom_lengths || "" }}
              standardLengthM={barLengthM}
              disabled={saving || locked}
              onChange={(value) => onMetricChange(row.id, metric, value)}
            />
            {row.unit_price ? <MetricLinePriceHint unitPrice={row.unit_price} barLengthM={barLengthM} mode="linear_m" /> : null}
          </div>
        );
      }}
    />
  );
}
