/**
 * PRODUCT-UNITS: the units a product is bought and sold in (table product_units). Its own unit (products.unit) is
 * always allowed; every other unit says how many of the product's unit one of it is (1 Paket = 50 Ədəd).
 * The database applies the same rules when a document is saved (public._line_unit_factor).
 */
import { unitKey } from "@/lib/products/unitChoices";

export interface ProductUnit {
  unit: string;
  factor: number;
  forPurchase: boolean;
  forSale: boolean;
  /** PIECES-GENERAL: its own prices; none = the product's price times the factor. */
  salePrice?: number | null;
  purchasePrice?: number | null;
  /** PIECES-GENERAL: the factor is approximate (1 nail is about 0.0083 kg): the line keeps the weighed quantity. */
  approx?: boolean;
}

/** The extra units of every product that has any. */
export type ProductUnitsMap = ReadonlyMap<string, readonly ProductUnit[]>;
export type UnitSide = "purchase" | "sale";

interface UnitProduct {
  id?: string;
  unit?: string | null;
  is_service?: boolean | null;
  is_dimensional?: boolean | null;
  inventory_mode?: string | null;
}

/** unitKey, and "Şət", the old sales label of a piece. */
function sameUnitKey(unit: string | null | undefined): string {
  const key = unitKey(unit);
  return key === "şət" ? "ədəd" : key;
}

export function sameUnit(a: string | null | undefined, b: string | null | undefined): boolean {
  return sameUnitKey(a) === sameUnitKey(b);
}

/** The product's own unit. */
export function baseUnit(product: Pick<UnitProduct, "unit">): string {
  return product.unit?.trim() || "Ədəd";
}

/** Dimensional products (metres, sheets) and services keep their own unit rules. */
export function hasUnitRules(product: UnitProduct | null | undefined): boolean {
  if (!product || product.is_service || product.is_dimensional || product.inventory_mode === "polywood") return false;
  return !["metr", "m"].includes(unitKey(product.unit));
}

/** The units a line of the product may be in: its own one first. */
export function allowedUnits(product: Pick<UnitProduct, "unit">, units: readonly ProductUnit[], side: UnitSide): string[] {
  const own = baseUnit(product);
  const out = [own];
  for (const u of units) {
    if ((side === "sale" ? u.forSale : u.forPurchase) && !out.some((x) => sameUnit(x, u.unit))) out.push(u.unit);
  }
  return out;
}

/** Every unit of the product, for a form that only counts stock (transfer, return…): its own one first. */
export function anyUnits(product: Pick<UnitProduct, "unit">, units: readonly ProductUnit[]): string[] {
  return [...new Set([...allowedUnits(product, units, "sale"), ...allowedUnits(product, units, "purchase")])];
}

/** A quantity in the product's unit, shown in another one. */
export function quantityInUnit(baseQuantity: number, factor: number): number {
  return Math.round((baseQuantity / factor) * 1e4) / 1e4;
}

/** A quantity typed in another unit, in the product's one. */
export function quantityInBase(quantity: number, factor: number): number {
  return Math.round(quantity * factor * 1e6) / 1e6;
}

/** How many of the product's unit one `unit` is; null when the product is not bought / sold in it. */
export function unitFactor(product: Pick<UnitProduct, "unit">, units: readonly ProductUnit[], unit: string | null | undefined, side: UnitSide): number | null {
  if (!unitKey(unit) || sameUnit(unit, baseUnit(product))) return 1;
  return units.find((u) => sameUnit(u.unit, unit) && (side === "sale" ? u.forSale : u.forPurchase))?.factor ?? null;
}

/** The line's quantity in the product's unit (stock_quantity): null when the line is in that unit, 0 when it cannot be told. */
export function unitStockQuantity(
  product: Pick<UnitProduct, "unit">,
  units: readonly ProductUnit[],
  line: { unit?: string | null; quantity: number; actual_quantity?: number | null },
  side: UnitSide
): number | null {
  if (!unitKey(line.unit) || sameUnit(line.unit, baseUnit(product))) return null;
  // PIECES-GENERAL: what a line in an approximate unit weighed.
  if (Number(line.actual_quantity) > 0 && extraUnit(units, line.unit)?.approx) return Math.round(Number(line.actual_quantity) * 100) / 100;
  return Math.round((Number(line.quantity) || 0) * (unitFactor(product, units, line.unit, side) ?? 0) * 100) / 100;
}

/** The product's extra units, or undefined when the unit rules do not apply to it (or are not installed: map null). */
export function unitsOf(product: UnitProduct | null | undefined, map: ProductUnitsMap | null): readonly ProductUnit[] | undefined {
  return map && product?.id && hasUnitRules(product) ? map.get(product.id) ?? [] : undefined;
}

/** A row of the product form's units section. */
export interface ProductUnitDraft {
  key: string;
  unit: string;
  factor: string;
  forPurchase: boolean;
  forSale: boolean;
  /** Only with PIECES_GENERAL. */
  salePrice?: string;
  purchasePrice?: string;
  approx?: boolean;
}

export type ProductUnitsIssue = "unitMissing" | "unitTwice" | "unitBase" | "factorMissing" | "sideMissing";

