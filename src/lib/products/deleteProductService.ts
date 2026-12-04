import type { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { azMessages } from "@/i18n/messages";
import { translate } from "@/i18n/translate";

type AdminClient = Awaited<ReturnType<typeof createSupabaseAdminClient>>;

export type DeleteProductServiceResult = { success: boolean; error?: string };

type Translate = (key: string) => string;
const azT: Translate = (key) => translate(azMessages, key);

/** Tables whose rows point at a product through product_id and go with it. */
const PURGE_TABLES = [
  "stock_transfer_items",
  "stock_movements",
  "warehouse_stocks",
  "inventory_initial_balance_items",
  "purchase_requests",
  "consignment_inventory",
] as const;

async function deleteByProductId(
  admin: AdminClient,
  table: (typeof PURGE_TABLES)[number],
  productId: string
): Promise<DeleteProductServiceResult> {
  const { error } = await admin.from(table).delete().eq("product_id", productId);
  if (!error) return { success: true };

  const message = error.message ?? "";
  if (message.includes("does not exist") || message.includes("Could not find")) {
    return { success: true };
  }
  return { success: false, error: message };
}

/** Removes inventory links so products without sales/purchase lines can be deleted. */
export async function purgeProductDependencies(
  admin: AdminClient,
  productId: string,
  t: Translate = azT
): Promise<DeleteProductServiceResult> {
  const { count: componentBomCount, error: bomError } = await admin
    .from("product_bom")
    .select("id", { count: "exact", head: true })
    .eq("component_product_id", productId);

  if (bomError) return { success: false, error: bomError.message };
  if ((componentBomCount ?? 0) > 0) {
    return {
      success: false,
      error: t("products.deleteErrors.bomComponent"),
    };
  }

  const { count: materialCount, error: materialError } = await admin
    .from("production_materials")
    .select("id", { count: "exact", head: true })
    .eq("product_id", productId);

  if (materialError && !materialError.message.includes("does not exist")) {
    return { success: false, error: materialError.message };
  }
  if ((materialCount ?? 0) > 0) {
    return {
      success: false,
      error: t("products.deleteErrors.productionMaterial"),
    };
  }

  const { count: productionOrderCount, error: orderError } = await admin
    .from("production_orders")
    .select("id", { count: "exact", head: true })
    .eq("finished_product_id", productId);

  if (orderError && !orderError.message.includes("does not exist")) {
    return { success: false, error: orderError.message };
  }
  if ((productionOrderCount ?? 0) > 0) {
    return {
      success: false,
      error: t("products.deleteErrors.productionOrder"),
    };
  }

  // inventory_audit_items (dropped by 20260924140000_inventory_counts) and warehouse_slip_items
  // (never created) used to be listed too; their "does not exist" errors were ignored.
  for (const table of PURGE_TABLES) {
    const result = await deleteByProductId(admin, table, productId);
    if (!result.success) return result;
  }

  const { error: parentBomError } = await admin
    .from("product_bom")
    .delete()
    .eq("parent_product_id", productId);

  if (parentBomError && !parentBomError.message.includes("does not exist")) {
    return { success: false, error: parentBomError.message };
  }

  return { success: true };
}

export function friendlyProductDeleteError(raw: string, t: Translate = azT): string {
  if (raw.includes("stock_movements_product_id_fkey")) {
    return t("products.deleteErrors.stockMovements");
  }
  if (raw.includes("sale_items") || raw.includes("Satış sətri")) {
    return t("entityDelete.errors.productHasSales");
  }
  if (raw.includes("purchase_items") || raw.includes("Alış sətri")) {
    return t("entityDelete.errors.productHasPurchases");
  }
  if (raw.includes("stock_transfer_items")) {
    return t("products.deleteErrors.stockTransfer");
  }
  return raw;
}
