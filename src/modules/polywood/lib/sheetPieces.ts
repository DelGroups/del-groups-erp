/** The pieces list of the sheet products (/polywood): pieces grouped by product and warehouse. */
import { DEFAULT_FULL_SHEET_LENGTH_M } from "@/lib/polywood/constants";
import { supabase } from "@/lib/supabase";

export interface SheetPieceRow {
  key: string;
  productId: string;
  name: string;
  code: string;
  warehouse: string;
  metres: number;
  sheets: number;
  pieces: number;
  /** Whole sheet length of the product. */
  sheetLength: number;
  /** Every piece, longest first. */
  lengths: number[];
  /** Off-cuts: "2× 1.5 m, 1× 2 m". */
  cutText: string;
}

interface ProductInfo {
  id: string;
  name: string | null;
  code: string | null;
  full_sheet_length_m?: number | string | null;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

function countLengths(lengths: readonly number[]): [length: number, count: number][] {
  const counts = new Map<number, number>();
  for (const length of lengths) counts.set(length, (counts.get(length) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[0] - a[0]);
}

/** One row per product and warehouse; a product without pieces has one empty row, so it is seen. */
export function groupSheetPieces(
  products: readonly ProductInfo[],
  pieces: readonly { product_id: string; warehouse_id: string | null; length_m: number | string; piece_type: string }[],
  warehouseNames: ReadonlyMap<string, string>
): SheetPieceRow[] {
  const rows: SheetPieceRow[] = [];
  for (const product of products) {
    const own = pieces.filter((piece) => piece.product_id === product.id);
    const warehouseIds = [...new Set(own.map((piece) => piece.warehouse_id ?? ""))];
    for (const warehouseId of warehouseIds.length ? warehouseIds : [null]) {
      const here = own.filter((piece) => (piece.warehouse_id ?? "") === warehouseId);
      const lengths = here.map((piece) => round(Number(piece.length_m) || 0)).sort((a, b) => b - a);
      const cuts = here.filter((piece) => piece.piece_type === "cut").map((piece) => round(Number(piece.length_m) || 0));
      rows.push({
        key: `${product.id}:${warehouseId ?? ""}`,
        productId: product.id,
        name: product.name ?? "",
        code: product.code ?? "",
        warehouse: (warehouseId && warehouseNames.get(warehouseId)) || "—",
        metres: round(lengths.reduce((total, length) => total + length, 0)),
        sheets: lengths.length - cuts.length,
        pieces: lengths.length,
        sheetLength: Number(product.full_sheet_length_m) || DEFAULT_FULL_SHEET_LENGTH_M,
        lengths,
        cutText: countLengths(cuts).map(([length, count]) => `${count}× ${length} m`).join(", "),
      });
    }
  }
  return rows;
}

/** The rows under a product's row: one per piece length. */
export function sheetPieceLines(row: SheetPieceRow): SheetPieceRow[] {
  return countLengths(row.lengths).map(([length, count]) => ({
    ...row,
    key: `${row.key}#${length}`,
    lengths: [length],
    pieces: count,
    sheets: length >= row.sheetLength - 0.001 ? count : 0,
    metres: round(length * count),
  }));
}

export async function fetchSheetPieceRows(): Promise<SheetPieceRow[]> {
  const [products, warehouses] = await Promise.all([
    supabase.from("products").select("id, name, code, full_sheet_length_m").or("is_dimensional.eq.true,inventory_mode.eq.polywood").order("name"),
    supabase.from("warehouses").select("id, name"),
  ]);
  if (products.error) throw new Error(products.error.message);
  if (warehouses.error) throw new Error(warehouses.error.message);
  const pieces: { product_id: string; warehouse_id: string | null; length_m: number | string; piece_type: string }[] = [];
  // PostgREST answers at most 1000 rows at a time.
  for (let from = 0; ; from += 1000) {
    const page = await supabase.from("polywood_pieces").select("product_id, warehouse_id, length_m, piece_type").eq("status", "available").order("id").range(from, from + 999);
    if (page.error) throw new Error(page.error.message);
    pieces.push(...page.data);
    if (page.data.length < 1000) break;
  }
  return groupSheetPieces(products.data, pieces, new Map(warehouses.data.map((w) => [w.id, String(w.name ?? "")])));
}
