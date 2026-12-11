import type { InitialBalanceLineItem } from "./initialBalanceTypes";
import { isMetricProduct, resolveMetricBuyCostPerMeter } from "@/lib/polywood/metricReceive";
import { cutModeOf, formatPieces, measureUnit, parsePieces, totalMeasure, type PieceSize } from "@/lib/pieces/cutProduct";
import type { Product } from "@/types/database.types";

/** The pieces of a line as stored: numbers, or "2.44x1.22" for an area product. */
export function storedPieces(row: Pick<InitialBalanceLineItem, "unit" | "piece_lengths_input">): (number | string)[] {
  const pieces = parsePieces(row.piece_lengths_input, row.unit === "m²" ? "area" : "length").pieces;
  return pieces.map((piece) => (piece.side_l ? formatPieces([piece]) : piece.length_m));
}

export function readStoredPieces(raw: unknown): PieceSize[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((value) => parsePieces(String(value), /[x×]/.test(String(value)) ? "area" : "length").pieces);
}

export function formatPieceLengthsInput(lengths: number[]): string {
  return lengths.map((length) => String(length)).join(", ");
}

export function calcInitialBalanceLineTotal(
  item: Pick<InitialBalanceLineItem, "is_metric" | "metric_total_meters" | "quantity" | "unit_cost">
): number {
  const qty = item.is_metric ? item.metric_total_meters : item.quantity;
  return Math.round(qty * item.unit_cost * 100) / 100;
}

export function createEmptyInitialBalanceLine(): InitialBalanceLineItem {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    product_id: "",
    product_code: "",
    product_name: "",
    unit: "Ədəd",
    quantity: 0,
    unit_cost: 0,
    line_total: 0,
    is_metric: false,
    metric_total_meters: 0,
    piece_lengths_input: "",
  };
}

export function applyProductToInitialBalanceLine(
  row: InitialBalanceLineItem,
  product: Product
): InitialBalanceLineItem {
  const metric = isMetricProduct(product);
  // Metric lines are valued per metre (quantity is metres).
  const unitCost = metric ? resolveMetricBuyCostPerMeter(product) : Number(product.buy_price) || 0;
  const next: InitialBalanceLineItem = {
    ...row,
    product_id: product.id,
    product_code: product.code || "",
    product_name: product.name,
    unit: metric ? (cutModeOf(product) ? measureUnit(product) : "Metr") : product.unit || "Ədəd",
    is_metric: metric,
    unit_cost: unitCost,
    quantity: metric ? 0 : row.quantity || 0,
    metric_total_meters: metric ? row.metric_total_meters : 0,
    piece_lengths_input: metric ? row.piece_lengths_input : "",
  };
  next.line_total = calcInitialBalanceLineTotal(next);
  return next;
}

export function syncMetricLineFromPieces(row: InitialBalanceLineItem): InitialBalanceLineItem {
  const totalMeters = totalMeasure(parsePieces(row.piece_lengths_input, row.unit === "m²" ? "area" : "length").pieces);
  const next = {
    ...row,
    metric_total_meters: totalMeters,
    quantity: totalMeters,
  };
  next.line_total = calcInitialBalanceLineTotal(next);
  return next;
}
