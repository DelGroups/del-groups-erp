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
  line: { unit?: string | null; quantity: number },
  side: UnitSide
): number | null {
  if (!unitKey(line.unit) || sameUnit(line.unit, baseUnit(product))) return null;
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
}

export type ProductUnitsIssue = "unitMissing" | "unitTwice" | "unitBase" | "factorMissing" | "sideMissing";

/** The first thing wrong in the section, or null. A row with nothing in it is left out. */
export function productUnitsIssue(rows: readonly ProductUnitDraft[], base: string): ProductUnitsIssue | null {
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.unit && !row.factor.trim()) continue;
    if (!row.unit) return "unitMissing";
    if (sameUnit(row.unit, base)) return "unitBase";
    if (seen.has(sameUnitKey(row.unit))) return "unitTwice";
    seen.add(sameUnitKey(row.unit));
    if (!(unitFactorValue(row.factor) > 0)) return "factorMissing";
    if (!row.forPurchase && !row.forSale) return "sideMissing";
  }
  return null;
}

/** The factor typed ("4", "0,25"), 0 when it is not a number; 6 decimals, as the database keeps it. */
export function unitFactorValue(text: string): number {
  const value = Number(text.trim().replace(",", "."));
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1e6) / 1e6 : 0;
}

/** The rows to store. */
export function productUnitRows(rows: readonly ProductUnitDraft[]): ProductUnit[] {
  return rows
    .filter((row) => row.unit && unitFactorValue(row.factor) > 0)
    .map((row) => ({ unit: row.unit, factor: unitFactorValue(row.factor), forPurchase: row.forPurchase, forSale: row.forSale }));
}
