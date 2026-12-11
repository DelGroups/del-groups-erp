"use server";

import { serverT } from "@/i18n/server";
import { ActionAuthError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { KIT_UNIT, cleanKitComponents, kitCode, kitSignature, kitSum, type KitComponent, type PendingKit } from "@/lib/sales/saleKits";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import type { Product } from "@/types/database.types";

/** KIT-UI: kits built on the sales invoice (the "Build a kit" panel). */

type Admin = Awaited<ReturnType<typeof createSupabaseAdminClient>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function failed(err: unknown): Promise<{ success: false; error: string }> {
  if (!(err instanceof ActionAuthError)) console.error("[saleKits]", err);
  return { success: false, error: err instanceof Error ? err.message : (await serverT())("products.bomErrors.kitNotCreated") };
}

/** The kit that already has exactly these components in these quantities, or null. */
export async function findSameKitAction(
  components: KitComponent[]
): Promise<{ success: true; kit: Product | null } | { success: false; error: string }> {
  try {
    await requirePermissionAction("can_create_invoice");
    const wanted = cleanKitComponents(components).filter((c) => UUID.test(c.productId));
    if (wanted.length === 0) return { success: true, kit: null };
    const admin = await createSupabaseAdminClient();
    const candidates = await admin.from("product_bom").select("parent_product_id").eq("component_product_id", wanted[0].productId);
    if (candidates.error) throw new Error(candidates.error.message);
    const parents = [...new Set((candidates.data ?? []).map((row) => row.parent_product_id))];
    if (parents.length === 0) return { success: true, kit: null };
    const bom = await admin.from("product_bom").select("parent_product_id, component_product_id, quantity").in("parent_product_id", parents);
    if (bom.error) throw new Error(bom.error.message);
    const signature = kitSignature(wanted);
    const same = parents.filter(
      (id) =>
        kitSignature(
          (bom.data ?? []).filter((row) => row.parent_product_id === id).map((row) => ({ productId: row.component_product_id, quantity: Number(row.quantity) }))
        ) === signature
    );
    if (same.length === 0) return { success: true, kit: null };
    const product = await admin.from("products").select("*").in("id", same).eq("is_composite", true).order("created_at", { ascending: true }).limit(1).maybeSingle();
    if (product.error) throw new Error(product.error.message);
    return { success: true, kit: (product.data as unknown as Product | null) ?? null };
  } catch (err) {
    return failed(err);
  }
}

async function createKit(admin: Admin, kit: PendingKit): Promise<Product> {
  const t = await serverT();
  const components = cleanKitComponents(kit.components);
  const name = kit.name.trim();
  const sellPrice = Number(kit.sellPrice);
  if (!UUID.test(kit.id) || !name || components.length === 0 || !(sellPrice >= 0)) throw new Error(t("products.bomErrors.kitNotCreated"));

  // Saved by an earlier try: the same product.
  const existing = await admin.from("products").select("*").eq("id", kit.id).maybeSingle();
  if (existing.data) return existing.data as unknown as Product;

  const rows = await admin.from("products").select("*").in("id", components.map((c) => c.productId));
  if (rows.error) throw new Error(rows.error.message);
  const byId = new Map((rows.data ?? []).map((row) => [row.id, row]));
  if (components.some((c) => !byId.has(c.productId) || byId.get(c.productId)?.is_composite)) throw new Error(t("products.bomErrors.componentsNotFound"));

  const first = byId.get(components[0].productId)!;
  const baseCode = kitCode(components.map((c) => ({ code: String(byId.get(c.productId)?.code ?? ""), quantity: c.quantity })));
  const codes = [...(baseCode ? [baseCode, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${baseCode}-${n}`)] : []), `KIT-${kit.id.slice(0, 8).toUpperCase()}`];
  for (const code of codes) {
    const { data, error } = await admin
      .from("products")
      .insert({
        id: kit.id,
        code,
        name,
        category: first.category || "Ümumi",
        subcategory: first.subcategory,
        category_id: first.category_id,
        unit: KIT_UNIT,
        buy_price: kitSum(components, (id) => Number(byId.get(id)?.buy_price)),
        sell_price: Math.round(sellPrice * 100) / 100,
        stock: 0,
        min_stock: 0,
        is_composite: true,
        is_service: false,
      })
      .select("*")
      .single();
    // The code is taken: the next one.
    if (error?.code === "23505") continue;
    if (error || !data) throw new Error(error?.message || t("products.bomErrors.kitNotCreated"));
    const bom = await admin
      .from("product_bom")
      .insert(components.map((c) => ({ parent_product_id: kit.id, component_product_id: c.productId, quantity: c.quantity })));
    if (bom.error) {
      await admin.from("products").delete().eq("id", kit.id);
      throw new Error(bom.error.message);
    }
    return data as unknown as Product;
  }
  throw new Error(t("products.bomErrors.kitNotCreated"));
}

async function discard(admin: Admin, ids: readonly string[]): Promise<string[]> {
  const removed: string[] = [];
  for (const id of ids.filter((value) => UUID.test(value))) {
    const used = await admin.from("sale_items").select("id").eq("product_id", id).limit(1);
    if (used.error || (used.data ?? []).length > 0) continue;
    // Only a kit made a moment ago (by this save).
    const since = new Date(Date.now() - 10 * 60_000).toISOString();
    const { data } = await admin.from("products").delete().eq("id", id).eq("is_composite", true).gte("created_at", since).select("id");
    if (data?.length) removed.push(id);
  }
  return removed;
}

/** Makes the products of an invoice's new kits, right before the invoice is saved. All or none. */
export async function createSaleKitsAction(
  kits: PendingKit[]
): Promise<{ success: true; products: Product[]; created: string[] } | { success: false; error: string }> {
  try {
    await requirePermissionAction("can_manage_products");
    const admin = await createSupabaseAdminClient();
    const known = await admin.from("products").select("id").in("id", kits.map((kit) => kit.id).filter((id) => UUID.test(id)));
    const before = new Set((known.data ?? []).map((row) => row.id));
    const products: Product[] = [];
    const created: string[] = [];
    try {
      for (const kit of kits) {
        products.push(await createKit(admin, kit));
        if (!before.has(kit.id)) created.push(kit.id);
      }
    } catch (err) {
      await discard(admin, created);
      throw err;
    }
    return { success: true, products, created };
  } catch (err) {
    return failed(err);
  }
}

/** The invoice was not saved: takes back the kits just made for it (one that a saved draft uses stays). */
export async function discardSaleKitsAction(ids: string[]): Promise<{ success: true; removed: string[] } | { success: false; error: string }> {
  try {
    await requirePermissionAction("can_manage_products");
    return { success: true, removed: await discard(await createSupabaseAdminClient(), ids) };
  } catch (err) {
    return failed(err);
  }
}
