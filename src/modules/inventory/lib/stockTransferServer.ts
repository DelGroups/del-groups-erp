/** Writes a stock transfer (server only: the inventory transfers API route). */
import { recordStockMovement } from "@/lib/inventory/stockMovements";
import { adjustProductStockAtWarehouse } from "@/lib/inventory/warehouseProductStock";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { generateStockTransferDocumentNumber } from "@/types/database.types";
import { getMessages } from "@/i18n/messages";
import { translate } from "@/i18n/translate";
import type { Locale } from "@/i18n/types";
import {
  STOCK_TRANSFER_IN_REF,
  STOCK_TRANSFER_OUT_REF,
  type SubmitStockTransferPayload,
  type SubmitStockTransferResult,
} from "./stockTransfer";
import { isMissingRpc, transferIdFromRpc, transferNumberFromRpc, transferRpcPayload } from "./stockTransferRpc";

type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }> };

/**
 * Writes a transfer. `atomic` (LOT_TRACKING on): post_stock_transfer does it in one transaction
 * with the chosen lots; before that SQL runs, or with `atomic` off, the old path below.
 * `locale` is the request user's language for the error texts (Azerbaijani when not given; I18N-2).
 */
export async function submitStockTransfer(
  payload: SubmitStockTransferPayload,
  options: { atomic?: boolean; databaseNumber?: boolean; locale?: Locale } = {}
): Promise<SubmitStockTransferResult> {
  const messages = getMessages(options.locale ?? "az");
  const t = (key: string, params?: Record<string, string | number>) => translate(messages, key, params);
  if (!payload.from_warehouse_id || !payload.to_warehouse_id) {
    return { success: false, error: t("stockTransfer.selectWarehouses") };
  }
  if (payload.from_warehouse_id === payload.to_warehouse_id) {
    return { success: false, error: t("stockTransfer.sameWarehouseError") };
  }

  const lines = payload.items.filter((row) => row.product_id && row.quantity > 0);
  if (lines.length === 0) {
    return { success: false, error: t("consignments.linesRequired") };
  }

  for (const line of lines) {
    if (line.quantity > line.available_stock) {
      return {
        success: false,
        error: t("stockTransfer.serverErrors.overStock", { name: line.product_name }),
      };
    }
  }

  const admin = await createSupabaseAdminClient();
  const referenceNumber = payload.reference_number?.trim() || generateStockTransferDocumentNumber();

  if (options.atomic) {
    const rpc = admin as unknown as RpcClient;
    // STK-1: the database numbers the document from its sequence and keeps the idempotency key.
    const ref = options.databaseNumber ? null : referenceNumber;
    const { data, error } = await rpc.rpc("post_stock_transfer", { p_payload: transferRpcPayload(payload, lines, ref, payload.idempotency_key ?? null) });
    if (!error) {
      const id = transferIdFromRpc(data);
      if (!id) return { success: false, error: t("stockTransfer.serverErrors.notCreated") };
      return { success: true, transferId: id, print: await transferPrint(admin, payload, lines, transferNumberFromRpc(data) ?? referenceNumber) };
    }
    if (!isMissingRpc(error)) return { success: false, error: error.message };
  }

  const { data: header, error: headerError } = await admin
    .from("stock_transfers")
    .insert([
      {
        reference_number: referenceNumber,
        from_warehouse_id: payload.from_warehouse_id,
        to_warehouse_id: payload.to_warehouse_id,
        transfer_date: payload.transfer_date,
        status: "completed",
        notes: payload.notes?.trim() || null,
        created_by: payload.created_by ?? null,
      },
    ])
    .select("id")
    .single();

  if (headerError || !header?.id) {
    return { success: false, error: headerError?.message || t("stockTransfer.serverErrors.notCreated") };
  }

  const transferId = header.id as string;

  try {
    for (const line of lines) {
      const { error: itemError } = await admin.from("stock_transfer_items").insert([
        {
          transfer_id: transferId,
          product_id: line.product_id,
          offcut_id: line.offcut_id || null,
          quantity: line.quantity,
          product_code: line.product_code,
          product_name: line.product_name,
          unit: line.unit,
          barcode: line.barcode || null,
        },
      ]);
      if (itemError) throw new Error(itemError.message);

      if (line.offcut_id) {
        const { error: pieceError } = await admin
          .from("polywood_pieces")
          .update({ warehouse_id: payload.to_warehouse_id })
          .eq("id", line.offcut_id);
        if (pieceError) throw new Error(pieceError.message);
      } else {
        await adjustProductStockAtWarehouse(
          admin,
          line.product_id,
          payload.from_warehouse_id,
          -line.quantity
        );
        await adjustProductStockAtWarehouse(
          admin,
          line.product_id,
          payload.to_warehouse_id,
          line.quantity
        );
      }

      const { data: productRow } = await admin
        .from("products")
        .select("unit")
        .eq("id", line.product_id)
        .maybeSingle();

      await recordStockMovement(admin, {
        productId: line.product_id,
        warehouseId: payload.from_warehouse_id,
        movementType: "out",
        quantity: line.quantity,
        unit: productRow?.unit || line.unit,
        referenceType: STOCK_TRANSFER_OUT_REF,
        referenceId: transferId,
        description: `Anbarlar arası transfer — ${referenceNumber}`,
        createdBy: payload.created_by ?? null,
      });

      await recordStockMovement(admin, {
        productId: line.product_id,
        warehouseId: payload.to_warehouse_id,
        movementType: "in",
        quantity: line.quantity,
        unit: productRow?.unit || line.unit,
        referenceType: STOCK_TRANSFER_IN_REF,
        referenceId: transferId,
        description: `Anbarlar arası transfer — ${referenceNumber}`,
        createdBy: payload.created_by ?? null,
      });
    }
  } catch (error) {
    await admin.from("stock_transfers").delete().eq("id", transferId);
    return {
      success: false,
      error: error instanceof Error ? error.message : t("stockTransfer.serverErrors.notCompleted"),
    };
  }

  return { success: true, transferId, print: await transferPrint(admin, payload, lines, referenceNumber) };
}

async function transferPrint(
  admin: Awaited<ReturnType<typeof createSupabaseAdminClient>>,
  payload: SubmitStockTransferPayload,
  lines: SubmitStockTransferPayload["items"],
  referenceNumber: string
): Promise<SubmitStockTransferResult["print"]> {
  const [{ data: fromWh }, { data: toWh }] = await Promise.all([
    admin.from("warehouses").select("name").eq("id", payload.from_warehouse_id).maybeSingle(),
    admin.from("warehouses").select("name").eq("id", payload.to_warehouse_id).maybeSingle(),
  ]);

  return {
    reference_number: referenceNumber,
    transfer_date: payload.transfer_date,
    from_warehouse_name: fromWh?.name || "—",
    to_warehouse_name: toWh?.name || "—",
    notes: payload.notes,
    items: lines.map((line) => ({
      product_code: line.product_code,
      product_name: line.product_name,
      barcode: line.barcode,
      unit: line.unit,
      quantity: line.quantity,
    })),
  };
}
