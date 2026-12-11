import { resolvePolywoodLineUnitPrice } from "@/lib/polywood/metricPricing";
import {
  parsePriceMetaFromExtraInfo,
  type ProductPriceRowsMeta,
} from "@/lib/products/productPriceRows";
import type { PriceEntryUnit } from "@/lib/products/productPriceUnits";
import { fullMeasure, fullUnitName } from "@/lib/pieces/cutProduct";
import { cutExtraUnit } from "@/lib/pieces/cutUnits";
import { allowedUnits, baseUnit, extraUnit, sameUnit, unitFactor, type ProductUnit } from "@/lib/products/productUnits";

export type InvoiceLineUnit = "Şət" | "Metr" | "m²" | "Ədəd" | "Vərəq";

export interface InvoiceProductLike {
  id?: string;
  name?: string;
  unit?: string | null;
  sell_price?: number | null;
  sell_price_cut?: number | null;
  sale_price?: number | null;
  price?: number | null;
  price_wholesale?: number | null;
  price_distributor?: number | null;
  extra_info?: string | null;
  inventory_mode?: string | null;
  is_dimensional?: boolean | null;
  base_length?: number | null;
  full_sheet_length_m?: number | null;
  base_width?: number | null;
  /** PIECES-GENERAL */
  cut_mode?: string | null;
  cut_unit_name?: string | null;
  cut_min_remnant?: number | null;
  cut_step?: number | null;
  /** PRODUCT-UNITS: its extra units, when the unit rules apply to it (unitsOf). */
  units?: readonly ProductUnit[];
  /** UNITS-CUT: a product cut by length, its units on top of metres / whole ones / m² (cutUnitsOf). */
  cut_units?: readonly ProductUnit[];
}

export interface InvoiceLinePricingContext {
  unit: string;
  quantity?: number;
  polywood_sale_mode?: "linear_m" | "full_sheet" | null;
  polywood_length_m?: number | null;
  polywood_full_sheet_length_m?: number;
  /** Wholesale/distributor override the flat (piece) price only; retail = product.sell_price. */
  priceTier?: "retail" | "wholesale" | "distributor" | null;
}

/** Flat/piece price resolved for the given tier; retail (or no override set) falls back to sell_price. */
function resolveTieredFlatPrice(
  product: InvoiceProductLike,
  tier: InvoiceLinePricingContext["priceTier"]
): number {
  if (tier === "wholesale" && product.price_wholesale != null) {
    return Number(product.price_wholesale) || 0;
  }
  if (tier === "distributor" && product.price_distributor != null) {
    return Number(product.price_distributor) || 0;
  }
  return Number(product.sell_price ?? product.sale_price ?? product.price) || 0;
}

export function isDimensionalInvoiceProduct(product: InvoiceProductLike | null | undefined): boolean {
  return product?.inventory_mode === "polywood" || Boolean(product?.is_dimensional);
}

/** `product`: a product sold with cutting, whose whole one may have a name of its own (Rulon). */
export function invoiceUnitToPriceEntryUnit(unit: string, product?: InvoiceProductLike | null): PriceEntryUnit | null {
  const normalized = unit.trim();
  if (product?.cut_unit_name && normalized === fullUnitName(product)) return "piece";
  if (normalized === "Metr") return "meter";
  if (normalized === "m²" || normalized === "Kvadrat Metr") return "square_meter";
  if (normalized === "Şət" || normalized === "Vərəq" || normalized === "Ədəd") return "piece";
  return null;
}

export function priceEntryUnitToInvoiceUnit(unit: PriceEntryUnit): InvoiceLineUnit {
  if (unit === "meter") return "Metr";
  if (unit === "square_meter") return "m²";
  return "Şət";
}

function uniqueUnits(units: string[]): InvoiceLineUnit[] {
  const order: InvoiceLineUnit[] = ["Şət", "Vərəq", "Metr", "m²", "Ədəd"];
  const set = new Set(units);
  const result = order.filter((unit) => set.has(unit));
  for (const unit of units) {
    if (!result.includes(unit as InvoiceLineUnit)) {
      result.push(unit as InvoiceLineUnit);
    }
  }
  return result;
}

export function getProductSaleUnitOptions(
  product: InvoiceProductLike | null | undefined
): string[] {
  if (!product) return ["Ədəd"];
  if (product.units) return allowedUnits(product, product.units, "sale");

  const meta = parsePriceMetaFromExtraInfo(product.extra_info);
  // A sheet product: metres, whole sheets, and m² when it has a price for it.
  if (isDimensionalInvoiceProduct(product)) {
    if (product.cut_mode === "area") return ["m²", fullUnitName(product)];
    const byArea = meta?.sell?.length
      ? meta.sell.some((row) => row.unit === "square_meter")
      : Number(product.sell_price_cut) > 0 || product.unit === "Kvadrat Metr";
    const extra = (product.cut_units ?? []).filter((u) => u.forSale).map((u) => u.unit);
    return ["Metr", fullUnitName(product), ...(byArea ? ["m²"] : []), ...extra];
  }
  const fromMeta =
    meta?.sell?.map((row) => priceEntryUnitToInvoiceUnit(row.unit)) ?? [];

  if (fromMeta.length > 0) {
    return uniqueUnits(fromMeta);
  }

  if (product.unit === "Metr") return ["Metr", "Şət"];
  if (product.unit === "Kvadrat Metr") return ["m²", "Şət"];
  return ["Ədəd"];
}

