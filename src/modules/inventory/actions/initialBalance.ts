"use server";

import { serverT } from "@/i18n/server";
import { syncPolywoodProductStockFromPieces } from "@/lib/inventory/polywoodStock";
import { adjustProductStockAtWarehouse } from "@/lib/inventory/warehouseProductStock";
import { isFullSheetLength } from "@/lib/polywood/constants";
import { isMetricProduct, resolveStandardBarLengthM } from "@/lib/polywood/metricReceive";
import { recordStockMovement } from "@/lib/inventory/stockMovements";
import { lotFromRow, lotPayloadKeys } from "../lib/lotFields";
import {
  describeOpeningBalanceConflicts,
  isMissingConflictCheck,
  type OpeningBalanceConflict,
} from "../lib/openingBalanceConflicts";
import { generatePieceBarcode } from "@/lib/products/generateBarcode";
import type {
  SaveInitialBalanceInput,
  InitialBalanceDocument,
  InitialBalanceEntryType,
} from "../lib/initialBalanceTypes";
import { ActionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { describeKitNames } from "@/lib/products/kitStock";
import type { Product } from "@/types/database.types";

export type InitialBalanceActionResult<T = void> =
  | { success: true; data?: T }
  | { success: false; error: string };

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function toNumberArray(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0)
    .map((value) => Math.round(value * 1000) / 1000);
}

const DOC_NO_PREFIX: Record<InitialBalanceEntryType, string> = {
  opening_balance: "IQ",
  receipt: "DG",
};

const REFERENCE_TYPE: Record<InitialBalanceEntryType, string> = {
  opening_balance: "initial_balance",
  receipt: "stock_receipt",
};

async function nextDocNo(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  entryType: InitialBalanceEntryType
): Promise<string> {
  const prefix = DOC_NO_PREFIX[entryType];
  const { data, error } = await admin.rpc("next_initial_balance_doc_no", { p_prefix: prefix });
  if (!error && typeof data === "string" && data.trim()) return data;
  const year = new Date().getFullYear();
  return `${prefix}-${year}-${Math.floor(1000 + Math.random() * 9000)}`;
}

