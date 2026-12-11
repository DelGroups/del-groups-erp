/**
 * Edits of one sales invoice line (GRID-2). The rules the old line table had inline, moved here
 * unchanged so the old editor and the LineGrid (behind UI_STANDARD) produce the same lines, and
 * so the same lines give the same submitSale payload. Pure: no React, no database.
 */
import { POLYWOOD_INVENTORY_MODE } from "@/lib/polywood/constants";
import { roundLineTotal } from "@/lib/finance/vatUnified";
import { calcLineTotal, type InvoiceCurrency, type PriceTier, type SaleItem } from "@/types/database.types";
import { invoiceUnitToPriceEntryUnit, isDimensionalInvoiceProduct, resolveInvoiceLineUnitPrice, type InvoiceProductLike } from "./resolveInvoiceLinePrice";
import { cutModeOf, fullMeasure, measureUnit } from "@/lib/pieces/cutProduct";
import { cutExtraUnit, cutUnitMetres } from "@/lib/pieces/cutUnits";
import { baseUnit, sameUnit, unitStockQuantity, type ProductUnit } from "@/lib/products/productUnits";
import { unitKey } from "@/lib/products/unitChoices";

/** What these rules read of a product (the form keeps its own, wider product rows). */
type Product = InvoiceProductLike;

export function isPolywoodProductRow(product: Product | null | undefined): boolean {
  return product?.inventory_mode === POLYWOOD_INVENTORY_MODE || product?.is_dimensional === true;
}

export function isPolywoodMeterLine(row: SaleItem, product: Product | null | undefined): boolean {
  return isPolywoodProductRow(product) && (row.polywood_sale_mode === "linear_m" || row.unit === "Metr");
}

/** The width an m² line is counted with: the cut's, what the saved line says, or the product's. */
export function saleLineWidthM(row: SaleItem, product: Product | null | undefined): number {
  const saved = row.unit === "m²" && Number(row.polywood_length_m) > 0 ? Number(row.quantity) / Number(row.polywood_length_m) : 0;
  return Number(row.polywood_width_m) || saved || Number(product?.base_width) || 0;
}

/** The metres of sheet a metre or m² line takes out of stock. */
export function saleLineMetres(row: SaleItem): number {
  if (row.unit === "m²") return Number(row.polywood_length_m) || 0;
  // UNITS-CUT: 2 Rulon of 100 m keep their 200 m in polywood_length_m.
  if (unitKey(row.unit) && !sameUnit(row.unit, "Metr") && Number(row.polywood_length_m) > 0) return Number(row.polywood_length_m);
  return Number(row.quantity) || 0;
}

/** UNITS-CUT: the metres of a line in one of the product's extra units (1 Rulon = 100 m); null for other lines. */
export function saleCutUnitLength(unit: string | null | undefined, product: Product | null | undefined, quantity: number): number | null {
  const extra = cutExtraUnit(product, product?.cut_units, unit);
  return extra ? cutUnitMetres(extra, quantity) : null;
}

/**
 * DELI-PRICE: the line's quantity in the product's stock unit, the same numbers stock, lots and cuts count: 1 Vərəq of a
 * 4 m sheet = 4 m, 2.44 m² of a 1.22 m wide sheet = 2 m, 1 Paket = 50 Ədəd, a weighed line = what it weighed.
 * `units`: the product's extra units (unitsOf). null: the line's unit cannot be turned into the stock unit.
 */
export function saleLineBaseQuantity(
  row: Pick<SaleItem, "unit" | "quantity"> & Partial<Pick<SaleItem, "polywood_sale_mode" | "polywood_length_m" | "polywood_width_m" | "actual_quantity">>,
  product: Product | null | undefined,
  units?: readonly ProductUnit[]
): number | null {
  const quantity = Number(row.quantity) || 0;
  if (!product) return quantity;
  if (cutModeOf(product)) {
    if (row.polywood_sale_mode === "full_sheet" || invoiceUnitToPriceEntryUnit(row.unit ?? "", product) === "piece") return Math.round(quantity * fullMeasure(product) * 1000) / 1000;
    if (row.unit === "m²" && product.cut_mode !== "area") {
      const metres = saleLineMetres(row as SaleItem);
      if (metres > 0 || quantity === 0) return metres;
      const width = saleLineWidthM(row as SaleItem, product);
      return width > 0 ? Math.round((quantity / width) * 1000) / 1000 : null;
    }
    if (!unitKey(row.unit) || sameUnit(row.unit, measureUnit(product))) return quantity;
    return saleCutUnitLength(row.unit, product, quantity);
  }
  if (units) {
    const stock = unitStockQuantity(product, units, { unit: row.unit, quantity, actual_quantity: row.actual_quantity }, "sale");
    return stock === null ? quantity : stock > 0 || quantity === 0 ? stock : null;
  }
  return !unitKey(row.unit) || sameUnit(row.unit, baseUnit(product)) ? quantity : null;
}

