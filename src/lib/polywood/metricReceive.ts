import { DEFAULT_FULL_SHEET_LENGTH_M, POLYWOOD_INVENTORY_MODE } from "@/lib/polywood/constants";
import { addPolywoodStockFromPieces } from "@/lib/polywood/inventory";
import { cutModeOf, fullMeasure, parsePieces, type CutProduct, type PieceSize } from "@/lib/pieces/cutProduct";
import type { Product, PurchaseLineItem } from "@/types/database.types";
import { supabase } from "@/lib/supabase";
import { parsePriceMetaFromExtraInfo } from "@/lib/products/productPriceRows";

export type MetricReceiveMode = "full_bars" | "custom_pieces";

export function isMetricProduct(
  product: Pick<Product, "unit" | "is_dimensional" | "inventory_mode"> | null | undefined
): boolean {
  if (!product) return false;
  const unit = (product.unit || "").trim().toLowerCase();
  return (
    product.is_dimensional === true ||
    product.inventory_mode === POLYWOOD_INVENTORY_MODE ||
    unit === "metr" ||
    unit === "m"
  );
}

export function resolveStandardBarLengthM(
  product: Pick<Product, "full_sheet_length_m" | "base_length"> | null | undefined
): number {
  const fromProduct = Number(product?.full_sheet_length_m ?? product?.base_length);
  return fromProduct > 0 ? fromProduct : DEFAULT_FULL_SHEET_LENGTH_M;
}

/**
 * Buy cost of one metre of a metric product. The product card may hold the buy
 * price per piece (one full bar or sheet, e.g. 115 AZN per 4 m sheet) or per
 * metre; FIFO batches and stock value are always per metre.
 */
export function resolveMetricBuyCostPerMeter(
  product: Pick<Product, "buy_price" | "extra_info" | "full_sheet_length_m" | "base_length"> | null | undefined
): number {
  if (!product) return 0;
  const firstBuyRow = parsePriceMetaFromExtraInfo(product.extra_info)?.buy[0];
  if (firstBuyRow?.unit === "piece") {
    return Math.round((firstBuyRow.price / resolveStandardBarLengthM(product)) * 10000) / 10000;
  }
  return Number(product.buy_price) || 0;
}

/** The pieces of a receipt line: whole ones, or the sizes typed (an area product: "2.44x1.22, 2x1"). */
export function buildMetricPieces(mode: MetricReceiveMode, fullBarCount: number, customInput: string, product: CutProduct): PieceSize[] {
  const area = cutModeOf(product) === "area";
  if (mode === "full_bars") {
    const full: PieceSize = area
      ? { length_m: fullMeasure(product), side_l: Number(product.base_length) || undefined, side_w: Number(product.base_width) || undefined }
      : { length_m: resolveStandardBarLengthM(product as Product) };
    return Array.from({ length: Math.max(0, Math.floor(fullBarCount)) }, () => ({ ...full }));
  }
  return parsePieces(customInput, area ? "area" : "length").pieces;
}

export function buildMetricLengths(
  mode: MetricReceiveMode,
  fullBarCount: number,
  customInput: string,
  standardLengthM: number
): number[] {
  if (mode === "full_bars") {
    const count = Math.max(0, Math.floor(fullBarCount));
    return Array.from({ length: count }, () => standardLengthM);
  }
  return parsePieces(customInput, "length").pieces.map((piece) => piece.length_m);
}

/** The pieces of so many metres when their lengths are not known: whole sheets, and the rest as one piece. */
export function lengthsFromMetres(metres: number, standardLengthM: number): number[] {
  const total = Math.round((Number(metres) || 0) * 1000) / 1000;
  if (total <= 0 || standardLengthM <= 0) return [];
  const sheets = Math.floor(total / standardLengthM + 1e-9);
  const rest = Math.round((total - sheets * standardLengthM) * 1000) / 1000;
  return [...Array.from({ length: sheets }, () => standardLengthM), ...(rest > 0 ? [rest] : [])];
}

export function totalMetricMeters(lengths: number[]): number {
  return Math.round(lengths.reduce((sum, length) => sum + length, 0) * 1000) / 1000;
}

export async function applyMetricStockReceipt(
  productId: string,
  warehouseId: string,
  lengths: PieceSize[],
  fullSheetLengthM: number
): Promise<number> {
  if (lengths.length === 0) return 0;
  return addPolywoodStockFromPieces(productId, warehouseId, lengths, fullSheetLengthM);
}

export async function applyMetricPurchaseReceipts(
  items: PurchaseLineItem[],
  warehouseId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  for (const item of items) {
    if (!item.product_id) continue;

    const { data: product, error } = await supabase
      .from("products")
      .select("*")
      .eq("id", item.product_id)
      .maybeSingle();

    if (error) {
      return { ok: false, error: error.message };
    }
    if (!product || !isMetricProduct(product as Product)) continue;

    const standardLengthM = resolveStandardBarLengthM(product as Product);
    const sheet = product.is_dimensional === true || product.inventory_mode === POLYWOOD_INVENTORY_MODE;
    if (!item.metric_receive_mode && !sheet) continue;
    const typed = buildMetricPieces(
      item.metric_receive_mode ?? "full_bars",
      item.metric_full_bar_count || 0,
      item.metric_custom_lengths || "",
      product as Product
    );
    // A line whose lengths are not known (an older draft, a scanned product) still makes its pieces.
    const lengths = typed.length || !sheet ? typed : lengthsFromMetres(item.quantity, standardLengthM).map((length_m) => ({ length_m }));

    if (lengths.length === 0) {
      return {
        ok: false,
        error: `${item.product_name}: parça uzunluqları təyin olunmayıb`,
      };
    }

    try {
      await applyMetricStockReceipt(item.product_id, warehouseId, lengths, standardLengthM);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Metrik stok qəbulu alınmadı",
      };
    }
  }

  return { ok: true };
}
