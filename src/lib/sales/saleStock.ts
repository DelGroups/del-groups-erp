/**
 * KIT-3: the stock a sales invoice needs against the stock its warehouses have, the way posting checks it
 * (build_and_validate_sale_stock_demand): a kit line asks for its components, the demand of every line is added
 * up per product and warehouse, and a line without a warehouse takes from the default one.
 * The data comes from fetchSaleStockAction; nothing here reads the database.
 */

export interface SaleStockProduct {
  id: string;
  code: string;
  name: string;
  unit: string;
  /** A kit (is_composite): it has no stock of its own, its components do. */
  isKit: boolean;
  /** Services carry no stock. */
  isService: boolean;
  /** Polywood pieces are counted over all warehouses (as posting does). */
  isPolywood: boolean;
  /** Stock over all warehouses (products.stock). */
  totalStock: number;
  /** A kit's composition. */
  components: { productId: string; quantity: number }[];
}

export interface SaleStockData {
  products: Record<string, SaleStockProduct>;
  /** Stock by `${productId}:${warehouseId}`. */
  stock: Record<string, number>;
  /** What this posted invoice already took (an amendment gives it back first), by the same key. */
  held: Record<string, number>;
  warehouses: Record<string, string>;
  defaultWarehouseId: string | null;
}

export interface SaleStockLine {
  id: string;
  product_id: string | null | undefined;
  warehouse_id?: string | null;
  quantity: number;
  /** A Polywood metre / sheet line: checked by its own rules. */
  polywood_sale_mode?: string | null;
}

export interface SaleStockShortage {
  productId: string;
  code: string;
  name: string;
  unit: string;
  warehouseId: string | null;
  warehouseName: string;
  needed: number;
  available: number;
  /** The invoice lines that ask for it. */
  lineIds: string[];
  /** A kit line is among them. */
  fromKit: boolean;
}

const EPS = 1e-6;

export const saleStockKey = (productId: string, warehouseId: string | null | undefined) => `${productId}:${warehouseId || ""}`;

/** What a warehouse has of a stocked product (with what this invoice itself holds). */
export function stockInWarehouse(data: SaleStockData, productId: string, warehouseId: string | null | undefined): number {
  const product = data.products[productId];
  const key = saleStockKey(productId, warehouseId || data.defaultWarehouseId);
  const held = data.held[key] ?? 0;
  return (product?.isPolywood ? product.totalStock : data.stock[key] ?? 0) + held;
}

/** What one unit of a line's product takes out of stock; null when the product is not loaded yet. */
export function saleLineParts(data: SaleStockData, productId: string): { productId: string; quantity: number }[] | null {
  const product = data.products[productId];
  if (!product) return null;
  if (product.isService) return [];
  if (!product.isKit) return [{ productId, quantity: 1 }];
  return product.components.filter((c) => !data.products[c.productId]?.isService);
}

/**
 * How many of a product a warehouse can give: its stock, or for a kit the fewest whole kits the components allow.
 * null: no limit to show (a service, or the stock is not loaded yet).
 */
export function saleAvailable(data: SaleStockData | null, productId: string | null | undefined, warehouseId: string | null | undefined): number | null {
  if (!data || !productId) return null;
  const product = data.products[productId];
  const parts = saleLineParts(data, productId);
  if (!product || !parts) return null;
  if (product.isService) return null;
  if (!product.isKit) return stockInWarehouse(data, productId, warehouseId);
  if (parts.length === 0) return 0;
  let min = Infinity;
  for (const part of parts) {
    const per = part.quantity > 0 ? part.quantity : 1;
    min = Math.min(min, Math.floor((stockInWarehouse(data, part.productId, warehouseId) + EPS) / per));
  }
  return Math.max(0, min);
}

/** Every product the lines ask for more of than their warehouse has, in the order of the lines. */
export function saleStockShortages(data: SaleStockData | null, lines: readonly SaleStockLine[]): SaleStockShortage[] {
  if (!data) return [];
  const demand = new Map<string, { productId: string; warehouseId: string | null; needed: number; lineIds: string[]; fromKit: boolean }>();
  for (const line of lines) {
    const quantity = Number(line.quantity) || 0;
    if (!line.product_id || quantity <= 0 || (line.polywood_sale_mode ?? "").trim()) continue;
    const parts = saleLineParts(data, line.product_id);
    if (!parts) continue;
    const warehouseId = line.warehouse_id || data.defaultWarehouseId;
    for (const part of parts) {
      const key = saleStockKey(part.productId, warehouseId);
      const entry = demand.get(key) ?? { productId: part.productId, warehouseId, needed: 0, lineIds: [], fromKit: false };
      entry.needed += quantity * part.quantity;
      if (!entry.lineIds.includes(line.id)) entry.lineIds.push(line.id);
      if (data.products[line.product_id].isKit) entry.fromKit = true;
      demand.set(key, entry);
    }
  }
  const shortages: SaleStockShortage[] = [];
  for (const entry of demand.values()) {
    const available = stockInWarehouse(data, entry.productId, entry.warehouseId);
    if (entry.needed <= available + EPS) continue;
    const product = data.products[entry.productId];
    shortages.push({
      ...entry,
      code: product?.code ?? "",
      name: product?.name ?? "",
      unit: product?.unit ?? "",
      warehouseName: (entry.warehouseId && data.warehouses[entry.warehouseId]) || "",
      available: Math.max(0, available),
    });
  }
  return shortages;
}

export function formatStockQty(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

/** One shortage as a form message: the product (a kit's component), what is needed, what there is, and where. */
export function saleShortageIssue(shortage: SaleStockShortage): { key: string; params: Record<string, string | number> } {
  return {
    key: "invoice.stockShortage",
    params: {
      product: [shortage.code, shortage.name].filter(Boolean).join(" "),
      warehouse: shortage.warehouseName || "—",
      available: `${formatStockQty(shortage.available)} ${shortage.unit}`.trim(),
      needed: `${formatStockQty(shortage.needed)} ${shortage.unit}`.trim(),
    },
  };
}

export function saleShortageMessage(
  t: (key: string, params?: Record<string, string | number>) => string,
  shortage: SaleStockShortage
): string {
  const issue = saleShortageIssue(shortage);
  return t(issue.key, issue.params);
}

/** The database's refusal at posting (public.stock_shortage_message), as the same message; null for any other error. */
export function parseStockShortage(raw: string): Record<string, string> | null {
  const m = /Stok kifayət etmir: ([\s\S]+?) — «([^»]*)» anbarında mövcud (-?[\d.,]+), tələb (-?[\d.,]+)/.exec(raw);
  return m ? { product: m[1].trim(), warehouse: m[2], available: formatStockQty(Number(m[3])), needed: formatStockQty(Number(m[4])) } : null;
}