/** The product's stock unit: metres or m² for a product sold with cutting, else its own unit. */
export function saleLineBaseUnit(product: Product | null | undefined): string {
  if (!product) return "";
  return cutModeOf(product) ? measureUnit(product) : baseUnit(product);
}

/**
 * A sheet product's line in another unit. null: m² without a known width (the cut window asks for it).
 * m² lines are cut by length like metre lines: 2.44 m² of a 1.22 m wide sheet takes 2 m.
 */
export function saleSheetUnitPatch(row: SaleItem, product: Product, unit: string): Partial<SaleItem> | null {
  const patch: Partial<SaleItem> = { unit, polywood_cut_confirmed: false, polywood_pieces: null, polywood_width_m: null, ...(row.cut_piece_id ? { cut_piece_id: null } : {}) };
  const extraLength = saleCutUnitLength(unit, product, row.quantity);
  if (extraLength !== null) return { ...patch, polywood_sale_mode: "linear_m", polywood_length_m: extraLength };
  if (invoiceUnitToPriceEntryUnit(unit, product) === "piece") return { ...patch, quantity: Math.max(1, Math.round(row.quantity)), polywood_sale_mode: "full_sheet", polywood_length_m: null };
  if (unit !== "m²") return { ...patch, polywood_sale_mode: "linear_m", polywood_length_m: row.quantity };
  // PIECES-GENERAL: an area cut has its own length and width.
  if (product.cut_mode === "area") return null;
  const width = saleLineWidthM({ ...row, unit: "" }, product);
  if (!(width > 0)) return null;
  return { ...patch, polywood_sale_mode: "linear_m", polywood_width_m: width, polywood_length_m: Math.round((row.quantity / width) * 1000) / 1000 };
}

/** What a warehouse's pieces can give, in the line's unit. */
export function saleSheetAvailable(row: SaleItem, product: Product | null | undefined, metres: number, fullSheets: number): number {
  if (row.polywood_sale_mode === "full_sheet") return fullSheets;
  const extra = cutExtraUnit(product, product?.cut_units, row.unit);
  if (extra) return Math.floor((metres / extra.factor) * 1000) / 1000;
  if (row.unit !== "m²" || product?.cut_mode === "area") return metres;
  return Math.round(metres * saleLineWidthM(row, product) * 1000) / 1000;
}

/** A patch applied to a line; the line total is recomputed (quantity × price − discount). */
export function applySaleLinePatch(row: SaleItem, patch: Partial<SaleItem>): SaleItem {
  const updated = { ...row, ...patch };
  const total = calcLineTotal(updated.quantity, updated.unit_price, updated.discount_percent, updated.discount_type);
  // VAT-INCL-1: a net price has 4 decimals, the line total is in cents.
  updated.total = updated.vat_in ? roundLineTotal(total) : total;
  return updated;
}

/** A typed quantity. Metre lines also set their length and re-price by length. */
export function saleQuantityPatch(row: SaleItem, product: Product | undefined, nextQuantity: number): Partial<SaleItem> {
  const patch: Partial<SaleItem> = { quantity: nextQuantity };
  if (isPolywoodMeterLine(row, product) || row.unit === "Metr") {
    patch.polywood_cut_confirmed = false;
    const width = row.unit === "m²" ? saleLineWidthM(row, product) : 0;
    const extraLength = saleCutUnitLength(row.unit, product, nextQuantity);
    patch.polywood_length_m = row.unit === "Metr" ? nextQuantity : extraLength !== null ? extraLength : width > 0 ? Math.round((nextQuantity / width) * 1000) / 1000 : null;
    if (width > 0) patch.polywood_width_m = width;
    if (row.polywood_pieces && nextQuantity !== row.quantity) patch.polywood_pieces = null;
    if (product && row.unit === "Metr") {
      patch.unit_price = resolveInvoiceLineUnitPrice(product, {
        unit: row.unit,
        quantity: nextQuantity,
        polywood_sale_mode: "linear_m",
        polywood_length_m: nextQuantity,
        polywood_full_sheet_length_m: row.polywood_full_sheet_length_m || Number(product.full_sheet_length_m) || 4,
        priceTier: row.price_tier,
      });
    }
  }
  return patch;
}

