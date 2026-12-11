/** PIECES-GENERAL: the pieces of a product may be in any warehouse. */
import { supabase } from "@/lib/supabase";

/** The warehouse a line takes its pieces from: the preferred one when it has any, else the one with the most. */
export function bestPieceWarehouse(rows: readonly { warehouse_id: string | null; length_m: number | string }[], preferred: string | null): string | null {
  const totals = new Map<string, number>();
  for (const row of rows) if (row.warehouse_id) totals.set(row.warehouse_id, (totals.get(row.warehouse_id) ?? 0) + Number(row.length_m));
  if (preferred && totals.has(preferred)) return preferred;
  return [...totals.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export async function findPieceWarehouse(productId: string, preferred: string | null): Promise<string | null> {
  const { data } = await supabase.from("polywood_pieces").select("warehouse_id, length_m").eq("product_id", productId).eq("status", "available").limit(1000);
  return bestPieceWarehouse(data ?? [], preferred);
}
