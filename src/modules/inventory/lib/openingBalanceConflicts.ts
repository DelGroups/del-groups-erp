/**
 * KIT-1: an opening balance ("İlkin qalıq") is for products that have no stock in that warehouse yet.
 * Posting one on top of stock that is already there ADDS the counted quantity to it (the 2026-09-28 import
 * doubled two products that way), so the post action refuses when inventory_initial_balance_conflicts()
 * returns lines. A stock receipt adds by design and is never checked.
 */

export interface OpeningBalanceConflict {
  line_no: number;
  product_id: string;
  product_name: string;
  warehouse_id: string;
  current_stock: number;
}

const formatQty = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : "?";
};

/** "Aren 2.3 Ag (403), Eiffel Standard (372)": at most `limit` products, then "+N". */
export function describeOpeningBalanceConflicts(rows: readonly OpeningBalanceConflict[], limit = 5): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const row of rows) {
    if (seen.has(row.product_id)) continue;
    seen.add(row.product_id);
    parts.push(`${row.product_name} (${formatQty(row.current_stock)})`);
  }
  const shown = parts.slice(0, limit).join(", ");
  return parts.length > limit ? `${shown} +${parts.length - limit}` : shown;
}

/** PostgREST answers PGRST202 while the function does not exist yet (the migration is not applied). */
export function isMissingConflictCheck(error: { code?: string; message?: string } | null | undefined): boolean {
  return Boolean(error && (error.code === "PGRST202" || error.code === "42883" || /could not find the function/i.test(error.message || "")));
}
