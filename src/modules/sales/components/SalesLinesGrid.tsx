"use client";

import { useMemo } from "react";
import { Scissors } from "lucide-react";
import { LineGrid, LineNumberCell, LineProductCell, LineSelectCell, LineText, LineTextCell, sumLines, type LineColumn, type LineMenuItem } from "@/components/line-grid";
import type { LookupRecord, LookupWhere } from "@/components/lookups";
import { useI18n } from "@/i18n/I18nProvider";
import { lineGridLabels } from "@/i18n/uiStandardLabels";
import { formatMoney, formatQuantity } from "@/lib/dates/localeDate";
import MetricLinePriceHint from "@/components/polywood/MetricLinePriceHint";
import type { DiscountType, InvoiceCurrency, PriceTier, SaleItem } from "@/types/database.types";
import { LotAutoText, LotPicker, useLotTracking } from "@/modules/inventory";

const CURRENCIES: readonly InvoiceCurrency[] = ["AZN", "USD", "EUR"];
const CURRENCY_COLUMNS: readonly string[] = ["currency", "exchange_rate"];
const PRICE_TIERS: readonly PriceTier[] = ["retail", "wholesale", "distributor"];
const FORCE_WAREHOUSE: readonly string[] = ["warehouse"];
const NONE: readonly string[] = [];
const TIER_KEY:Record<PriceTier, string> = { retail: "invoice.priceTierRetail", wholesale: "invoice.priceTierWholesale", distributor: "invoice.priceTierDistributor" };

export interface SalesLinesGridProps {
  items: readonly SaleItem[];
  warehouses: readonly { id: string; name: string }[];
  locked: boolean;
  saving: boolean;
  isOfficial: boolean;
  /** VAT-U5 (VAT_UNIFIED): no line VAT column; the invoice rate sits in the totals box. */
  hideVat?: boolean;
  /** CUR-4 (MULTI_CURRENCY): one currency in the header, so no currency columns on the lines. */
  hideCurrency?: boolean;
  /** The line's stock message (out of stock / short): an amber note on the quantity, as before. */
  stockWarning: (row: SaleItem) => string | null;
  /** KIT-3: how many the line's warehouse can give (a kit: whole kits); null = not known or no limit. */
  availableStock: (row: SaleItem) => number | null;
  /** KIT-3: the product list's second lines, with the stock of the line's warehouse. */
  productHints: (row: SaleItem, records: LookupRecord[]) => Promise<Record<string, string>>;
  /** Search filter of a line's product cell (a Polywood warehouse row: Polywood products only). */
  productWhere: (row: SaleItem) => LookupWhere | undefined;
  /** Units the line may be sold in (getProductSaleUnitOptions of its product). */
  unitOptions: (row: SaleItem) => readonly string[];
  /** A dimensional product with a warehouse: "Select a cut" in the row menu. */
  canCut: (row: SaleItem) => boolean;
  /** A metre line's price per bar hint for the details drawer, or null. */
  metricHint: (row: SaleItem) => { unitPrice: number; barLengthM: number; mode: "linear_m" | "full_sheet" } | null;
  onUpdate: (id: string, patch: Partial<SaleItem>) => void;
  onProduct: (rowId: string, record: LookupRecord | null) => void;
  /** A barcode scanned into this line's product cell found one product. */
  onBarcodeHit: (rowId: string, record: LookupRecord) => void;
  onBarcodeMiss: (code: string) => void;
  onQuantity: (row: SaleItem, quantity: number) => void;
  onQuantityCommit: (row: SaleItem) => void;
  onPriceTier: (row: SaleItem, tier: PriceTier) => void;
  onCurrency: (row: SaleItem, currency: InvoiceCurrency) => void;
  onWarehouse: (rowId: string, warehouseId: string) => void;
  onUnit: (rowId: string, unit: string) => void;
  onCut: (row: SaleItem) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onDuplicate: (id: string) => void;
  onReorder: (ids: string[]) => void;
}

/**
 * The lines of a sales invoice (GRID-2, behind UI_STANDARD): the standard LineGrid, like
 * PurchaseLinesGrid. Product, quantity with its unit, price, discount, VAT and total by default;
 * warehouse, price type, currency, rate, code, unit, discount type and note are optional columns
 * (also in the details drawer). The grid only shows and edits: prices by price type, stock per
 * warehouse, metre units, VAT, discounts, rates and totals stay in InvoiceForm (rule 7).
 */
