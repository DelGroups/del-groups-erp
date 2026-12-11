/** PIECES-GENERAL: what a metre (or m²) of a product sold with cutting costs to buy. A whole one and a metre may each have their own price. */
import { parsePriceMetaFromExtraInfo } from "@/lib/products/productPriceRows";
import { cutModeOf, fullMeasure, type CutProduct } from "./cutProduct";

export function cutBuyPrice(product: CutProduct & { extra_info?: string | null; buy_price?: number | null }, whole: boolean): number {
  const rows = parsePriceMetaFromExtraInfo(product.extra_info)?.buy ?? [];
  const price = (unit: string) => rows.find((row) => row.unit === unit && row.price > 0)?.price ?? 0;
  const perMeasure = price(cutModeOf(product) === "area" ? "square_meter" : "meter");
  const full = price("piece") / (fullMeasure(product) || 1);
  const value = (whole ? full || perMeasure : perMeasure || full) || Number(product.buy_price) || 0;
  return Math.round(value * 10000) / 10000;
}

/**
 * DELI-PRICE: what one of the product's stock unit (a metre, an m², a kg…) costs to buy, from its buy price. A product
 * sold with cutting is bought per whole one (115 for a 4 m sheet = 28.75 a metre); any other is bought per its own unit.
 */
export function stockUnitBuyPrice(product: (CutProduct & { extra_info?: string | null }) | null | undefined, buyPrice: number): number {
  if (!product || !cutModeOf(product)) return buyPrice;
  return cutBuyPrice({ ...product, buy_price: buyPrice }, false);
}