/**
 * Leaving the quantity of a metre line: the price for the final length. null for other lines.
 * The caller then runs its smart-cut check (handlePolywoodQuantityBlur).
 */
export function saleQuantityBlurPatch(row: SaleItem, product: Product | undefined): Partial<SaleItem> | null {
  const meterLine = isPolywoodMeterLine(row, product) || (product && row.unit === "Metr" && isDimensionalInvoiceProduct(product));
  if (!meterLine) return null;
  return {
    unit_price: resolveInvoiceLineUnitPrice(product, {
      unit: row.unit,
      quantity: row.quantity,
      polywood_sale_mode: "linear_m",
      polywood_length_m: row.polywood_length_m ?? row.quantity,
      polywood_full_sheet_length_m: row.polywood_full_sheet_length_m || Number(product?.full_sheet_length_m) || 4,
      priceTier: row.price_tier,
    }),
  };
}

/** Another price type (retail / wholesale / distributor): the product's price of that type. */
export function salePriceTierPatch(row: SaleItem, product: Product | undefined, nextTier: PriceTier): Partial<SaleItem> {
  return {
    price_tier: nextTier,
    unit_price: resolveInvoiceLineUnitPrice(product, {
      unit: row.unit,
      quantity: row.quantity,
      polywood_sale_mode: row.polywood_sale_mode,
      polywood_length_m: row.polywood_length_m,
      polywood_full_sheet_length_m: row.polywood_full_sheet_length_m,
      priceTier: nextTier,
    }),
  };
}

/** Another line currency: AZN has rate 1, a foreign currency keeps its rate (1 when unset). */
export function saleCurrencyPatch(row: SaleItem, nextCurrency: InvoiceCurrency): Partial<SaleItem> {
  return { currency: nextCurrency, exchange_rate: nextCurrency === "AZN" ? 1 : row.exchange_rate || 1 };
}

/**
 * A copy of a line under a new id, right after it. A confirmed cut is not copied: the copy needs
 * its own smart-cut check before the invoice is posted.
 */
export function duplicateSaleLine(lines: readonly SaleItem[], id: string, newId: string): SaleItem[] {
  return lines.flatMap((row) => (row.id === id ? [row, { ...row, id: newId, polywood_cut_confirmed: false }] : [row]));
}

/** A metre line's "price per bar" hint, or null (the rule of the old table's price cell). */
export function saleMetricHint(
  row: SaleItem,
  product: (Product & { base_length?: number | null }) | undefined
): { unitPrice: number; barLengthM: number; mode: "linear_m" | "full_sheet" } | null {
  const metricLine =
    isPolywoodMeterLine(row, product) ||
    (row.unit === "Metr" && product && isDimensionalInvoiceProduct(product)) ||
    (row.polywood_sale_mode && product && isPolywoodProductRow(product));
  if (!metricLine || !row.unit_price) return null;
  const barLengthM = row.polywood_full_sheet_length_m || Number(product?.base_length ?? product?.full_sheet_length_m) || 4;
  return { unitPrice: row.unit_price, barLengthM, mode: row.polywood_sale_mode || "linear_m" };
}

/**
 * A scanned product (scan bar or a grid product cell): one more on the line that already has it,
 * else it fills the first empty line (quantity 1), else a new line is added at the end.
 */
export function addScannedLine(
  lines: readonly SaleItem[],
  productId: string,
  apply: (row: SaleItem, quantity: number) => SaleItem,
  newRow: () => SaleItem,
  /** The line the scan was typed into (a grid product cell): filled first when it is empty. */
  intoId?: string,
  /** PRODUCT-UNITS: a line in another unit (packs) is not raised, the scanned one is in the product's unit. */
  inProductUnit: (row: SaleItem) => boolean = () => true
): SaleItem[] {
  const existing = lines.find((r) => r.product_id === productId && inProductUnit(r));
  if (existing) return lines.map((row) => (row.id === existing.id ? apply(row, row.quantity + 1) : row));
  const isEmpty = (r: SaleItem) => !r.product_id && !r.product_name.trim();
  const empty = lines.find((r) => r.id === intoId && isEmpty(r)) ?? lines.find(isEmpty);
  if (empty) return lines.map((row) => (row.id === empty.id ? apply(row, 1) : row));
  return [...lines, apply(newRow(), 1)];
}
