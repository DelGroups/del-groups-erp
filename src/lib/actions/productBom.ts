"use server";
import { serverT } from "@/i18n/server";

import {
  ActionAuthError,
  requirePermissionAction,
} from "@/lib/auth/serverActionAuth";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import type { Tables } from "@/types/supabase.generated";
import type { ProductBomInput } from "@/lib/products/bom";
import { fetchSaleStockAction } from "@/lib/actions/saleStock";
import { saleAvailable } from "@/lib/sales/saleStock";

export async function saveProductBomAction(
  parentProductId: string,
  rows: ProductBomInput[],
  isComposite: boolean
): Promise<{ success: boolean; error?: string }> {
  try {
    await requirePermissionAction("can_manage_products");
    const admin = await createSupabaseAdminClient();

    const { error: productError } = await admin
      .from("products")
      .update({ is_composite: isComposite })
      .eq("id", parentProductId);

    if (productError) return { success: false, error: productError.message };

    const { error: deleteError } = await admin
      .from("product_bom")
      .delete()
      .eq("parent_product_id", parentProductId);

    if (deleteError) return { success: false, error: deleteError.message };

    if (!isComposite) {
      return { success: true };
    }

    const payload = rows
      .filter((row) => row.componentProductId && row.quantity > 0)
      .map((row) => ({
        parent_product_id: parentProductId,
        component_product_id: row.componentProductId,
        quantity: row.quantity,
      }));

    if (payload.length === 0) {
      return { success: false, error: (await serverT())("products.bom.required") };
    }

    const { error: insertError } = await admin.from("product_bom").insert(payload);
    if (insertError) return { success: false, error: insertError.message };

    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return {
      success: false,
      error: err instanceof Error ? err.message : (await serverT())("products.bomErrors.notSaved"),
    };
  }
}

export async function fetchProductAvailableStockAction(
  productId: string
): Promise<{ success: boolean; stock: number; error?: string }> {
  try {
    await requirePermissionAction("can_view_products");
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin.rpc("get_product_available_stock", {
      p_product_id: productId,
    });

    if (error) return { success: false, stock: 0, error: error.message };
    const stock = Number(data);
    return { success: true, stock: Number.isFinite(stock) ? stock : 0 };
  } catch (err) {
    return {
      success: false,
      stock: 0,
      error: err instanceof Error ? err.message : (await serverT())("products.bomErrors.stockNotLoaded"),
    };
  }
}

export async function fetchCompositeAvailableStockAction(
  productId: string
): Promise<{ success: boolean; stock: number; error?: string }> {
  try {
    await requirePermissionAction("can_view_products");
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin.rpc("get_composite_available_stock", {
      p_product_id: productId,
    });

    if (error) return { success: false, stock: 0, error: error.message };
    const stock = Number(data);
    return { success: true, stock: Number.isFinite(stock) ? stock : 0 };
  } catch (err) {
    return {
      success: false,
      stock: 0,
      error: err instanceof Error ? err.message : (await serverT())("products.bomErrors.kitStockNotLoaded"),
    };
  }
}

export async function fetchProductStocksBatchAction(
  productIds: string[],
  /** KIT-3: the stock of this warehouse (a kit: the whole kits its components allow there) instead of all. */
  warehouseId?: string
): Promise<{ success: boolean; stocks: Record<string, number>; error?: string }> {
  if (warehouseId) {
    const result = await fetchSaleStockAction(productIds);
    if (!result.success) return { success: false, stocks: {}, error: result.error };
    const inWarehouse: Record<string, number> = {};
    for (const id of productIds) inWarehouse[id] = saleAvailable(result.data, id, warehouseId) ?? 0;
    return { success: true, stocks: inWarehouse };
  }
  try {
    await requirePermissionAction("can_view_products");
    const uniqueIds = Array.from(new Set(productIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
      return { success: true, stocks: {} };
    }

    const admin = await createSupabaseAdminClient();
    const { data: productRows, error: productError } = await admin
      .from("products")
      .select("id, is_composite")
      .in("id", uniqueIds);

    if (productError) {
      return { success: false, stocks: {}, error: productError.message };
    }

    const compositeIds = new Set(
      (productRows || [])
        .filter((row) => Boolean(row.is_composite))
        .map((row) => String(row.id))
    );

    const stocks: Record<string, number> = {};
    await Promise.all(
      uniqueIds.map(async (productId) => {
        const rpcName = compositeIds.has(productId)
          ? "get_composite_available_stock"
          : "get_product_available_stock";
        const { data, error } = await admin.rpc(rpcName, { p_product_id: productId });
        stocks[productId] = !error && Number.isFinite(Number(data)) ? Number(data) : 0;
      })
    );

    return { success: true, stocks };
  } catch (err) {
    return {
      success: false,
      stocks: {},
      error: err instanceof Error ? err.message : (await serverT())("products.bomErrors.stockNotLoaded"),
    };
  }
}

export async function fetchProductBomAction(parentProductId: string) {
  try {
    await requirePermissionAction("can_manage_products");
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin
      .from("product_bom")
      .select(
        "id, parent_product_id, component_product_id, quantity, component:products!product_bom_component_product_id_fkey(id, code, name, unit, stock)"
      )
      .eq("parent_product_id", parentProductId)
      .order("created_at", { ascending: true });

    if (error) return { success: false, rows: [], error: error.message };

    const rows = (data || []).map((row) => {
      const componentRaw = row.component as Record<string, unknown> | null;
      return {
        id: String(row.id),
        componentProductId: String(row.component_product_id),
        quantity: Number(row.quantity) || 1,
        componentCode: componentRaw ? String(componentRaw.code || "") : "",
        componentName: componentRaw ? String(componentRaw.name || "") : "",
      };
    });

    return { success: true, rows };
  } catch (err) {
    return {
      success: false,
      rows: [],
      error: err instanceof Error ? err.message : (await serverT())("products.bomErrors.notLoaded"),
    };
  }
}
