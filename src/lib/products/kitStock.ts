/**
 * KIT-2: a combined product (kit: products.is_composite + product_bom, e.g. "Aren Ag Eiffel" = the Aren top and
 * the Eiffel base) has no stock of its own; its components have. Sales and consignment move the components;
 * purchases, opening balances, counts, write-offs and production refuse a kit ("use its components").
 * The database says so with `kit_not_stocked: <name> — ...` (stock_move, migration 20261227100000).
 */

export const KIT_NOT_STOCKED_CODE = "kit_not_stocked";

type MaybeKit = { is_composite?: boolean | null } | null | undefined;

export function isKitProduct(product: MaybeKit): boolean {
  return Boolean(product?.is_composite);
}

/** The list without kits: what a picker offers where stock comes in or is counted. */
export function withoutKits<T extends { is_composite?: boolean | null }>(products: readonly T[]): T[] {
  return products.filter((product) => !isKitProduct(product));
}

/** The kit named in a `kit_not_stocked` database error, else null. */
export function kitNotStockedName(raw: string | null | undefined): string | null {
  const m = /kit_not_stocked: ([\s\S]+?) — /.exec(raw || "");
  return m ? m[1].trim() : null;
}

/** "Aren Ag Eiffel, Kit 2": at most `limit` names, then "+N". */
export function describeKitNames(names: readonly string[], limit = 5): string {
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))];
  const shown = unique.slice(0, limit).join(", ");
  return unique.length > limit ? `${shown} +${unique.length - limit}` : shown;
}

/**
 * How many kits a warehouse can give out: the fewest whole kits its components allow
 * (component stock ÷ BOM quantity). A kit without components gives none.
 */
export function kitAvailableQty(components: readonly { quantity: number; stock: number }[]): number {
  if (components.length === 0) return 0;
  let min = Infinity;
  for (const c of components) {
    const per = Number(c.quantity) > 0 ? Number(c.quantity) : 1;
    const stock = Number(c.stock) || 0;
    min = Math.min(min, Math.floor((stock + 1e-9) / per));
  }
  return Math.max(0, min);
}

/** What the assistant hears when a purchase draft names a kit: it asks the user for the components instead. */
export function kitPurchaseAsk(name: string): string {
  return `"${name}" is a combined product (kit): it has no stock of its own, so a purchase lists its components. Ask the user which components were bought.`;
}
