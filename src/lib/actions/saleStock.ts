"use server";

import { requirePermissionAction, ActionAuthError } from "@/lib/auth/serverActionAuth";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { saleStockKey, type SaleStockData, type SaleStockProduct } from "@/lib/sales/saleStock";

/** The invoice form's users: whoever sees products or writes invoices. */
async function requireSaleStockAccess() {
  try {
    await requirePermissionAction("can_view_products");
  } catch (err) {
    if (!(err instanceof ActionAuthError)) throw err;
    await requirePermissionAction("can_create_invoice");
  }
}

/**
 * KIT-3: what the sales invoice form needs to check stock like posting does: the products on its lines, the
 * composition of the kits among them, and the stock of both in every warehouse. `saleId`: a posted invoice being
 * amended; what it already took counts as available to it again.
 */
export async function fetchSaleStockAction(
  productIds: string[],
  saleId?: string | null
): Promise<{ success: true; data: SaleStockData } | { success: false; error: string }> {
  try {
    await requireSaleStockAccess();
    const ids = [...new Set(productIds.filter(Boolean))].slice(0, 500);
    const data: SaleStockData = { products: {}, stock: {}, held: {}, warehouses: {}, defaultWarehouseId: null };
    if (ids.length === 0) return { success: true, data };
    const admin = await createSupabaseAdminClient();

    const [bom, warehouses] = await Promise.all([
      admin.from("product_bom").select("parent_product_id, component_product_id, quantity").in("parent_product_id", ids),
      admin.from("warehouses").select("id, name, is_default, created_at").order("created_at", { ascending: true }).order("id", { ascending: true }),
    ]);
    if (bom.error) throw new Error(bom.error.message);
    if (warehouses.error) throw new Error(warehouses.error.message);
    for (const w of warehouses.data ?? []) {
      data.warehouses[w.id] = String(w.name ?? "");
      if (w.is_default && !data.defaultWarehouseId) data.defaultWarehouseId = w.id;
    }

    const allIds = [...new Set([...ids, ...(bom.data ?? []).map((row) => row.component_product_id)])];
    const [products, stocks] = await Promise.all([
      admin.from("products").select("id, code, name, unit, stock, is_composite, is_service, inventory_mode").in("id", allIds),
      admin.from("warehouse_stocks").select("product_id, warehouse_id, current_stock").in("product_id", allIds),
    ]);
    if (products.error) throw new Error(products.error.message);
    if (stocks.error) throw new Error(stocks.error.message);

    for (const p of products.data ?? []) {
      const isKit = Boolean(p.is_composite);
      data.products[p.id] = {
        id: p.id,
        code: String(p.code ?? ""),
        name: String(p.name ?? ""),
        unit: String(p.unit ?? ""),
        isKit,
        isService: Boolean(p.is_service),
        isPolywood: p.inventory_mode === "polywood",
        totalStock: Number(p.stock) || 0,
        components: isKit
          ? (bom.data ?? [])
              .filter((row) => row.parent_product_id === p.id)
              .map((row) => ({ productId: row.component_product_id, quantity: Number(row.quantity) || 1 }))
          : [],
      } satisfies SaleStockProduct;
    }
    // A row without a warehouse belongs to the default one, unless that has its own (public.stock_available).
    for (const row of stocks.data ?? []) {
      if (row.warehouse_id) data.stock[saleStockKey(row.product_id, row.warehouse_id)] = Number(row.current_stock) || 0;
    }
    for (const row of stocks.data ?? []) {
      if (row.warehouse_id || !data.defaultWarehouseId) continue;
      data.stock[saleStockKey(row.product_id, data.defaultWarehouseId)] ??= Number(row.current_stock) || 0;
    }

    if (saleId) data.held = await heldByPostedSale(admin, saleId, data);
    return { success: true, data };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "error" };
  }
}

async function heldByPostedSale(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  saleId: string,
  data: SaleStockData
): Promise<Record<string, number>> {
  const held: Record<string, number> = {};
  const { data: sale } = await admin.from("sales").select("status").eq("id", saleId).maybeSingle();
  if (sale?.status !== "posted") return held;
  const [items, parts] = await Promise.all([
    admin.from("sale_items").select("id, product_id, warehouse_id, quantity, polywood_sale_mode").eq("sale_id", saleId),
    admin.from("sale_item_components").select("sale_item_id, component_product_id, warehouse_id, total_qty").eq("sale_id", saleId),
  ]);
  const add = (productId: string, warehouseId: string | null, qty: number) => {
    const key = saleStockKey(productId, warehouseId || data.defaultWarehouseId);
    held[key] = (held[key] ?? 0) + qty;
  };
  const kitLines = new Set<string>();
  for (const part of parts.data ?? []) {
    kitLines.add(part.sale_item_id);
    add(part.component_product_id, part.warehouse_id, Number(part.total_qty) || 0);
  }
  for (const item of items.data ?? []) {
    if (!item.product_id || kitLines.has(item.id) || (item.polywood_sale_mode ?? "").trim()) continue;
    if (!data.products[item.product_id]?.isKit) add(item.product_id, item.warehouse_id, Number(item.quantity) || 0);
  }
  return held;
}
