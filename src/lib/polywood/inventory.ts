import { syncPolywoodProductStockFromPieces } from "@/lib/inventory/polywoodStock";
import { supabase } from "@/lib/supabase";
import {
  DEFAULT_FULL_SHEET_LENGTH_M,
  isFullSheetLength,
  POLYWOOD_INVENTORY_MODE,
  POLYWOOD_WAREHOUSE_TYPE,
} from "@/lib/polywood/constants";
import { generatePieceBarcode } from "@/lib/products/generateBarcode";
import { buildInventorySummary, summariesByProduct } from "@/lib/polywood/pieceSummaries";

export { buildInventorySummary, summariesByProduct } from "@/lib/polywood/pieceSummaries";
import type { PieceSize } from "@/lib/pieces/cutProduct";
import type { Product, Warehouse } from "@/types/database.types";
import type {
  PolywoodInventorySummary,
  PolywoodPiece,
  PolywoodPieceInsert,
} from "@/lib/polywood/types";

export function isPolywoodWarehouse(warehouse: Pick<Warehouse, "warehouse_type"> | null | undefined): boolean {
  return warehouse?.warehouse_type === POLYWOOD_WAREHOUSE_TYPE;
}

export function isPolywoodProduct(product: Pick<Product, "inventory_mode"> | null | undefined): boolean {
  return product?.inventory_mode === POLYWOOD_INVENTORY_MODE;
}

export async function fetchPolywoodWarehouse(): Promise<Warehouse | null> {
  const { data, error } = await supabase
    .from("warehouses")
    .select("*")
    .eq("warehouse_type", POLYWOOD_WAREHOUSE_TYPE)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return (data as Warehouse) || null;
}

export async function fetchAvailablePolywoodPieces(
  productId: string,
  warehouseId: string
): Promise<PolywoodPiece[]> {
  const { data, error } = await supabase
    .from("polywood_pieces")
    .select("*")
    .eq("product_id", productId)
    .eq("warehouse_id", warehouseId)
    .eq("status", "available")
    .order("piece_type", { ascending: true })
    .order("length_m", { ascending: true });

  if (error) throw new Error(error.message);
  return (data as PolywoodPiece[]) || [];
}

export async function fetchPolywoodSummariesByWarehouse(
  warehouseId: string
): Promise<Map<string, PolywoodInventorySummary>> {
  const { data, error } = await supabase
    .from("polywood_pieces")
    .select("*")
    .eq("warehouse_id", warehouseId)
    .eq("status", "available");

  if (error) throw new Error(error.message);
  return summariesByProduct((data as PolywoodPiece[]) || [], warehouseId);
}

/**
 * Every available piece of every product, in every warehouse (the plywood warehouse is an ordinary one, of any
 * name): the Products list's stock column. Read in pages, since a request returns at most 1000 rows.
 */
export async function fetchPieceSummariesAllWarehouses(): Promise<Map<string, PolywoodInventorySummary>> {
  const pageSize = 1000;
  const pieces: PolywoodPiece[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("polywood_pieces")
      .select("*")
      .eq("status", "available")
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = (data as PolywoodPiece[]) || [];
    pieces.push(...page);
    if (page.length < pageSize) break;
  }
  return summariesByProduct(pieces, "");
}

export async function fetchPolywoodInventorySummary(
  productId: string,
  warehouseId: string,
  fullSheetLengthM = DEFAULT_FULL_SHEET_LENGTH_M
): Promise<PolywoodInventorySummary> {
  const pieces = await fetchAvailablePolywoodPieces(productId, warehouseId);
  return buildInventorySummary(productId, warehouseId, pieces, fullSheetLengthM);
}

export async function syncPolywoodProductStock(productId: string, warehouseId: string): Promise<void> {
  await syncPolywoodProductStockFromPieces(supabase, productId, warehouseId);
}

export async function insertPolywoodPieces(rows: PolywoodPieceInsert[]): Promise<void> {
  if (rows.length === 0) return;
  const withCodes = rows.map((row) => {
    const barcode = row.barcode || generatePieceBarcode();
    return {
      ...row,
      barcode,
      qr_code: row.qr_code || barcode,
    };
  });
  const { error } = await supabase.from("polywood_pieces").insert(withCodes);
  if (error) throw new Error(error.message);
}

export async function addPolywoodStockFromLengths(productId: string, warehouseId: string, lengthsM: number[], fullSheetLengthM: number): Promise<number> {
  return addPolywoodStockFromPieces(productId, warehouseId, lengthsM.map((length_m) => ({ length_m })), fullSheetLengthM);
}

/** Pieces of any size; the sides of an area product's piece when they are known. */
export async function addPolywoodStockFromPieces(
  productId: string,
  warehouseId: string,
  pieces: readonly PieceSize[],
  fullSheetLengthM: number
): Promise<number> {
  const now = new Date().toISOString();
  const rows: PolywoodPieceInsert[] = pieces
    .filter((piece) => piece.length_m > 0)
    .map(({ length_m: length, side_l, side_w }) => ({
      product_id: productId,
      warehouse_id: warehouseId,
      length_m: Math.round(length * 1000) / 1000,
      piece_type: isFullSheetLength(length, fullSheetLengthM) ? "full" : "cut",
      status: "available",
      notes: null,
      sale_item_id: null,
      updated_at: now,
      ...(side_l && side_w ? { side_l, side_w } : {}),
    }));

  await insertPolywoodPieces(rows);
  await syncPolywoodProductStock(productId, warehouseId);
  return rows.length;
}

/**
 * Any sheet/roll product tracked via full sheets + off-cuts — Polywood (4m),
 * Sinelik (3.6m), or any future dimensional category. `is_dimensional` is the
 * generic flag; `inventory_mode='polywood'` is kept in sync for legacy code.
 */
export async function fetchPolywoodProducts(): Promise<Product[]> {
  const { data, error } = await supabase
    .from("products")
    .select("*")
    .or(`is_dimensional.eq.true,inventory_mode.eq.${POLYWOOD_INVENTORY_MODE}`)
    .order("name", { ascending: true });

  if (error) throw new Error(error.message);
  return (data as Product[]) || [];
}

export interface PolywoodProductInventoryRow {
  product: Product;
  summary: PolywoodInventorySummary;
}

export async function fetchAllPolywoodInventory(
  warehouseId: string
): Promise<PolywoodProductInventoryRow[]> {
  const products = await fetchPolywoodProducts();
  const rows: PolywoodProductInventoryRow[] = [];

  for (const product of products) {
    const fullSheetLengthM = Number(product.full_sheet_length_m) || DEFAULT_FULL_SHEET_LENGTH_M;
    const summary = await fetchPolywoodInventorySummary(product.id, warehouseId, fullSheetLengthM);
    rows.push({ product, summary });
  }

  return rows;
}
