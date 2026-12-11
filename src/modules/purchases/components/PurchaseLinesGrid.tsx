"use client";

import { useMemo } from "react";
import { Ruler } from "lucide-react";
import { LineGrid, LineNumberCell, LineProductCell, LineSelectCell, LineText, LineUnitPicker, sumLines, type LineColumn } from "@/components/line-grid";
import type { LookupRecord } from "@/components/lookups";
import { useI18n } from "@/i18n/I18nProvider";
import { lineGridLabels } from "@/i18n/uiStandardLabels";
import { formatMoney, formatQuantity } from "@/lib/dates/localeDate";
import MetricLinePriceHint from "@/components/polywood/MetricLinePriceHint";
import MetricStockIntakeFields, { type MetricIntakeValue } from "@/components/polywood/MetricStockIntakeFields";
import { usePiecesGeneral } from "@/components/products/PiecesGeneral";
import { cutModeOf, fullMeasure, fullUnitName } from "@/lib/pieces/cutProduct";
import { useNewUnit } from "@/components/products/NewUnit";
import { unitChoices } from "@/lib/products/unitChoices";
import { allowedUnits, unitFactor, unitsOf, weighedLine, type ProductUnitsMap } from "@/lib/products/productUnits";
import { lineUnitPatch, stockQuantityMissing, stockUnit } from "@/lib/purchases/lineUnit";
import { buildMetricLengths, isMetricProduct, resolveStandardBarLengthM } from "@/lib/polywood/metricReceive";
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
  const piecesGeneral = usePiecesGeneral();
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

  /** "+ New unit" on a line. */
  const newUnit = useNewUnit((rowId, unit) => {
    const row = items.find((item) => item.id === rowId);
    const product = row && products.get(row.product_id);
    if (row && product) onUpdate(rowId, lineUnitPatch(row, unit, product));
  });

  const unitError = (row: PurchaseLineItem) => {
    const product = products.get(row.product_id);
    const extra = unitsOf(product, productUnits);
    return product && extra && unitFactor(product, extra, row.unit, "purchase") === null
      ? t("rpcErrors.unitNotAllowed", { product: product.name, unit: row.unit })
      : null;
  };

  /** WEIGHT-PURCHASE: a line in an approximate unit (3000 nails): its weight, typed as weighed. */
  const weighOf = (row: PurchaseLineItem) => {
    const product = products.get(row.product_id);
    const extra = unitsOf(product, productUnits);
    return piecesGeneral && product && extra ? weighedLine(product, extra, row, "purchase") : null;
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
        if (product && isMetricProduct(product)) return <LineText muted>{`${formatQuantity(row.quantity, locale)} ${piecesGeneral && cutModeOf(product) === "area" ? "m²" : "m"}`}</LineText>;
        const extra = unitsOf(product, productUnits);
        const choices = product && extra ? [...(unitError(row) ? [row.unit] : []), ...allowedUnits(product, extra, "purchase")] : unitChoices(product?.unit, row.unit);
        return (
          <LineSelectCell
            ctx={ctx}
            value={row.unit}
            options={choices.map((u) => ({ value: u, label: u }))}
            newUnit={extra ? newUnit.newUnit(row.id, product) : undefined}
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
            warning: (row) => {
              // WEIGHT-PURCHASE: the weighed quantity far from what the pieces should weigh.
              const weighed = weighOf(row);
              if (weighed?.far) return t("invoice.weight.far", { expected: `${formatQuantity(weighed.expected, locale)} ${weighed.unit}`, percent: formatQuantity(weighed.tolerance, locale) });
              return stockQuantityMissing(row) && !unitError(row) ? stockHint(row) : null;
            },
            cell: (row, ctx) => {
              const product = products.get(row.product_id);
              const weighed = weighOf(row);
              return row.stock_quantity == null ? (
                <LineText muted>—</LineText>
              ) : weighed ? (
                <LineNumberCell
                  ctx={{ ...ctx, label: t("invoice.weight.label") }}
                  value={weighed.value || null}
                  suffix={weighed.unit}
                  disabled={locked}
                  onChange={(v) => onUpdate(row.id, { actual_quantity: v && v > 0 ? v : null })}
                />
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
          // The quantity of a metric product is the sum of its bar lengths: a number of whole sheets, or
          // any lengths (4,4,2.5) typed in the details.
          const value = { mode: row.metric_receive_mode || "full_bars", fullBarCount: row.metric_full_bar_count || 0, customLengths: row.metric_custom_lengths || "" } as const;
          const area = piecesGeneral && cutModeOf(metric) === "area";
          const sheetLabel = piecesGeneral ? fullUnitName(metric) : t("metricIntake.sheet");
          const metreLabel = area ? "m²" : t("metricIntake.metre");
          const picker = {
            options: [sheetLabel, metreLabel],
            label: t("imports.fields.purchaseUnit"),
            onChange: (unit: string) => {
              const bar = resolveStandardBarLengthM(metric);
              if (unit === sheetLabel) {
                onMetricChange(row.id, metric, { ...value, mode: "full_bars", fullBarCount: value.fullBarCount || Math.floor((Number(row.quantity) || 0) / bar) });
                return;
              }
              onMetricChange(row.id, metric, { ...value, mode: "custom_pieces", customLengths: (area ? Array.from({ length: value.fullBarCount }, () => `${metric.base_length}x${metric.base_width}`) : buildMetricLengths("full_bars", value.fullBarCount, "", bar)).join(",") || value.customLengths });
              ctx.openDetails?.();
            },
          };
          if (value.mode === "full_bars") {
            return (
              <LineNumberCell
                ctx={ctx}
                value={value.fullBarCount || null}
                suffix={sheetLabel}
                units={picker}
                disabled={locked}
                placeholder="0"
                onChange={(v) => onMetricChange(row.id, metric, { ...value, fullBarCount: Math.max(0, Math.floor(v ?? 0)) })}
              />
            );
          }
          return (
            <span className="ds-line-num">
            <button type="button" className="ds-line-input ds-line-text" onClick={ctx.openDetails} aria-label={ctx.label} disabled={!ctx.openDetails}>
              <Ruler className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-end tabular-nums">{formatQuantity(row.quantity, locale)}</span>
            </button>
            {locked || !ctx.editable ? <span className="ds-line-suffix">{area ? "m²" : "m"}</span> : <LineUnitPicker unit={metreLabel} {...picker} />}
            </span>
          );
        }
        return <LineNumberCell ctx={ctx} value={row.quantity} suffix={units ? undefined : row.unit} disabled={locked || Boolean(metric)} onChange={(v) => onUpdate(row.id, { quantity: v ?? 0 })} />;
      },
    },
    ...(units ? unitColumns : []),
    {
      key: "unit_price",
      header: t("forms.buyPrice"),
      type: "money",
      width: 120,
      cell: (row, ctx) => {
        const metric = metricOf(row);
        const area = piecesGeneral && cutModeOf(metric) === "area";
        // PIECES_GENERAL: a line of whole ones has the price of a whole one; the document keeps it per metre (m²).
        const whole = piecesGeneral && metric && row.metric_receive_mode === "full_bars" ? (area ? fullMeasure(metric) : resolveStandardBarLengthM(metric)) : 1;
        return (
          <LineNumberCell
            ctx={ctx}
            value={whole === 1 ? row.unit_price : Math.round(row.unit_price * whole * 100) / 100}
            suffix={metric ? (whole === 1 ? `/ ${area ? "m²" : "m"}` : `/ ${fullUnitName(metric)}`) : undefined}
            disabled={locked}
            onChange={(v) => onUpdate(row.id, { unit_price: whole === 1 ? v ?? 0 : Math.round(((v ?? 0) / whole) * 10000) / 10000 })}
          />
        );
      },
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
    <>
    {newUnit.dialog}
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
              product={metric}
              disabled={saving || locked}
              onChange={(value) => onMetricChange(row.id, metric, value)}
            />
            {row.unit_price && !piecesGeneral ? <MetricLinePriceHint unitPrice={row.unit_price} barLengthM={barLengthM} mode="linear_m" /> : null}
          </div>
        );
      }}
    />
    </>
  );
}