/** The first thing wrong in the section, or null. A row with nothing in it is left out. */
export function productUnitsIssue(rows: readonly ProductUnitDraft[], base: string, own: readonly string[] = []): ProductUnitsIssue | null {
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.unit && !row.factor.trim()) continue;
    if (!row.unit) return "unitMissing";
    // `own`: units the product has anyway (UNITS-CUT: a cut product's whole one and m²).
    if (sameUnit(row.unit, base) || own.some((u) => sameUnit(row.unit, u))) return "unitBase";
    if (seen.has(sameUnitKey(row.unit))) return "unitTwice";
    seen.add(sameUnitKey(row.unit));
    if (!(unitFactorValue(row.factor) > 0)) return "factorMissing";
    if (!row.forPurchase && !row.forSale) return "sideMissing";
  }
  return null;
}

/** The factor typed ("4", "0,25", "1/120"), 0 when it is not a number; 6 decimals, as the database keeps it. */
export function unitFactorValue(text: string): number {
  const [top, bottom = "1"] = text.trim().replace(/,/g, ".").split("/");
  const value = top.trim() ? Number(top) / Number(bottom) : 0;
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1e6) / 1e6 : 0;
}

/** The rows to store. */
export function productUnitRows(rows: readonly ProductUnitDraft[]): ProductUnit[] {
  return rows
    .filter((row) => row.unit && unitFactorValue(row.factor) > 0)
    .map((row) => ({
      unit: row.unit,
      factor: unitFactorValue(row.factor),
      forPurchase: row.forPurchase,
      forSale: row.forSale,
      ...(row.salePrice === undefined ? {} : { salePrice: unitPriceValue(row.salePrice), purchasePrice: unitPriceValue(row.purchasePrice ?? ""), approx: row.approx === true }),
    }));
}

/** A unit's own price as typed; null when there is none. */
function unitPriceValue(text: string): number | null {
  const value = Number(text.trim().replace(",", "."));
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1e4) / 1e4 : null;
}

/** The unit of a line, when it is one of the product's extra ones. */
export function extraUnit(units: readonly ProductUnit[], unit: string | null | undefined): ProductUnit | undefined {
  return units.find((u) => sameUnit(u.unit, unit));
}

/** What one `unit` costs: its own price, else the product's price times the factor. */
export function unitPrice(product: Pick<UnitProduct, "unit">, units: readonly ProductUnit[], unit: string | null | undefined, side: UnitSide, basePrice: number): number {
  if (!unitKey(unit) || sameUnit(unit, baseUnit(product))) return basePrice;
  const extra = extraUnit(units, unit);
  const own = side === "sale" ? extra?.salePrice : extra?.purchasePrice;
  return Number(own) > 0 ? Number(own) : Math.round(basePrice * (extra?.factor ?? 1) * 1e4) / 1e4;
}

/** PIECES-GENERAL: how far (in percent) the weighed quantity may be from the approximate one before the line warns. */
export function weightTolerance(percent: number | null | undefined): number {
  return percent === null || percent === undefined || !(Number(percent) >= 0) ? 10 : Number(percent);
}

export function weightFarOff(actual: number, expected: number, percent: number | null | undefined): boolean {
  return expected > 0 && Math.abs(actual - expected) / expected > weightTolerance(percent) / 100 + 1e-9;
}

/**
 * WEIGHT-PURCHASE: a line in an approximate unit (3000 nails) and what it weighed in the product's unit: the expected
 * weight from the factor, the weighed one (or the expected one while nothing is typed), and whether it is too far off.
 * null for any other line.
 */
export function weighedLine(
  product: Pick<UnitProduct, "unit"> & { weight_tolerance_pct?: number | null },
  units: readonly ProductUnit[],
  line: { unit?: string | null; quantity: number; actual_quantity?: number | null },
  side: UnitSide
): { unit: string; value: number; expected: number; weighed: boolean; far: boolean; tolerance: number } | null {
  if (!extraUnit(units, line.unit)?.approx) return null;
  const expected = unitStockQuantity(product, units, { unit: line.unit, quantity: line.quantity }, side) ?? 0;
  const weighed = Number(line.actual_quantity) > 0;
  const value = weighed ? Math.round(Number(line.actual_quantity) * 100) / 100 : expected;
  return { unit: baseUnit(product), value, expected, weighed, far: weightFarOff(value, expected, product.weight_tolerance_pct), tolerance: weightTolerance(product.weight_tolerance_pct) };
}

/** A quantity in `unit` also in the other way of counting: 25 kg is about 3000 pieces, 3000 pieces are 25 kg. */
export function approxQuantity(product: Pick<UnitProduct, "unit">, units: readonly ProductUnit[], unit: string | null | undefined, quantity: number): { quantity: number; unit: string; approx: boolean } | null {
  const own = extraUnit(units, unit);
  if (own?.approx) return { quantity: Math.round(quantity * own.factor * 100) / 100, unit: baseUnit(product), approx: false };
  const approx = units.find((u) => u.approx && u.factor > 0);
  if (!approx || !sameUnit(unit, baseUnit(product))) return null;
  return { quantity: Math.round(quantity / approx.factor), unit: approx.unit, approx: true };
}
