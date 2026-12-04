"use server";
import { serverT } from "@/i18n/server";

import { ActionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import { resolveEffectiveAccess } from "@/lib/auth/permissionMatrix";
import { isStockTransfersV2Enabled, warehousesInScope } from "@/lib/features/stockTransfersV2";
import { fetchProfileDisplayNames, type ProfileNamesClient } from "@/lib/profiles/displayNames";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabaseServer";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * STK-1: the stock transfer list, one document and Cancel (STOCK_TRANSFERS_V2). Reads run with the user's
 * session (row-level security: can_view_products); Cancel needs can_manage_warehouses and both warehouses in
 * the user's scope, then cancel_stock_transfer (20261201110000_stock_transfers_atomic.sql) moves everything
 * back in one transaction.
 */

export type StockTransferDocResult<T> = { success: true; data: T } | { success: false; error: string };

export interface StockTransferListRow {
  id: string;
  referenceNumber: string;
  transferDate: string;
  fromWarehouseId: string;
  fromWarehouseName: string;
  toWarehouseId: string;
  toWarehouseName: string;
  lineCount: number;
  totalQuantity: number;
  status: "pending" | "completed" | "cancelled";
  notes: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  /** Product codes and names of the lines, for the search box. */
  productText: string;
}

export interface StockTransferDocLine {
  id: string;
  lineNo: number | null;
  productId: string;
  productCode: string;
  productName: string;
  unit: string;
  quantity: number;
  offcutLength: number | null;
}

export interface StockTransferDocMovement {
  id: string;
  warehouseName: string;
  productName: string;
  direction: "in" | "out";
  quantity: number;
  referenceType: string;
  createdAt: string;
}

export interface StockTransferDoc {
  transfer: StockTransferListRow & { cancelledAt: string | null; cancelledByName: string | null; cancelReason: string | null };
  lines: StockTransferDocLine[];
  movements: StockTransferDocMovement[];
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function nameOf(rel: unknown): string {
  if (Array.isArray(rel)) return nameOf(rel[0]);
  return rel && typeof rel === "object" && typeof (rel as { name?: unknown }).name === "string" ? (rel as { name: string }).name : "—";
}

function statusOf(v: unknown): StockTransferListRow["status"] {
  return v === "cancelled" ? "cancelled" : v === "pending" ? "pending" : "completed";
}

async function guard(permission: "can_view_products" | "can_manage_warehouses") {
  if (!isStockTransfersV2Enabled()) throw new ActionAuthError("stockTransfers.errors.disabled");
  return requirePermissionAction(permission, { module: "inventory" });
}

function fail(err: unknown, fallback: string): { success: false; error: string } {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  return { success: false, error: err instanceof Error ? mapRpcError(err.message) : fallback };
}

const HEADER =
  "id, reference_number, transfer_date, from_warehouse_id, to_warehouse_id, status, notes, created_by, created_at, cancelled_at, cancelled_by, cancel_reason, from:warehouses!stock_transfers_from_warehouse_id_fkey(name), to:warehouses!stock_transfers_to_warehouse_id_fkey(name), stock_transfer_items(quantity, product_code, product_name)";

async function names(ids: Array<unknown>): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((v): v is string => typeof v === "string"))];
  if (list.length === 0) return new Map();
  return fetchProfileDisplayNames((await createSupabaseAdminClient()) as unknown as ProfileNamesClient, list);
}

function rowFrom(r: Record<string, unknown>, who: Map<string, string>): StockTransferListRow {
  const items = Array.isArray(r.stock_transfer_items) ? (r.stock_transfer_items as Record<string, unknown>[]) : [];
  const createdBy = typeof r.created_by === "string" ? r.created_by : null;
  return {
    id: String(r.id),
    referenceNumber: String(r.reference_number ?? ""),
    transferDate: String(r.transfer_date ?? ""),
    fromWarehouseId: String(r.from_warehouse_id ?? ""),
    fromWarehouseName: nameOf(r.from),
    toWarehouseId: String(r.to_warehouse_id ?? ""),
    toWarehouseName: nameOf(r.to),
    lineCount: items.length,
    totalQuantity: Math.round(items.reduce((s, i) => s + num(i.quantity), 0) * 1000) / 1000,
    status: statusOf(r.status),
    notes: typeof r.notes === "string" ? r.notes : null,
    createdBy,
    createdByName: createdBy ? (who.get(createdBy.toLowerCase()) ?? null) : null,
    createdAt: String(r.created_at ?? ""),
    productText: items.map((i) => `${i.product_code ?? ""} ${i.product_name ?? ""}`).join(" "),
  };
}

