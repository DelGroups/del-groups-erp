/**
 * PURCHASE-UNIT: a purchase line bought in another unit than its product's (10 packs that are 500
 * pieces). quantity, unit and unit_price are as on the supplier's invoice; stock_quantity is the
 * quantity in the product's own unit, the one that goes into stock. Null: the same unit.
 */
import { unitKey } from "@/lib/products/unitChoices";
import type { PurchaseLineItem } from "@/types/database.types";

type Line = Pick<PurchaseLineItem, "product_id" | "quantity" | "unit" | "unit_price" | "stock_quantity">;

/** The unit the product is stocked in. */
export function stockUnit(product: { unit?: string | null }): string {
  return product.unit?.trim() || "Ədəd";
}

/** The line's change when another unit is chosen: a unit other than the product's needs the stock quantity (0 until typed). */
export function lineUnitPatch(line: Line, unit: string, product: { unit?: string | null }): Pick<PurchaseLineItem, "unit" | "stock_quantity"> {
  const differs = unitKey(unit) !== unitKey(stockUnit(product));
  return { unit: unit.trim().slice(0, 40), stock_quantity: differs ? line.stock_quantity ?? 0 : null };
}

/** The line is bought in another unit, but how much goes into stock is not given yet (the database keeps 2 decimals). */
export function stockQuantityMissing(line: Pick<Line, "product_id" | "stock_quantity">): boolean {
  return Boolean(line.product_id) && line.stock_quantity != null && !(Math.round(Number(line.stock_quantity) * 100) > 0);
}

/** The line counted in the product's unit (500 pieces at 1), for comparisons with earlier prices. */
export function inStockUnit<T extends Line>(line: T, product: { unit?: string | null } | undefined): T {
  const stock = Number(line.stock_quantity) || 0;
  if (stock <= 0) return line;
  return { ...line, quantity: stock, unit: product ? stockUnit(product) : line.unit, unit_price: (line.unit_price * line.quantity) / stock };
}

/** A change made to the line in the product's unit (the assistant's fix), as a change of the line itself. */
export function fromStockUnit(line: Line, patch: Partial<PurchaseLineItem>): Partial<PurchaseLineItem> {
  const stock = Number(line.stock_quantity) || 0;
  if (stock <= 0) return patch;
  const { quantity, unit_price, ...rest } = patch;
  return {
    ...rest,
    ...(quantity === undefined ? {} : { stock_quantity: quantity }),
    ...(unit_price === undefined || !line.quantity ? {} : { unit_price: Math.round(((unit_price * stock) / line.quantity) * 10000) / 10000 }),
  };
}