function resolveFromMeta(
  meta: ProductPriceRowsMeta | null,
  entryUnit: PriceEntryUnit
): number | null {
  if (!meta?.sell?.length) return null;
  const match = meta.sell.find((row) => row.unit === entryUnit);
  return match && match.price >= 0 ? match.price : null;
}

export function resolveInvoiceLineUnitPrice(
  product: InvoiceProductLike | null | undefined,
  context: InvoiceLinePricingContext
): number {
  if (!product) return 0;

  const unit = context.unit;
  // UNITS-CUT: 1 Rulon = 100 m costs its own price, else 100 times the price of a metre (at that length).
  const cutUnit = cutExtraUnit(product, product.cut_units, unit);
  if (cutUnit) {
    if (Number(cutUnit.salePrice) > 0) return Number(cutUnit.salePrice);
    const perMetre = resolveInvoiceLineUnitPrice(product, { ...context, unit: "Metr", quantity: cutUnit.factor, polywood_sale_mode: "linear_m", polywood_length_m: cutUnit.factor });
    return Math.round(perMetre * cutUnit.factor * 10000) / 10000;
  }
  // PRODUCT-UNITS: another unit than the product's costs as many of them as it is, unless it has its own price.
  if (product.units && !sameUnit(unit, baseUnit(product))) {
    const unitOwn = Number(extraUnit(product.units, unit)?.salePrice);
    if (unitOwn > 0) return unitOwn;
    const entry = invoiceUnitToPriceEntryUnit(unit);
    const own = entry && entry !== "piece" ? resolveFromMeta(parsePriceMetaFromExtraInfo(product.extra_info), entry) : null;
    if (own !== null) return own;
    const price = resolveInvoiceLineUnitPrice(product, { ...context, unit: baseUnit(product) });
    return Math.round(price * (unitFactor(product, product.units, unit, "sale") ?? 1) * 10000) / 10000;
  }
  const quantity = Number(context.quantity) || 0;
  const barLengthM =
    context.polywood_full_sheet_length_m ||
    Number(product.base_length ?? product.full_sheet_length_m) ||
    4;

  const entryUnit = invoiceUnitToPriceEntryUnit(unit, product);
  const metaPrice =
    entryUnit !== null
      ? resolveFromMeta(parsePriceMetaFromExtraInfo(product.extra_info), entryUnit)
      : null;
  if (metaPrice !== null) return metaPrice;

  if (product.cut_mode === "area" && isDimensionalInvoiceProduct(product)) {
    // Only one of the two prices is known: a whole one is so many m².
    const meta = parsePriceMetaFromExtraInfo(product.extra_info);
    const flat = resolveTieredFlatPrice(product, context.priceTier);
    const area = fullMeasure(product) || 1;
    const perM2 = resolveFromMeta(meta, "square_meter") ?? (resolveFromMeta(meta, "piece") ?? flat * area) / area;
    return Math.round((entryUnit === "piece" ? perM2 * area : perM2) * 10000) / 10000;
  }
  const whole = unit === "Vərəq" || (entryUnit === "piece" && unit === product.cut_unit_name?.trim());
  if (isDimensionalInvoiceProduct(product) && (unit === "Metr" || whole)) {
    const mode = whole ? "full_sheet" : context.polywood_sale_mode || "linear_m";
    const requestedM = mode === "full_sheet" ? barLengthM : context.polywood_length_m ?? quantity;
    return resolvePolywoodLineUnitPrice(product, requestedM || barLengthM, mode);
  }

  if (!entryUnit) {
    return resolveTieredFlatPrice(product, context.priceTier);
  }

  if (entryUnit === "meter") {
    return Number(product.sell_price_cut) > 0
      ? Number(product.sell_price_cut)
      : resolveTieredFlatPrice(product, context.priceTier);
  }
  if (entryUnit === "square_meter") {
    return Number(product.sell_price_cut) > 0
      ? Number(product.sell_price_cut)
      : resolveTieredFlatPrice(product, context.priceTier);
  }
  return resolveTieredFlatPrice(product, context.priceTier);
}

export function defaultInvoiceUnitForProduct(
  product: InvoiceProductLike | null | undefined
): string {
  const options = getProductSaleUnitOptions(product);
  if (!product) return "Ədəd";
  if (product.units) return baseUnit(product);
  if (product.cut_mode === "area" && isDimensionalInvoiceProduct(product)) return "m²";
  if (product.unit === "Metr" && options.includes("Metr")) return "Metr";
  if (product.unit === "Kvadrat Metr" && options.includes("m²")) return "m²";
  return options[0] || "Ədəd";
}
