/** PIECES-GENERAL: the pieces of a product in a warehouse. */
import { supabase } from "@/lib/supabase";
import { cutModeOf, measureUnit, type CutMode, type CutProduct } from "./cutProduct";
import type { StockPiece } from "./planCuts";

export interface ProductPieces {
  /** null: not a product sold with cutting. */
  mode: CutMode | null;
  unit: string;
  pieces: StockPiece[];
}

/** `documentId`: also the pieces that document took out (it is being edited). */
export async function fetchProductPieces(productId: string, warehouseId: string, documentId?: string | null): Promise<ProductPieces> {
  const product = await supabase.from("products").select("*").eq("id", productId).maybeSingle();
  if (product.error) throw new Error(product.error.message);
  const mode = cutModeOf(product.data as CutProduct | null);
  const unit = measureUnit(product.data as CutProduct | null);
  if (!mode) return { mode, unit, pieces: [] };
  const status = documentId ? `status.eq.available,consumed_by_document_id.eq.${documentId}` : "status.eq.available";
  const pieces: StockPiece[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await supabase.from("polywood_pieces").select("*").eq("product_id", productId).eq("warehouse_id", warehouseId).or(status).order("length_m", { ascending: false }).order("created_at").order("id").range(from, from + 999);
    if (page.error) throw new Error(page.error.message);
    pieces.push(...(page.data as unknown as StockPiece[]));
    if (page.data.length < 1000) break;
  }
  return { mode, unit, pieces };
}

/** Pieces of one size, for a list to choose from: the oldest first inside a size. */
export function groupBySize(pieces: readonly StockPiece[], label: (piece: StockPiece) => string): { label: string; pieces: StockPiece[] }[] {
  const groups = new Map<string, StockPiece[]>();
  for (const piece of pieces) {
    const key = label(piece);
    groups.set(key, [...(groups.get(key) ?? []), piece]);
  }
  return [...groups].map(([key, list]) => ({ label: key, pieces: list }));
}
