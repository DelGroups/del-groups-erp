/** PIECES-GENERAL (/polywood): every piece in stock, per product and warehouse, down to each size. */
import { cutModeOf, fullMeasure, fullUnitName, pieceLabel, totalMeasure, type CutMode, type CutProduct } from "@/lib/pieces/cutProduct";
import type { StockPiece } from "@/lib/pieces/planCuts";
import { supabase } from "@/lib/supabase";

export interface InventoryPiece extends StockPiece {
  product_id: string;
  warehouse_id: string | null;
  lot_id?: string | null;
}

export interface PieceProduct extends CutProduct {
  id: string;
  name: string | null;
  code: string | null;
}

export interface PieceRow {
  key: string;
  /** Set on a row of one size, under its product's row. */
  size: string | null;
  productId: string;
  name: string;
  code: string;
  warehouseId: string;
  warehouse: string;
  mode: CutMode;
  fullUnit: string;
  /** Metres or m². */
  measure: number;
  /** The same as whole ones. */
  asFull: number;
  full: number;
  cut: number;
  oldest: string;
  lots: string;
  pieces: InventoryPiece[];
}

export type PieceKind = "all" | "full" | "cut";
export type FormatNumber = (value: number) => string;

interface Names {
  warehouses: ReadonlyMap<string, string>;
  lots: ReadonlyMap<string, string>;
}

function rowOf(product: PieceProduct, warehouseId: string, pieces: InventoryPiece[], names: Names, size: string | null): PieceRow {
  const measure = totalMeasure(pieces);
  const full = pieces.filter((piece) => piece.piece_type !== "cut").length;
  return {
    key: `${product.id}:${warehouseId}${size === null ? "" : `#${size}:${pieces[0]?.piece_type}`}`,
    size,
    productId: product.id,
    name: product.name ?? "",
    code: product.code ?? "",
    warehouseId,
    warehouse: names.warehouses.get(warehouseId) ?? "—",
    mode: cutModeOf(product) ?? "length",
    fullUnit: fullUnitName(product),
    measure,
    asFull: Math.round((measure / (fullMeasure(product) || 1)) * 100) / 100,
    full,
    cut: pieces.length - full,
    oldest: pieces.map((piece) => piece.created_at ?? "").filter(Boolean).sort()[0] ?? "",
    lots: [...new Set(pieces.flatMap((piece) => (piece.lot_id && names.lots.get(piece.lot_id)) || []))].join(", "),
    pieces,
  };
}

/** One row per product and warehouse. A product without pieces has an empty row only when nothing is filtered. */
export function pieceRows(products: readonly PieceProduct[], pieces: readonly InventoryPiece[], names: Names, filter: { product?: string | null; warehouse?: string; kind?: PieceKind; text?: string } = {}): PieceRow[] {
  const byProduct = new Map<string, Map<string, InventoryPiece[]>>();
  for (const piece of pieces) {
    if (filter.warehouse && piece.warehouse_id !== filter.warehouse) continue;
    if (filter.kind === "full" ? piece.piece_type === "cut" : filter.kind === "cut" && piece.piece_type !== "cut") continue;
    const warehouses = byProduct.get(piece.product_id) ?? new Map<string, InventoryPiece[]>();
    byProduct.set(piece.product_id, warehouses.set(piece.warehouse_id ?? "", [...(warehouses.get(piece.warehouse_id ?? "") ?? []), piece]));
  }
  const text = (filter.text ?? "").trim().toLocaleLowerCase("az");
  const narrowed = Boolean(filter.warehouse) || (filter.kind ?? "all") !== "all";
  return products.flatMap((product) => {
    if (filter.product && product.id !== filter.product) return [];
    if (text && !`${product.code ?? ""} ${product.name ?? ""}`.toLocaleLowerCase("az").includes(text)) return [];
    const warehouses = byProduct.get(product.id);
    if (!warehouses) return narrowed ? [] : [rowOf(product, "", [], names, null)];
    return [...warehouses].map(([id, list]) => rowOf(product, id, list, names, null));
  });
}

/** The rows under a product's row: one per size, whole ones and off-cuts apart, the largest first. */
export function pieceSizeRows(row: PieceRow, product: PieceProduct, names: Names, format: FormatNumber): PieceRow[] {
  const groups = new Map<string, InventoryPiece[]>();
  for (const piece of [...row.pieces].sort((a, b) => Number(b.length_m) - Number(a.length_m))) {
    const key = `${pieceLabel(piece, row.mode, format)}|${piece.piece_type === "cut" ? "cut" : "full"}`;
    groups.set(key, [...(groups.get(key) ?? []), piece]);
  }
  return [...groups].map(([key, list]) => rowOf(product, row.warehouseId, list, names, key.split("|")[0]));
}

export interface PieceInventory extends Names {
  products: PieceProduct[];
  pieces: InventoryPiece[];
}

export async function fetchPieceInventory(): Promise<PieceInventory> {
  const [products, warehouses] = await Promise.all([
    supabase.from("products").select("*").or("is_dimensional.eq.true,inventory_mode.eq.polywood").order("name"),
    supabase.from("warehouses").select("id, name"),
  ]);
  if (products.error) throw new Error(products.error.message);
  if (warehouses.error) throw new Error(warehouses.error.message);
  const pieces: InventoryPiece[] = [];
  // PostgREST answers at most 1000 rows at a time.
  for (let from = 0; ; from += 1000) {
    const page = await supabase.from("polywood_pieces").select("*").eq("status", "available").order("id").range(from, from + 999);
    if (page.error) throw new Error(page.error.message);
    pieces.push(...(page.data as unknown as InventoryPiece[]));
    if (page.data.length < 1000) break;
  }
  const lotIds = [...new Set(pieces.flatMap((piece) => piece.lot_id || []))];
  const lots = new Map<string, string>();
  // The lot numbers are extra: without the right to see lots the page is the same.
  for (let i = 0; i < lotIds.length; i += 200) {
    const page = await supabase.from("stock_lots").select("id, lot_no").in("id", lotIds.slice(i, i + 200));
    // The lot of pieces that were in stock before lots were kept has no number of its own.
    for (const lot of page.data ?? []) if (!lot.lot_no.startsWith("UNASSIGNED")) lots.set(lot.id, lot.lot_no);
  }
  return { products: products.data as unknown as PieceProduct[], pieces, warehouses: new Map(warehouses.data.map((w) => [w.id, String(w.name ?? "")])), lots };
}