export function SalesLinesGrid(props: SalesLinesGridProps) {
  const { items, warehouses, locked, saving, isOfficial, stockWarning, unitOptions, canCut, metricHint, onUpdate } = props;
  const { t, locale } = useI18n();
  const k = (key: string) => t(`invoice.salesLines.${key}`);
  const warehouseOptions = useMemo(() => warehouses.map((w) => ({ value: w.id, label: w.name })), [warehouses]);
  const singleCurrency = new Set(items.map((r) => r.currency || "AZN")).size <= 1;
  const currency = items[0]?.currency || "AZN";
  const noProduct = (row: SaleItem) => !row.product_id;
  // LOT-3: the line's lots (LOT_TRACKING); with the flag off the column is not there.
  const lotsOn = useLotTracking();

  const columns: LineColumn<SaleItem>[] = [
    {
      key: "product",
      header: k("product"),
      type: "text",
      width: 264,
      cell: (row, ctx) => (
        <LineProductCell
          value={row.product_id || null}
          selectedLabel={row.product_name || undefined}
          placeholder={t("uiStandard.combobox.placeholder")}
          ctx={ctx}
          where={props.productWhere(row)}
          loadHints={(records) => props.productHints(row, records)}
          onBarcodeHit={(record) => props.onBarcodeHit(row.id, record)}
          onBarcodeMiss={props.onBarcodeMiss}
          onChange={(_id, record) => {
            if (row.lots?.length) onUpdate(row.id, { lots: null });
            props.onProduct(row.id, record);
          }}
        />
      ),
    },
    {
      key: "quantity",
      header: k("quantity"),
      type: "number",
      width: 124,
      warning: (row) => stockWarning(row),
      cell: (row, ctx) => (
        <LineNumberCell
          ctx={ctx}
          value={row.quantity}
          suffix={row.product_id ? row.unit : null}
          disabled={locked}
          onChange={(v) => v !== null && props.onQuantity(row, v)}
          onCommit={() => props.onQuantityCommit(row)}
        />
      ),
    },
    ...(lotsOn
      ? [
          {
            key: "lots",
            header: k("lots"),
            type: "text",
            width: 220,
            cell: (row, ctx) =>
              row.product_id && row.warehouse_id && !row.polywood_sale_mode && ctx.editable && !locked ? (
                <LotPicker
                  productId={row.product_id}
                  warehouseId={row.warehouse_id}
                  quantity={Number(row.quantity) || 0}
                  unit={row.unit}
                  value={(row.lots ?? []).map((l) => ({ lotId: l.lot_id, qty: Number(l.qty) || 0 }))}
                  onChange={(next) => onUpdate(row.id, { lots: next ? next.map((c) => ({ lot_id: c.lotId, qty: c.qty })) : null })}
                  label={ctx.label}
                  invalid={ctx.invalid}
                />
              ) : (
                <LotAutoText />
              ),
          } satisfies LineColumn<SaleItem>,
        ]
      : []),
    {
      key: "unit_price",
      header: k("price"),
      type: "money",
      width: 112,
      // KIT-3: a kit made without a price would go out for nothing.
      warning: (row) => (row.product_id && !(Number(row.unit_price) > 0) ? k("zeroPrice") : null),
      cell: (row, ctx) => <LineNumberCell ctx={ctx} value={row.unit_price} disabled={locked} onChange={(v) => v !== null && onUpdate(row.id, { unit_price: v })} />,
    },
    {
      key: "discount",
      header: k("discount"),
      type: "number",
      width: 100,
      cell: (row, ctx) => (
        <LineNumberCell
          ctx={ctx}
          value={row.discount_percent}
          suffix={row.discount_type === "fixed" ? row.currency || "AZN" : "%"}
          disabled={locked}
          onChange={(v) => v !== null && onUpdate(row.id, { discount_percent: v })}
        />
      ),
    },
    ...(props.hideVat
      ? []
      : [
          {
            key: "vat_rate",
            header: k("vat"),
            type: "number",
            width: 72,
            // Set from the product and the invoice's VAT mode (resolveLineVatRate in the form).
            cell: (row) => (
              <LineText muted={!row.vat_rate}>{row.product_id ? formatQuantity(row.vat_rate || 0, locale) : "—"}</LineText>
            ),
          } satisfies LineColumn<SaleItem>,
        ]),
    {
      key: "total",
      header: k("total"),
      type: "money",
      width: 120,
      cell: (row) => <LineText className="font-semibold">{formatMoney(row.total, locale, { currency: row.currency || "AZN" })}</LineText>,
      total: singleCurrency ? <LineText>{formatMoney(sumLines(items, (r) => r.total), locale, { currency })}</LineText> : undefined,
    },
    // ── Optional columns (Columns button; always in the details drawer) ──
    {
      key: "warehouse",
      header: k("warehouse"),
      type: "text",
      width: 140,
      optional: true,
      error: (row) => (row.product_id && !row.warehouse_id ? k("noWarehouse") : null),
      cell: (row, ctx) => <LineSelectCell ctx={ctx} value={row.warehouse_id || null} options={warehouseOptions} disabled={locked} onChange={(id) => {
        // Chosen lots belong to the old warehouse (LOT-3).
        if (row.lots?.length) onUpdate(row.id, { lots: null });
        props.onWarehouse(row.id, id);
      }} />,
    },
    {
      key: "price_tier",
      header: k("priceTier"),
      type: "text",
      width: 128,
      optional: true,
      cell: (row, ctx) => (
        <LineSelectCell
          ctx={ctx}
          value={row.price_tier || "retail"}
          options={PRICE_TIERS.map((tier) => ({ value: tier, label: t(TIER_KEY[tier]) }))}
          disabled={locked || isOfficial || noProduct(row)}
          onChange={(next) => props.onPriceTier(row, next as PriceTier)}
        />
      ),
    },
    {
      key: "currency",
      header: k("currency"),
      type: "code",
      width: 88,
      optional: true,
      cell: (row, ctx) => (
        <LineSelectCell
          ctx={ctx}
          value={row.currency || "AZN"}
          options={CURRENCIES.map((c) => ({ value: c, label: c }))}
          disabled={locked || isOfficial || noProduct(row)}
          onChange={(next) => props.onCurrency(row, next as InvoiceCurrency)}
        />
      ),
    },
    {
      key: "exchange_rate",
      header: k("rate"),
      type: "number",
      width: 96,
      optional: true,
      cell: (row, ctx) =>
        row.currency && row.currency !== "AZN" ? (
          <LineNumberCell ctx={ctx} value={row.exchange_rate || 1} disabled={locked} onChange={(v) => onUpdate(row.id, { exchange_rate: v || 1 })} />
        ) : (
          <LineText muted>—</LineText>
        ),
    },
    {
      key: "product_code",
      header: k("code"),
      type: "code",
      width: 112,
      optional: true,
      cell: (row) => <LineText muted={!row.product_code}>{row.product_code || "—"}</LineText>,
    },
    {
      key: "unit",
      header: k("unit"),
      type: "text",
      width: 96,
      optional: true,
      cell: (row, ctx) => (
        <LineSelectCell
          ctx={ctx}
          value={row.unit || null}
          options={unitOptions(row).map((u) => ({ value: u, label: u }))}
          disabled={locked || noProduct(row)}
          onChange={(unit) => props.onUnit(row.id, unit)}
        />
      ),
    },
    {
      key: "discount_type",
      header: k("discountType"),
      type: "text",
      width: 104,
      optional: true,
      cell: (row, ctx) => (
        <LineSelectCell
          ctx={ctx}
          value={row.discount_type || "percentage"}
          options={[
            { value: "percentage", label: t("invoice.discountPercentOption") },
            { value: "fixed", label: t("invoice.discountFixedOption") },
          ]}
          disabled={locked}
          onChange={(next) => onUpdate(row.id, { discount_type: next as DiscountType })}
        />
      ),
    },
    {
      key: "extra_info",
      header: k("note"),
      type: "text",
      width: 160,
      optional: true,
      cell: (row, ctx) => <LineTextCell ctx={ctx} value={row.extra_info || null} maxLength={500} disabled={locked} placeholder={t("invoice.notePlaceholder")} onChange={(v) => onUpdate(row.id, { extra_info: v ?? "" })} />,
    },
  ];

  const rowMenuItems = (row: SaleItem): LineMenuItem[] =>
    canCut(row) ? [{ key: "cut", label: t("invoice.selectCut"), icon: <Scissors className="h-4 w-4" aria-hidden />, onSelect: () => props.onCut(row), disabled: locked }] : [];

  return (
    <LineGrid
      id="sales-lines"
      label={t("invoice.invoiceItems")}
      lines={items}
      lineKey={(row) => row.id}
      lineLabel={(row, index) => row.product_name || `#${index + 1}`}
      columns={props.hideCurrency ? columns.filter((c) => !CURRENCY_COLUMNS.includes(c.key)) : columns}
      labels={lineGridLabels(t)}
      editable={!locked && !saving}
      onAddLine={props.onAdd}
      onRemove={(index) => props.onRemove(items[index].id)}
      onDuplicate={(index) => props.onDuplicate(items[index].id)}
      onReorder={props.onReorder}
      rowMenuItems={rowMenuItems}
      // A line without a warehouse shows the (optional) warehouse column, so its error is seen.
      forceShown={items.some((row) => row.product_id && !row.warehouse_id) ? FORCE_WAREHOUSE : NONE}
      details={(row) => {
        const hint = metricHint(row);
        const available = props.availableStock(row);
        const stock = row.product_id && available !== null ? t("invoice.salesLines.stock", { count: formatQuantity(available, locale), unit: row.unit || "" }) : null;
        if (!hint && !stock) return null;
        return (
          <div className="flex flex-col gap-2 text-[length:var(--ds-text-sm)]">
            {stock ? <p className="ds-muted">{stock}</p> : null}
            {hint ? <MetricLinePriceHint unitPrice={hint.unitPrice} barLengthM={hint.barLengthM} mode={hint.mode} /> : null}
          </div>
        );
      }}
    />
  );
}
