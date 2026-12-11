import type { Product } from "@/types/database.types";
import { saleAvailable, stockInWarehouse, type SaleStockData, type SaleStockProduct, type SaleStockShortage } from "./saleStock";

/**
 * KIT-UI: kits put together on a sales invoice. A new kit is only data in the form (its id is the id the product
 * will get) until the invoice is saved; nothing here reads the database.
 */

export interface KitComponent {
  productId: string;
  quantity: number;
}

/** A kit is sold by the piece (the database's default unit). */
export const KIT_UNIT = "Ədəd";

export interface PendingKit {
  /** The id its product gets when the invoice is saved. */
  id: string;
  name: string;
  sellPrice: number;
  components: KitComponent[];
}

/** Rows with a product and a quantity; the same product twice is added up. */
export function cleanKitComponents(rows: readonly KitComponent[]): KitComponent[] {
  const byId = new Map<string, number>();
  for (const row of rows) {
    const quantity = Number(row.quantity) || 0;
    if (!row.productId || quantity <= 0) continue;
    byId.set(row.productId, (byId.get(row.productId) ?? 0) + quantity);
  }
  return [...byId].map(([productId, quantity]) => ({ productId, quantity }));
}

/** Equal for two kits of the same components in the same quantities, whatever the order. */
export function kitSignature(rows: readonly KitComponent[]): string {
  return cleanKitComponents(rows)
    .map((c) => `${c.productId}:${Math.round(c.quantity * 1e4) / 1e4}`)
    .sort()
    .join("|");
}

/** Sum of a price of the components, in cents. */
export function kitSum(rows: readonly KitComponent[], priceOf: (productId: string) => number): number {
  return Math.round(cleanKitComponents(rows).reduce((sum, c) => sum + c.quantity * (priceOf(c.productId) || 0), 0) * 100) / 100;
}

/** Code of a new kit: its components' codes ("ARN-AG-EIF-S", "VIDAx2" for two of one), at most 60 characters. */
export function kitCode(parts: readonly { code: string; quantity: number }[]): string {
  return parts
    .map((p) => ({ code: p.code.trim(), quantity: p.quantity }))
    .filter((p) => p.code)
    .map((p) => (p.quantity === 1 ? p.code : `${p.code}x${p.quantity}`))
    .join("-")
    .slice(0, 60);
}

/** A new kit as the form's product, until the invoice is saved and it gets a real one. */
export function newKitProduct(kit: PendingKit, components: readonly Product[]): Product {
  const byId = new Map(components.map((product) => [product.id, product]));
  return {
    id: kit.id,
    code: kitCode(kit.components.map((c) => ({ code: byId.get(c.productId)?.code ?? "", quantity: c.quantity }))),
    name: kit.name,
    category: components[0]?.category ?? null,
    unit: KIT_UNIT,
    buy_price: kitSum(kit.components, (id) => Number(byId.get(id)?.buy_price)),
    sell_price: kit.sellPrice,
    stock: 0,
    inventory_mode: "standard",
    is_dimensional: false,
    is_service: false,
    is_composite: true,
  };
}

/** The stock data with the invoice's new kits as products of their components. */
export function withPendingKits(data: SaleStockData | null, kits: readonly PendingKit[]): SaleStockData | null {
  if (!data || kits.length === 0) return data;
  const products: Record<string, SaleStockProduct> = { ...data.products };
  for (const kit of kits) {
    products[kit.id] = {
      id: kit.id,
      code: "",
      name: kit.name,
      unit: "",
      isKit: true,
      isService: false,
      isPolywood: false,
      totalStock: 0,
      components: kit.components,
    };
  }
  return { ...data, products };
}

export interface KitPart extends KitComponent {
  code: string;
  name: string;
  unit: string;
  /** Stock in the line's warehouse; null for a service. */
  available: number | null;
}

/** A kit's components with the stock of a warehouse; null when the product is no kit (or is not loaded yet). */
export function kitParts(data: SaleStockData | null, productId: string | null | undefined, warehouseId: string | null | undefined): KitPart[] | null {
  const product = productId ? data?.products[productId] : undefined;
  if (!data || !product?.isKit) return null;
  return product.components.map((c) => {
    const part = data.products[c.productId];
    return {
      ...c,
      code: part?.code ?? "",
      name: part?.name ?? "",
      unit: part?.unit ?? "",
      available: part && !part.isService ? stockInWarehouse(data, c.productId, warehouseId) : null,
    };
  });
}

/** How many whole kits a warehouse can give of these components; null when their stock is not known yet. */
export function kitBuildable(data: SaleStockData | null, rows: readonly KitComponent[], warehouseId: string | null | undefined): number | null {
  const components = cleanKitComponents(rows);
  if (!data || components.length === 0 || components.some((c) => !data.products[c.productId])) return null;
  const id = "kit-preview";
  return saleAvailable(withPendingKits(data, [{ id, name: "", sellPrice: 0, components }]), id, warehouseId);
}

/** Other warehouses that have a short product: [{ name, quantity }]. */
export function shortageElsewhere(data: SaleStockData | null, shortage: Pick<SaleStockShortage, "productId" | "warehouseId">): { name: string; quantity: number }[] {
  if (!data || data.products[shortage.productId]?.isPolywood) return [];
  return Object.entries(data.warehouses)
    .filter(([id]) => id !== shortage.warehouseId)
    .map(([id, name]) => ({ name, quantity: stockInWarehouse(data, shortage.productId, id) }))
    .filter((w) => w.quantity > 0);
}
