/**
 * STK-2: line rules of the stock transfer form, pure so `node --test` covers them.
 * A product picked on a line (or found by the search box) fills that line; when the same product (no offcut)
 * is already on another line, the quantity goes there and the picked line disappears.
 */
import type { StockTransferLineInput } from "./stockTransfer";

export interface PickedProduct {
  product_id: string;
  product_code: string;
  product_name: string;
  unit: string;
  barcode: string | null;
  /** Stock of the product in the SOURCE warehouse. */
  available_stock: number;
}

/** The lookup row of a product (products table) as a picked product. */
export function pickedFromRecord(record: Record<string, unknown>, availableStock: number): PickedProduct | null {
  if (typeof record.id !== "string" || !record.id) return null;
  const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  return {
    product_id: record.id,
    product_code: text(record.code),
    product_name: text(record.name),
    unit: text(record.unit) || "Ədəd",
    barcode: text(record.barcode) || null,
    available_stock: Number.isFinite(availableStock) ? availableStock : 0,
  };
}

/**
 * Puts the picked product on line `lineId`. Another line with the same product and no offcut takes the
 * quantity instead (capped by its stock) and the picked line is removed. Chosen lots of the line are dropped.
 */
export function applyPickedProduct(lines: readonly StockTransferLineInput[], lineId: string, picked: PickedProduct): StockTransferLineInput[] {
  const target = lines.find((l) => l.id === lineId);
  if (!target) return [...lines];
  const duplicate = lines.find((l) => l.id !== lineId && l.product_id === picked.product_id && !l.offcut_id);
  if (duplicate) {
    const qty = Math.max(1, Number(target.quantity) || 1);
    return lines
      .filter((l) => l.id !== lineId)
      .map((l) => (l.id === duplicate.id ? { ...l, quantity: Math.min(l.available_stock, l.quantity + qty) } : l));
  }
  return lines.map((l) =>
    l.id === lineId
      ? {
          ...l,
          product_id: picked.product_id,
          product_code: picked.product_code,
          product_name: picked.product_name,
          unit: picked.unit,
          barcode: picked.barcode,
          offcut_id: null,
          quantity: 1,
          available_stock: picked.available_stock,
          lots: undefined,
        }
      : l,
  );
}

/** A line the user added but did not fill yet (ignored on confirm, marked in the grid). */
export function isLineMissingProduct(line: Pick<StockTransferLineInput, "product_id">): boolean {
  return !line.product_id;
}

/** What the search box does with the products that matched a typed name or code. */
export function searchOutcome<T>(matches: readonly T[]): { kind: "none" } | { kind: "one"; match: T } | { kind: "many"; matches: readonly T[] } {
  if (matches.length === 0) return { kind: "none" };
  if (matches.length === 1) return { kind: "one", match: matches[0] };
  return { kind: "many", matches };
}

/** Products the transfer can move: no services, no kits (they hold no stock of their own). */
export const TRANSFERABLE_PRODUCT_WHERE = { is_service: false, is_composite: false } as const;