export async function peekInitialBalanceDocNoAction(
  entryType: InitialBalanceEntryType = "opening_balance"
): Promise<InitialBalanceActionResult<string>> {
  try {
    await requirePermissionAction("can_manage_products", { module: "inventory" });
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin.rpc("peek_next_initial_balance_doc_no", {
      p_prefix: DOC_NO_PREFIX[entryType],
    });
    if (error) return { success: false, error: error.message };
    return { success: true, data: (data as string) || "" };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function fetchInitialBalanceListAction(): Promise<
  InitialBalanceActionResult<InitialBalanceDocument[]>
> {
  try {
    await requirePermissionAction("can_manage_products", { module: "inventory" });
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin
      .from("inventory_initial_balances")
      .select("*")
      .order("doc_date", { ascending: false })
      .order("created_at", { ascending: false });

    if (error) return { success: false, error: error.message };
    return { success: true, data: (data as InitialBalanceDocument[]) || [] };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function fetchInitialBalanceByIdAction(
  id: string
): Promise<InitialBalanceActionResult<InitialBalanceDocument>> {
  try {
    await requirePermissionAction("can_manage_products", { module: "inventory" });
    const admin = await createSupabaseAdminClient();
    const { data: header, error: headerError } = await admin
      .from("inventory_initial_balances")
      .select("*")
      .eq("id", id)
      .maybeSingle();

    if (headerError) return { success: false, error: headerError.message };
    if (!header) return { success: false, error: "Document not found" };

    const { data: items, error: itemsError } = await admin
      .from("inventory_initial_balance_items")
      .select("*")
      .eq("document_id", id)
      .order("line_no", { ascending: true });

    if (itemsError) return { success: false, error: itemsError.message };

    const mappedItems =
      (items || []).map((row) => ({
        id: row.id as string,
        product_id: row.product_id as string,
        product_code: (row.product_code as string) || "",
        product_name: row.product_name as string,
        unit: (row.unit as string) || "Ədəd",
        quantity: Number(row.quantity) || 0,
        unit_cost: Number(row.unit_cost) || 0,
        line_total: Number(row.line_total) || 0,
        is_metric: Boolean(row.is_metric),
        metric_total_meters: Number(row.metric_total_meters) || 0,
        piece_lengths_input: toNumberArray(row.piece_lengths).join(", "),
        lot: lotFromRow(row as Record<string, unknown>),
      })) || [];

    return {
      success: true,
      data: { ...(header as InitialBalanceDocument), items: mappedItems },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

/**
 * KIT-2: a combined product (kit) has no stock of its own, so it gets no opening balance or receipt: its
 * components do. The refusal names the kits among the lines, or is null when there are none.
 */
async function kitLinesError(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  productIds: readonly (string | null | undefined)[]
): Promise<string | null> {
  const ids = [...new Set(productIds.filter((id): id is string => Boolean(id)))];
  if (!ids.length) return null;
  const { data, error } = await admin.from("products").select("name").in("id", ids).eq("is_composite", true);
  if (error) throw new Error(error.message);
  const names = ((data ?? []) as { name: string | null }[]).map((row) => String(row.name ?? ""));
  if (!names.length) return null;
  return (await serverT())("initialBalance.errors.kitLines", { items: describeKitNames(names) });
}

export async function saveInitialBalanceDraftAction(
  input: SaveInitialBalanceInput
): Promise<InitialBalanceActionResult<{ id: string; document_number: string }>> {
  try {
    const { user, profile } = await requirePermissionAction("can_manage_products", { module: "inventory" });
    const admin = await createSupabaseAdminClient();

    if (!input.items.length) {
      return { success: false, error: "At least one line item is required" };
    }
    if (!input.warehouse_id) {
      return { success: false, error: "Warehouse is required" };
    }
    const kitError = await kitLinesError(admin, input.items.map((item) => item.product_id));
    if (kitError) return { success: false, error: kitError };

    const totalAmount = roundMoney(
      input.items.reduce((sum, item) => sum + (Number(item.line_total) || 0), 0)
    );

    let documentId = input.id || null;
    let documentNumber = "";

    if (documentId) {
      const { data: existing, error: existingError } = await admin
        .from("inventory_initial_balances")
        .select("id, document_number, status")
        .eq("id", documentId)
        .maybeSingle();

      if (existingError) return { success: false, error: existingError.message };
      if (!existing) return { success: false, error: "Document not found" };
      if (existing.status !== "draft") {
        return { success: false, error: "Only draft documents can be edited" };
      }

      documentNumber = existing.document_number as string;
      const { error: updateError } = await admin
        .from("inventory_initial_balances")
        .update({
          doc_date: input.doc_date,
          warehouse_id: input.warehouse_id,
          warehouse_name: input.warehouse_name,
          entry_type: input.entry_type,
          notes: input.notes?.trim() || null,
          total_amount: totalAmount,
          updated_at: new Date().toISOString(),
        })
        .eq("id", documentId);

      if (updateError) return { success: false, error: updateError.message };
      await admin.from("inventory_initial_balance_items").delete().eq("document_id", documentId);
    } else {
      documentNumber = await nextDocNo(admin, input.entry_type);
      const { data: created, error: createError } = await admin
        .from("inventory_initial_balances")
        .insert([
          {
            document_number: documentNumber,
            doc_date: input.doc_date,
            warehouse_id: input.warehouse_id,
            warehouse_name: input.warehouse_name,
            entry_type: input.entry_type,
            notes: input.notes?.trim() || null,
            status: "draft",
            total_amount: totalAmount,
            created_by: user.id,
            created_by_name: profile?.full_name || user.email || null,
          },
        ])
        .select("id")
        .single();

      if (createError || !created) {
        return { success: false, error: createError?.message || "Failed to create document" };
      }
      documentId = created.id as string;
    }

    const rows = input.items.map((item, index) => ({
      document_id: documentId,
      line_no: index + 1,
      product_id: item.product_id,
      product_code: item.product_code || null,
      product_name: item.product_name,
      unit: item.unit || "Ədəd",
      quantity: item.is_metric ? item.metric_total_meters || 0 : item.quantity,
      unit_cost: item.unit_cost,
      line_total: item.line_total,
      is_metric: item.is_metric,
      metric_total_meters: item.is_metric ? item.metric_total_meters : null,
      piece_lengths: item.is_metric ? item.piece_lengths : null,
      // LOT-2: the line's lot fields (columns from 20261115110000); none when empty.
      ...lotPayloadKeys(item.lot),
    }));

    const { error: itemsError } = await admin.from("inventory_initial_balance_items").insert(rows);
    if (itemsError) return { success: false, error: itemsError.message };

    return { success: true, data: { id: documentId!, document_number: documentNumber } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

function calcWeightedBuyPrice(
  oldStock: number,
  oldBuy: number,
  addedQty: number,
  unitCost: number,
  newStock: number
): number {
  if (newStock <= 0) return unitCost;
  return roundMoney((oldStock * oldBuy + addedQty * unitCost) / newStock);
}

async function insertMetricPieces(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  productId: string,
  warehouseId: string,
  pieceLengths: number[],
  fullSheetLengthM: number,
  sourceDocumentId: string,
  lotDoc?: Record<string, string>,
  lotFields?: Record<string, string>
): Promise<number> {
  const now = new Date().toISOString();
  const rows = pieceLengths.map((length) => {
    const barcode = generatePieceBarcode();
    return {
      product_id: productId,
      warehouse_id: warehouseId,
      length_m: Math.round(length * 1000) / 1000,
      piece_type: isFullSheetLength(length, fullSheetLengthM) ? "full" : "cut",
      status: "available",
      notes: null,
      sale_item_id: null,
      source_document_id: sourceDocumentId,
      barcode,
      qr_code: barcode,
      updated_at: now,
    };
  });

  if (rows.length === 0) return 0;
  // LOT-2: the pieces on the line's lot (lot_insert_inbound_pieces); before the migration as before.
  if (lotDoc) {
    const { error: lotError } = await lotRpc(admin, "lot_insert_inbound_pieces", { p_doc: lotDoc, p_fields: lotFields ?? {}, p_rows: rows });
    if (!lotError) return pieceLengths.reduce((sum, length) => sum + length, 0);
    if (!isMissingFunction(lotError)) throw new Error(lotError.message);
  }
  const { error } = await admin.from("polywood_pieces").insert(rows);
  if (error) throw new Error(error.message);
  return pieceLengths.reduce((sum, length) => sum + length, 0);
}

type LotRpcError = { code?: string; message: string } | null;

/** An RPC that may not exist yet (the lot migrations run after this code is deployed). */
function lotRpc(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  fn: string,
  args: Record<string, unknown>
): PromiseLike<{ error: LotRpcError }> {
  const rpc = admin.rpc as unknown as (name: string, params: Record<string, unknown>) => PromiseLike<{ error: LotRpcError }>;
  return rpc.call(admin, fn, args);
}

function isMissingFunction(error: LotRpcError): boolean {
  return Boolean(error && (error.code === "PGRST202" || /could not find the function/i.test(error.message || "")));
}

/** LOT-2: a stock increase on the line's lot in one transaction; before the migration as before. */
async function adjustStockOnLot(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  lotDoc: Record<string, string>,
  lotFields: Record<string, string>,
  productId: string,
  warehouseId: string,
  qty: number
): Promise<void> {
  const { error } = await lotRpc(admin, "lot_post_inbound_line", {
    p_doc: lotDoc,
    p_product: productId,
    p_warehouse: warehouseId,
    p_qty: qty,
    p_fields: lotFields,
  });
  if (!error) return;
  if (!isMissingFunction(error)) throw new Error(error.message);
  await adjustProductStockAtWarehouse(admin, productId, warehouseId, qty);
}

export async function postInitialBalanceDocumentAction(
  documentId: string
): Promise<InitialBalanceActionResult<{ document_number: string }>> {
  try {
    const { user } = await requirePermissionAction("can_manage_products", { module: "inventory" });
    const admin = await createSupabaseAdminClient();

    const { data: header, error: headerError } = await admin
      .from("inventory_initial_balances")
      .select("*")
      .eq("id", documentId)
      .maybeSingle();

    if (headerError) return { success: false, error: headerError.message };
    if (!header) return { success: false, error: "Document not found" };
    if (header.status === "posted") {
      return { success: false, error: "Document is already posted" };
    }
    if (header.status !== "draft") {
      return { success: false, error: "Only draft documents can be posted" };
    }

    const { data: items, error: itemsError } = await admin
      .from("inventory_initial_balance_items")
      .select("*")
      .eq("document_id", documentId)
      .order("line_no", { ascending: true });

    if (itemsError) return { success: false, error: itemsError.message };
    if (!items?.length) return { success: false, error: "Document has no line items" };
    // KIT-2: before any stock moves. A kit line used to add no stock but still wrote a movement and a FIFO layer
    // for the kit; the database now refuses it in the middle of posting, after the earlier lines.
    const kitPostError = await kitLinesError(admin, items.map((item) => item.product_id as string | null));
    if (kitPostError) return { success: false, error: kitPostError };

    // The journal entry (written after posting) is dated doc_date; refuse up front
    // when that period is closed, before any stock is touched.
    const docDate = String(header.doc_date || "").slice(0, 10);
    if (docDate) {
      const { data: period } = await admin
        .from("accounting_periods")
        .select("status")
        .eq("period_year", Number(docDate.slice(0, 4)))
        .eq("period_month", Number(docDate.slice(5, 7)))
        .maybeSingle();
      if (period?.status === "closed") {
        return { success: false, error: (await serverT())("initialBalance.errors.periodClosed", { period: docDate.slice(0, 7) }) };
      }
    }

    const warehouseId = header.warehouse_id as string;
    const entryType = (header.entry_type as InitialBalanceEntryType) || "opening_balance";

    // KIT-1: an opening balance on top of stock already in the warehouse would add to it; refuse before
    // any stock moves. Until the migration is applied the check does not exist and posting goes on as before.
    if (entryType === "opening_balance") {
      const { data: conflicts, error: conflictError } = await admin.rpc("inventory_initial_balance_conflicts", {
        p_document_id: documentId,
      });
      if (conflictError && !isMissingConflictCheck(conflictError)) {
        return { success: false, error: conflictError.message };
      }
      if (conflicts?.length) {
        return {
          success: false,
          error: (await serverT())("initialBalance.errors.stockExists", {
            items: describeOpeningBalanceConflicts(conflicts as OpeningBalanceConflict[]),
          }),
        };
      }
    }
    const referenceType = REFERENCE_TYPE[entryType];
    // LOT-2: the lot context of this document's lines.
    const lotDoc: Record<string, string> = {
      doc_type: "inventory_initial_balance",
      doc_id: documentId,
      doc_no: String((header as Record<string, unknown>).document_number ?? ""),
      origin_type: entryType === "receipt" ? "manual" : "opening",
    };

    for (const item of items) {
      const productId = item.product_id as string;
      const unitCost = Number(item.unit_cost) || 0;
      const isMetric = Boolean(item.is_metric);
      const pieceLengths = toNumberArray(item.piece_lengths);

      const { data: productRow } = await admin
        .from("products")
        .select("*")
        .eq("id", productId)
        .maybeSingle();

      const product = productRow as Product | null;
      if (!product) {
        return { success: false, error: `Product missing for line ${item.line_no}` };
      }

      const { data: stockBefore } = await admin
        .from("products")
        .select("stock, buy_price")
        .eq("id", productId)
        .maybeSingle();
      const oldStock = Number(stockBefore?.stock) || 0;
      const oldBuy = Number(stockBefore?.buy_price) || 0;

      if (isMetric || isMetricProduct(product)) {
        if (pieceLengths.length === 0) {
          return {
            success: false,
            error: `${item.product_name}: piece breakdown is required for metric products`,
          };
        }
        const barLengthM = resolveStandardBarLengthM(product);
        const addedQty = await insertMetricPieces(
          admin,
          productId,
          warehouseId,
          pieceLengths,
          barLengthM,
          documentId,
          { ...lotDoc, doc_line_id: String((item as Record<string, unknown>).id ?? "") },
          lotPayloadKeys(lotFromRow(item as Record<string, unknown>))
        );
        const newStock = await syncPolywoodProductStockFromPieces(admin, productId, warehouseId);
        const newBuy = calcWeightedBuyPrice(oldStock, oldBuy, addedQty, unitCost, newStock);

        await admin
          .from("products")
          .update({ stock: newStock, buy_price: newBuy })
          .eq("id", productId);

        // This warehouse's row holds its own pieces, not the product total.
        const { data: warehousePieces } = await admin
          .from("polywood_pieces")
          .select("length_m")
          .eq("product_id", productId)
          .eq("warehouse_id", warehouseId)
          .eq("status", "available");
        const warehouseLengths = (warehousePieces || []).map((piece) => Number(piece.length_m) || 0);
        const warehouseMetres = Math.round(warehouseLengths.reduce((sum, len) => sum + len, 0) * 1000) / 1000;

        await admin.from("warehouse_stocks").upsert(
          {
            product_id: productId,
            warehouse_id: warehouseId,
            current_stock: warehouseMetres,
            piece_lengths: warehouseLengths.sort((x, y) => y - x),
            updated_at: new Date().toISOString(),
          },
          { onConflict: "product_id,warehouse_id" }
        );

        await recordStockMovement(admin, {
          productId,
          warehouseId,
          movementType: "in",
          quantity: addedQty,
          unit: "Metr",
          referenceType,
          referenceId: documentId,
          sourceLineId: item.id as string,
          description: `${header.document_number}`,
          createdBy: user.id,
        });

        const { error: batchError } = await admin.rpc("create_inventory_batch", {
          p_product_id: productId,
          p_document_id: documentId,
          p_document_type: referenceType,
          p_unit_cost: unitCost,
          p_quantity: addedQty,
        });
        // The FIFO batch is what the journal entry is valued from; never skip it silently.
        if (batchError) {
          return { success: false, error: (await serverT())("initialBalance.errors.fifoBatch", { product: item.product_name, message: batchError.message }) };
        }
      } else {
        const qty = Number(item.quantity) || 0;
        if (qty <= 0) {
          return { success: false, error: `${item.product_name}: quantity must be greater than zero` };
        }

        const newStock = oldStock + qty;
        const newBuy = calcWeightedBuyPrice(oldStock, oldBuy, qty, unitCost, newStock);

        // The warehouse row and the product total move together; the row used to get the total.
        // LOT-2: on the line's lot in the same transaction (lot_post_inbound_line), else as before.
        await adjustStockOnLot(
          admin,
          { ...lotDoc, doc_line_id: String((item as Record<string, unknown>).id ?? "") },
          lotPayloadKeys(lotFromRow(item as Record<string, unknown>)),
          productId,
          warehouseId,
          qty
        );
        await admin.from("products").update({ buy_price: newBuy }).eq("id", productId);

        await recordStockMovement(admin, {
          productId,
          warehouseId,
          movementType: "in",
          quantity: qty,
          unit: (item.unit as string) || "Ədəd",
          referenceType,
          referenceId: documentId,
          sourceLineId: item.id as string,
          description: `${header.document_number}`,
          createdBy: user.id,
        });

        const { error: batchError } = await admin.rpc("create_inventory_batch", {
          p_product_id: productId,
          p_document_id: documentId,
          p_document_type: referenceType,
          p_unit_cost: unitCost,
          p_quantity: qty,
        });
        // The FIFO batch is what the journal entry is valued from; never skip it silently.
        if (batchError) {
          return { success: false, error: (await serverT())("initialBalance.errors.fifoBatch", { product: item.product_name, message: batchError.message }) };
        }
      }
    }

    const { error: postError } = await admin
      .from("inventory_initial_balances")
      .update({
        status: "posted",
        posted_at: new Date().toISOString(),
        posted_by: user.id,
        updated_at: new Date().toISOString(),
      })
      .eq("id", documentId);

    if (postError) return { success: false, error: postError.message };

    // Dr 1300 / Cr 3900 (opening) or 2150 (receipt), valued from the FIFO batches.
    // Written after the status change so a failure can never leave a draft whose
    // stock was already raised (re-posting it would double the stock); the RPC
    // is idempotent and can be re-run for this document.
    const { error: journalError } = await admin.rpc("post_initial_balance_journal", {
      p_document_id: documentId,
    });
    if (journalError) {
      return {
        success: false,
        error: (await serverT())("initialBalance.errors.journalFailed", { doc: header.document_number, message: mapRpcError(journalError.message, await serverT()) }),
      };
    }

    return {
      success: true,
      data: { document_number: header.document_number as string },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function cancelInitialBalanceDocumentAction(
  documentId: string
): Promise<InitialBalanceActionResult> {
  try {
    await requirePermissionAction("can_manage_products", { module: "inventory" });
    const admin = await createSupabaseAdminClient();
    const { data: header } = await admin
      .from("inventory_initial_balances")
      .select("status")
      .eq("id", documentId)
      .maybeSingle();

    if (!header) return { success: false, error: "Document not found" };
    if (header.status === "posted") {
      return { success: false, error: "Posted documents cannot be cancelled from the UI yet" };
    }

    const { error } = await admin
      .from("inventory_initial_balances")
      .update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", documentId);

    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

/**
 * Deletes a draft. Drafts never touched stock or the ledger, so removal is
 * safe; posted documents must be unposted first.
 */
export async function deleteInitialBalanceDraftAction(
  documentId: string
): Promise<InitialBalanceActionResult> {
  try {
    await requirePermissionAction("can_manage_products", { module: "inventory" });
    const admin = await createSupabaseAdminClient();
    const { data: header, error: headerError } = await admin
      .from("inventory_initial_balances")
      .select("status")
      .eq("id", documentId)
      .maybeSingle();

    if (headerError) return { success: false, error: headerError.message };
    if (!header) return { success: false, error: "Document not found" };
    if (header.status !== "draft") {
      return { success: false, error: "Only draft documents can be deleted" };
    }

    const { error } = await admin
      .from("inventory_initial_balances")
      .delete()
      .eq("id", documentId)
      .eq("status", "draft");

    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

/**
 * Returns a posted document to draft. The `unpost_inventory_initial_balance`
 * RPC reverses stock, FIFO batches, polywood pieces and any journal entries
 * atomically, and refuses when stock from the document was already consumed.
 */
export async function unpostInitialBalanceDocumentAction(
  documentId: string,
  reason?: string
): Promise<InitialBalanceActionResult<{ document_number: string }>> {
  try {
    const { user } = await requirePermissionAction("can_unpost_inventory", { module: "inventory" });
    if (!documentId) return { success: false, error: "Document ID is required" };

    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin.rpc("unpost_inventory_initial_balance", {
      p_document_id: documentId,
      p_reason: reason?.trim() || undefined,
      p_actor: user.id,
    });

    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    const result = (data || {}) as { document_number?: string };
    return { success: true, data: { document_number: result.document_number || "" } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}
