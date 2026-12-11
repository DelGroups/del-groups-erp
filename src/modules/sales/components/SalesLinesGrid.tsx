"use client";

import { useMemo } from "react";
import { Package, Scissors } from "lucide-react";
import { usePiecesGeneral } from "@/components/products/PiecesGeneral";
import { useNewUnit, type UnitOwner } from "@/components/products/NewUnit";
import { LineGrid, LineNumberCell, LineProductCell, LineSelectCell, LineText, LineTextCell, LineUnitPicker, sumLines, type LineColumn, type LineMenuItem, type LineSubRow } from "@/components/line-grid";
import type { LookupHint, LookupRecord, LookupWhere } from "@/components/lookups";
import { useI18n } from "@/i18n/I18nProvider";
import { lineGridLabels } from "@/i18n/uiStandardLabels";
import { formatMoney, formatQuantity } from "@/lib/dates/localeDate";
import { kitParts } from "@/lib/sales/saleKits";
import type { SaleStockData, SaleStockShortage } from "@/lib/sales/saleStock";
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
  /** KIT-UI: the stock the lines were checked against (kits with their components); null = not loaded. */
  stock: SaleStockData | null;
  shortages: readonly SaleStockShortage[];
  /** KIT-UI: "Build a kit" under the product list. */
  onBuildKit: (row: SaleItem) => void;
  /** The line's kit has no product yet (it is made with the invoice), so it can still be changed. */
  isNewKit: (row: SaleItem) => boolean;
  /** KIT-3: the product list's second lines, with the stock of the line's warehouse. */
  productHints: (row: SaleItem, records: LookupRecord[]) => Promise<Record<string, LookupHint>>;
  /** Search filter of a line's product cell (a Polywood warehouse row: Polywood products only). */
  productWhere: (row: SaleItem) => LookupWhere | undefined;
  /** Units the line may be sold in (getProductSaleUnitOptions of its product). */
  unitOptions: (row: SaleItem) => readonly string[];
  /** The line's product: "+ New unit" at the end of the unit choices. */
  unitOwner: (row: SaleItem) => UnitOwner | undefined;
  /** PRODUCT-UNITS: the product is not sold in the line's unit. */
  unitError: (row: SaleItem) => string | null;
  /** PRODUCT-UNITS: the line's quantity in the product's unit, and that unit. */
  stockQuantity: (row: SaleItem) => number;
  stockUnit: (row: SaleItem) => string;
  /** A dimensional product with a warehouse: "Select a cut" in the row menu. */
  canCut: (row: SaleItem) => boolean;
  /** A sheet product's pieces in the line's warehouse, and where its metres come from. */
  pieceInfo: (row: SaleItem) => {
    stock: string;
    source: string | null;
    bad: boolean;
    /** PIECES_GENERAL: the pieces it may be cut from, and the one picked. */
    choices?: readonly { id: string; label: string }[];
    chosen?: string;
  } | null;
  /** PIECES_GENERAL: what a line in an approximate unit weighs (in the product's unit); null for other lines. */
  weighed: (row: SaleItem) => { unit: string; value: number; expected: number; far: boolean; tolerance: number } | null;
  /** PIECES_GENERAL: the stock in the other way of counting (25 kg: about 3000 pieces). */
  approxStock: (row: SaleItem, available: number) => { quantity: number; unit: string; approx: boolean } | null;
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
  const piecesGeneral = usePiecesGeneral();
  const newUnit = useNewUnit(props.onUnit);
  const newUnitOf = (row: SaleItem) => newUnit.newUnit(row.id, props.unitOwner(row));
  const { t, locale } = useI18n();
  const k = (key: string) => t(`invoice.salesLines.${key}`);
  const warehouseOptions = useMemo(() => warehouses.map((w) => ({ value: w.id, label: w.name })), [warehouses]);
  const singleCurrency = new Set(items.map((r) => r.currency || "AZN")).size <= 1;
  const currency = items[0]?.currency || "AZN";
  const noProduct = (row: SaleItem) => !row.product_id;
  // KIT-UI: a kit line opens to its components.
  const partsOf = (row: SaleItem) => kitParts(props.stock, row.product_id, row.warehouse_id);
  const isShort = (row: SaleItem, productId?: string) => props.shortages.some((s) => s.lineIds.includes(row.id) && (!productId || s.productId === productId));
  const availableText = (row: SaleItem): string | null => {
    const available = row.product_id ? props.availableStock(row) : null;
    if (available === null) return null;
    const count = formatQuantity(available, locale);
    if (partsOf(row)) return t("invoice.kit.count", { count });
    const other = props.approxStock(row, available);
    const shown = other && !other.approx ? `≈${formatQuantity(Math.round(available), locale)}` : formatQuantity(available, locale);
    const also = other ? ` (${other.approx ? "≈" : ""}${formatQuantity(other.quantity, locale)} ${other.unit})` : "";
    return `${shown} ${row.unit || ""}${also}`.trim();
  };
  const partName = (part: { code: string; name: string }) => [part.code, part.name].filter(Boolean).join(" · ");
  const toneClass = (bad: boolean) => (bad ? "ds-kit-bad" : "ds-kit-ok");
  const warehouseIds = new Set(items.filter((r) => r.product_id).map((r) => r.warehouse_id));
  const oneWarehouse = warehouseIds.size === 1 ? warehouses.find((w) => w.id === [...warehouseIds][0])?.name : undefined;
  const availableHeader = oneWarehouse ? t("invoice.kit.availableIn", { warehouse: oneWarehouse }) : t("invoice.kit.available");
  // LOT-3: the line's lots (LOT_TRACKING); with the flag off the column is not there.
  const lotsOn = useLotTracking();

  const columns: LineColumn<SaleItem>[] = [
    {
      key: "product",
      header: k("product"),
      type: "text",
      width: 264,
      cell: (row, ctx) => {
        const parts = partsOf(row);
        const lookup = (
        <LineProductCell
          value={row.product_id || null}
          selectedLabel={row.product_name || undefined}
          placeholder={t("uiStandard.combobox.placeholder")}
          ctx={ctx}
          where={props.productWhere(row)}
          loadHints={(records) => props.productHints(row, records)}
          onBarcodeHit={(record) => props.onBarcodeHit(row.id, record)}
          onBarcodeMiss={props.onBarcodeMiss}
          extraAction={{ label: t("invoice.kit.title"), onSelect: () => props.onBuildKit(row) }}
          onChange={(_id, record) => {
            if (row.lots?.length) onUpdate(row.id, { lots: null });
            props.onProduct(row.id, record);
          }}
        />
        );
        return parts ? (
          <span className="ds-kit-cell">
            <span className="min-w-0 flex-1">{lookup}</span>
            <span className="ds-line-badge" title={t("invoice.kit.parts", { count: parts.length })}>{t("invoice.kit.badge")}</span>
          </span>
        ) : (
          lookup
        );
      },
    },
    {
      key: "available",
      header: availableHeader,
      hint: availableHeader,
      type: "number",
      width: 152,
      cell: (row) => {
        const text = availableText(row);
        return text === null ? <LineText muted>—</LineText> : <LineText className={toneClass(isShort(row))}>{text}</LineText>;
      },
    },
    {
      key: "quantity",
      header: k("quantity"),
      type: "number",
      width: 124,
      warning: (row) => stockWarning(row),
      error: (row) => props.unitError(row),
      cell: (row, ctx) => (
        <LineNumberCell
          ctx={ctx}
          value={row.quantity}
          suffix={row.product_id ? row.unit : null}
          units={{ options: unitOptions(row), label: k("unit"), onChange: (unit) => props.onUnit(row.id, unit), newUnit: newUnitOf(row) }}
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
                  quantity={Number(props.stockQuantity(row)) || 0}
                  unit={props.stockUnit(row)}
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
      error: (row) => props.unitError(row),
      cell: (row, ctx) => (
        <LineSelectCell
          ctx={ctx}
          value={row.unit || null}
          options={unitOptions(row).map((u) => ({ value: u, label: u }))}
          disabled={locked || noProduct(row)}
          newUnit={newUnitOf(row)}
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

  /** PIECES_GENERAL: another piece to cut the line from. */
  const pieceChoice = (row: SaleItem) => {
    const pieces = props.pieceInfo(row);
    if (!pieces?.choices || locked) return null;
    const auto = t("invoice.pieces.auto");
    return (
      <LineUnitPicker
        unit={pieces.chosen ?? auto}
        options={[auto, ...pieces.choices.map((c) => c.label)]}
        label={t("invoice.pieces.choose")}
        onChange={(label) => onUpdate(row.id, { cut_piece_id: pieces.choices?.find((c) => c.label === label)?.id ?? null })}
      />
    );
  };
  /** PIECES_GENERAL: the weight of a line sold by the piece. */
  const weightInput = (row: SaleItem) => {
    const weighed = props.weighed(row);
    if (!weighed) return null;
    return (
      <LineNumberCell
        ctx={{ index: 0, inDrawer: false, label: t("invoice.weight.label"), editable: !locked && !saving, invalid: weighed.far }}
        value={weighed.value}
        suffix={weighed.unit}
        disabled={locked}
        onChange={(v) => onUpdate(row.id, { actual_quantity: v })}
      />
    );
  };
  const weightText = (row: SaleItem) => {
    const weighed = props.weighed(row);
    if (!weighed) return null;
    const expected = `${formatQuantity(weighed.expected, locale)} ${weighed.unit}`;
    return (
      <span className={`ds-line-sub-wrap ${weighed.far ? "ds-kit-bad" : "ds-subtle"}`}>
        {t(weighed.far ? "invoice.weight.far" : "invoice.weight.hint", { expected, percent: formatQuantity(weighed.tolerance, locale) })}
      </span>
    );
  };

  const subRows = (row: SaleItem): LineSubRow[] | null => {
    if (props.weighed(row)) return [{ key: `${row.id}:weight`, always: true, cells: { product: weightText(row), quantity: weightInput(row) } }];
    const pieces = props.pieceInfo(row);
    if (pieces) {
      return [
        {
          key: `${row.id}:pieces`,
          always: true,
          cells: {
            product: <span className={`${pieces.bad ? "ds-kit-bad" : "ds-subtle"}${piecesGeneral ? " ds-line-sub-wrap" : ""}`} title={pieces.source ?? undefined}>{pieces.source}</span>,
            available: <span className={piecesGeneral ? "ds-line-sub-wrap" : undefined} title={pieces.stock}>{pieces.stock}</span>,
            quantity: pieceChoice(row),
          },
        },
      ];
    }
    const parts = partsOf(row);
    if (!parts?.length) return null;
    return parts.map((part) => {
      const need = part.quantity * (Number(row.quantity) || 0);
      const bad = isShort(row, part.productId);
      return {
        key: `${row.id}:${part.productId}`,
        cells: {
          product: (
            <span className="ds-line-sub-name">
              {partName(part)} <span className="ds-subtle">{`${formatQuantity(part.quantity, locale)} × ${formatQuantity(row.quantity, locale)}`}</span>
            </span>
          ),
          available: part.available === null ? "—" : <span className={toneClass(bad)}>{`${formatQuantity(part.available, locale)}${bad ? "" : " ✓"}`}</span>,
          quantity: `${formatQuantity(need, locale)} ${part.unit}`.trim(),
        },
      };
    });
  };

  // A phone shows each line as a card (the fields open in the drawer).
  const card = (row: SaleItem) => {
    if (!row.product_id && !row.product_name) return null;
    const parts = partsOf(row);
    const pieces = props.pieceInfo(row);
    const short = props.shortages.find((s) => s.lineIds.includes(row.id));
    const rowCurrency = row.currency || "AZN";
    const available = availableText(row);
    const discount = Number(row.discount_percent) ? ` · −${formatQuantity(row.discount_percent, locale)}${row.discount_type === "fixed" ? ` ${rowCurrency}` : " %"}` : "";
    return (
      <>
        <span className="ds-line-card-top">
          <span className="min-w-0">
            {row.product_name}
            {parts ? <span className="ds-line-badge">{t("invoice.kit.badge")}</span> : null}
          </span>
          <span className="shrink-0">{formatMoney(row.total, locale, { currency: rowCurrency })}</span>
        </span>
        <span className="ds-line-card-mid">
          <span>{`${formatQuantity(row.quantity, locale)}${pieces ? ` ${row.unit}` : ""} × ${formatMoney(row.unit_price, locale)}${discount}`}</span>
          {short ? (
            <span className="ds-kit-bad">{short.productId === row.product_id ? available : t("invoice.kit.shortPart", { product: short.name || short.code })}</span>
          ) : available ? (
            <span className="ds-kit-ok">{available}</span>
          ) : null}
        </span>
        {pieces ? (
          <span className="ds-line-card-parts">
            <span>
              <span className={`min-w-0 ${pieces.bad ? "ds-kit-bad" : ""}`}>{pieces.source}</span>
              <span>{pieces.stock}</span>
            </span>
          </span>
        ) : null}
        {parts?.length ? (
          <span className="ds-line-card-parts">
            {parts.map((part) => {
              const bad = isShort(row, part.productId);
              return (
                <span key={part.productId}>
                  <span className="min-w-0">{`${part.name || part.code} ${formatQuantity(part.quantity * (Number(row.quantity) || 0), locale)}`}</span>
                  <span className={toneClass(bad)}>{part.available === null ? "—" : `${formatQuantity(part.available, locale)}${bad ? "" : " ✓"}`}</span>
                </span>
              );
            })}
          </span>
        ) : null}
      </>
    );
  };

  const rowMenuItems = (row: SaleItem): LineMenuItem[] => [
    ...(props.isNewKit(row) ? [{ key: "kit", label: t("invoice.kit.change"), icon: <Package className="h-4 w-4" aria-hidden />, onSelect: () => props.onBuildKit(row), disabled: locked }] : []),
    ...(canCut(row) ? [{ key: "cut", label: t("invoice.selectCut"), icon: <Scissors className="h-4 w-4" aria-hidden />, onSelect: () => props.onCut(row), disabled: locked }] : []),
  ];

  return (
    <>
    {newUnit.dialog}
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
      subRows={subRows}
      card={card}
      // A line without a warehouse shows the (optional) warehouse column, so its error is seen.
      forceShown={items.some((row) => row.product_id && !row.warehouse_id) ? FORCE_WAREHOUSE : NONE}
      details={(row) => {
        const hint = metricHint(row);
        const available = props.availableStock(row);
        const stock = row.product_id && available !== null ? t("invoice.salesLines.stock", { count: formatQuantity(available, locale), unit: row.unit || "" }) : null;
        const choice = pieceChoice(row);
        const weight = weightInput(row);
        if (!hint && !stock && !choice && !weight) return null;
        return (
          <div className="flex flex-col gap-2 text-[length:var(--ds-text-sm)]">
            {stock ? <p className="ds-muted">{stock}</p> : null}
            {choice ? <p className="flex items-center gap-2">{t("invoice.pieces.choose")} {choice}</p> : null}
            {weight ? <div className="flex flex-col gap-1">{weightText(row)}<div className="max-w-[12rem]">{weight}</div></div> : null}
            {hint ? <MetricLinePriceHint unitPrice={hint.unitPrice} barLengthM={hint.barLengthM} mode={hint.mode} /> : null}
          </div>
        );
      }}
    />
    </>
  );
}