export async function fetchStockTransfersAction(): Promise<StockTransferDocResult<StockTransferListRow[]>> {
  try {
    await guard("can_view_products");
    const client = (await createSupabaseServerClient()) as unknown as SupabaseClient;
    const { data, error } = await client.from("stock_transfers").select(HEADER).order("transfer_date", { ascending: false }).order("created_at", { ascending: false }).limit(2000);
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    const who = await names(rows.map((r) => r.created_by));
    return { success: true, data: rows.map((r) => rowFrom(r, who)) };
  } catch (err) {
    return fail(err, "stockTransfers.errors.loadFailed");
  }
}

export async function fetchStockTransferAction(id: string): Promise<StockTransferDocResult<StockTransferDoc>> {
  try {
    await guard("can_view_products");
    if (!isValidUuid(id)) return { success: false, error: "stockTransfers.errors.notFound" };
    const client = (await createSupabaseServerClient()) as unknown as SupabaseClient;
    const { data, error } = await client.from("stock_transfers").select(HEADER).eq("id", id).maybeSingle();
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    if (!data) return { success: false, error: "stockTransfers.errors.notFound" };
    const raw = data as unknown as Record<string, unknown>;
    const who = await names([raw.created_by, raw.cancelled_by]);
    const base = rowFrom(raw, who);
    const cancelledBy = typeof raw.cancelled_by === "string" ? raw.cancelled_by : null;

    const linesRes = await client
      .from("stock_transfer_items")
      .select("id, line_no, product_id, product_code, product_name, unit, quantity, offcut_id, polywood_pieces!offcut_id(length_m)")
      .eq("transfer_id", id)
      .order("line_no", { ascending: true });
    const lines: StockTransferDocLine[] = ((linesRes.data ?? []) as unknown as Record<string, unknown>[]).map((r) => {
      const piece = (Array.isArray(r.polywood_pieces) ? r.polywood_pieces[0] : r.polywood_pieces) as { length_m?: unknown } | null;
      return {
        id: String(r.id),
        lineNo: typeof r.line_no === "number" ? r.line_no : null,
        productId: String(r.product_id ?? ""),
        productCode: String(r.product_code ?? ""),
        productName: String(r.product_name ?? ""),
        unit: String(r.unit ?? ""),
        quantity: num(r.quantity),
        offcutLength: piece && piece.length_m != null ? num(piece.length_m) : null,
      };
    });

    const movRes = await client
      .from("stock_movements")
      .select("id, movement_type, quantity, reference_type, created_at, warehouses!warehouse_id(name), products!product_id(name)")
      .eq("reference_id", id)
      .in("reference_type", ["TRANSFER_OUT", "TRANSFER_IN", "TRANSFER_CANCEL_OUT", "TRANSFER_CANCEL_IN"])
      .order("created_at", { ascending: true });
    const movements: StockTransferDocMovement[] = ((movRes.data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      warehouseName: nameOf(r.warehouses),
      productName: nameOf(r.products),
      direction: r.movement_type === "in" ? "in" : "out",
      quantity: num(r.quantity),
      referenceType: String(r.reference_type ?? ""),
      createdAt: String(r.created_at ?? ""),
    }));

    return {
      success: true,
      data: {
        transfer: {
          ...base,
          cancelledAt: typeof raw.cancelled_at === "string" ? raw.cancelled_at : null,
          cancelledByName: cancelledBy ? (who.get(cancelledBy.toLowerCase()) ?? null) : null,
          cancelReason: typeof raw.cancel_reason === "string" ? raw.cancel_reason : null,
        },
        lines,
        movements,
      },
    };
  } catch (err) {
    return fail(err, "stockTransfers.errors.loadFailed");
  }
}

export async function cancelStockTransferAction(id: string, reason: string): Promise<StockTransferDocResult<true>> {
  try {
    const ctx = await guard("can_manage_warehouses");
    if (!isValidUuid(id)) return { success: false, error: "stockTransfers.errors.notFound" };
    const why = clampString(reason ?? "", 500);
    if (why.length < 3) return { success: false, error: "stockTransfers.errors.reasonRequired" };
    const client = (await createSupabaseServerClient()) as unknown as SupabaseClient;
    const { data: head } = await client.from("stock_transfers").select("from_warehouse_id, to_warehouse_id").eq("id", id).maybeSingle();
    if (!head) return { success: false, error: "stockTransfers.errors.notFound" };
    const access = resolveEffectiveAccess(ctx.profile);
    if (!warehousesInScope({ isAdmin: access.isAdmin, allowed: access.scopes.allowed_warehouses, from: String(head.from_warehouse_id), to: String(head.to_warehouse_id) })) {
      return { success: false, error: "stockTransfers.errors.scope" };
    }
    // The function is server-only (service role); the permission and scope were checked above.
    const admin = await createSupabaseAdminClient();
    const { error } = await (admin as unknown as { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }> }).rpc(
      "cancel_stock_transfer",
      { p_transfer_id: id, p_reason: why, p_user: ctx.user?.id ?? null },
    );
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    return { success: true, data: true };
  } catch (err) {
    return fail(err, "stockTransfers.errors.failed");
  }
}
