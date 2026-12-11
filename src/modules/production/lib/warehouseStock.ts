import { POLYWOOD_INVENTORY_MODE, POLYWOOD_WAREHOUSE_TYPE } from "@/lib/polywood/constants";

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

type StockAdminClient = Awaited<ReturnType<
  typeof import("@/lib/supabaseAdmin").createSupabaseAdminClient
>>;

export function resolveCatalogWarehouseStock(
  movementBalances: Map<string, number>,
  productId: string,
  catalogStock: number
): number {
  const productStock = Math.max(0, num(catalogStock));
  const movementStock = movementBalances.get(productId);

  if (movementStock !== undefined) {
    const ledgerStock = Math.max(0, movementStock);
    if (ledgerStock <= 0 && productStock > 0) return productStock;
    return ledgerStock;
  }

  return productStock;
}

export function resolveRealWarehouseStock(
  movementBalances: Map<string, number>,
  productId: string,
  catalogStock: number,
  options?: {
    productWarehouseId?: string | null;
    selectedWarehouseId?: string;
  }
): number {
  void options;
  return resolveCatalogWarehouseStock(movementBalances, productId, catalogStock);
}

/** @deprecated Use resolveRealWarehouseStock */
export function resolveStandardProductWarehouseStock(
  movementBalances: Map<string, number>,
  productId: string,
  globalStock: number
): number {
  return resolveRealWarehouseStock(movementBalances, productId, globalStock);
}

export async function warehouseStockBalancesFromMovements(
  admin: StockAdminClient,
  warehouseId: string
): Promise<Map<string, number>> {
  const { data, error } = await admin
    .from("stock_movements")
    .select("product_id, movement_type, quantity")
    .eq("warehouse_id", warehouseId);

  if (error || !data?.length) return new Map();

  const balances = new Map<string, number>();
  for (const row of data) {
    if (!row.product_id) continue;
    const delta = row.movement_type === "in" ? num(row.quantity) : -num(row.quantity);
    balances.set(row.product_id, (balances.get(row.product_id) || 0) + delta);
  }
  return balances;
}

export async function getPolywoodWarehouseProductStock(
  admin: StockAdminClient,
  warehouseId: string,
  productId: string
): Promise<number> {
  const { data, error } = await admin
    .from("polywood_pieces")
    .select("length_m")
    .eq("warehouse_id", warehouseId)
    .eq("product_id", productId)
    .eq("status", "available");

  if (error || !data?.length) return 0;

  const total = data.reduce((sum, piece) => sum + num(piece.length_m), 0);
  return Math.round(total * 100) / 100;
}

/** PRODUCTION-PIECES: the warehouse holding the most available metres (m²) of a product's pieces, or null. */
export async function warehouseWithMostPieces(admin: StockAdminClient, productId: string): Promise<string | null> {
  const { data, error } = await admin
    .from("polywood_pieces")
    .select("warehouse_id, length_m")
    .eq("product_id", productId)
    .eq("status", "available");
  if (error || !data?.length) return null;
  return mostPiecesWarehouse(data as { warehouse_id?: string | null; length_m?: number | string | null }[]);
}

export function mostPiecesWarehouse(pieces: readonly { warehouse_id?: string | null; length_m?: number | string | null }[]): string | null {
  const total = new Map<string, number>();
  for (const piece of pieces) {
    if (!piece.warehouse_id) continue;
    total.set(piece.warehouse_id, (total.get(piece.warehouse_id) || 0) + num(piece.length_m));
  }
  let best: string | null = null;
  for (const [id, metres] of total) if (metres > 0 && (best === null || metres > (total.get(best) || 0))) best = id;
  return best;
}

export async function getWarehouseProductAvailableStock(
  admin: StockAdminClient,
  input: {
    warehouseId: string;
    productId: string;
    globalStock: number;
    productWarehouseId?: string | null;
    inventoryMode?: string | null;
    warehouseType?: string | null;
  }
): Promise<number> {
  // PRODUCTION-PIECES: a product sold with cutting is counted from its pieces in any warehouse, and any other
  // product from its movements, whatever the warehouse's type; the type only decides when the mode is unknown.
  const isPolywood =
    input.inventoryMode === POLYWOOD_INVENTORY_MODE ||
    (input.inventoryMode == null && input.warehouseType === POLYWOOD_WAREHOUSE_TYPE);

  if (isPolywood) {
    return getPolywoodWarehouseProductStock(admin, input.warehouseId, input.productId);
  }

  const movementBalances = await warehouseStockBalancesFromMovements(admin, input.warehouseId);
  return resolveRealWarehouseStock(movementBalances, input.productId, input.globalStock, {
    productWarehouseId: input.productWarehouseId,
    selectedWarehouseId: input.warehouseId,
  });
}

export function hasWarehouseStockShortage(requestedQty: number, availableStock: number): boolean {
  return requestedQty > availableStock;
}

export function warehouseStockShortageDelta(requestedQty: number, availableStock: number): number {
  return hasWarehouseStockShortage(requestedQty, availableStock)
    ? Math.max(0, requestedQty - availableStock)
    : 0;
}
