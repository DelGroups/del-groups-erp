import {
  normalizeSaleItemProductId,
  resolveSaleItemProductId,
  validateSaleItemsHaveProductIds,
} from "@/lib/sales/saleItemProductId";
import { validateCashPaymentsRequireAccount } from "@/lib/finance/accountLedger";
import { saleInvoiceIdempotencyKey } from "@/lib/finance/erpEvents";
import {
  documentExpensesToRpcPayload,
  sumDocumentAdditionalExpenses,
  type DocumentAdditionalExpense,
} from "@/lib/forms/documentExpenses";
import { supabase } from "@/lib/supabase";
import { clientT } from "@/i18n/client";
import { setDocumentCostCenter, type DocumentCostCenter } from "@/lib/accounting/costCentersClient";
import { saleLineMetres } from "./saleLineEdits";
import { DEFAULT_FULL_SHEET_LENGTH_M } from "@/lib/polywood/constants";
import {
  processMixedDimensionalSaleRpc,
  type MixedDimensionalItemType,
  type MixedDimensionalSaleMode,
} from "@/lib/polywood/processMixedDimensionalSale";
import type { OfficialDocumentFields } from "@/lib/finance/officialTransaction";
import { persistSaleOfficialFields, saleOfficialHeaderFields } from "@/lib/finance/officialTransaction";
import type { SaleInsert, SaleItem, SalePayment } from "@/types/database.types";
import { toSalePaymentsJson } from "@/types/database.types";
import type { SalesCurrency, SalesPaymentType } from "@/lib/invoices/invoiceStatus";

/** A saved (not draft) sale, as handed to SubmitSalePayload.afterSave. */
export interface SavedSale {
  saleId: string;
  docNo: string;
  sellerId: string | null | undefined;
  sellerName: string | null | undefined;
  items: SaleItem[];
}

/**
 * Runs after a sale is saved. Modules that build on sales add their work here without
 * sales knowing them: the route file passes commissions' hook when commissions is enabled.
 */
export type SaleSavedHook = (sale: SavedSale) => Promise<void>;

export interface SubmitSalePayload {
  header: SaleInsert;
  items: SaleItem[];
  payments: SalePayment[];
  docNo: string;
  decrementStock?: boolean;
  additionalExpenses?: DocumentAdditionalExpense[];
  officialFields?: OfficialDocumentFields;
  /** "amend": an admin changes a posted invoice (amend_posted_sales_invoice); needs saleId and amendReason. */
  mode?: "draft" | "post" | "amend";
  saleId?: string | null;
  amendReason?: string;
  paymentType?: SalesPaymentType;
  dueDate?: string | null;
  currency?: SalesCurrency;
  exchangeRate?: number;
  /** CUR-4: the total in the invoice's currency (a foreign-currency invoice only). */
  totalFc?: number;
  currencyBreakdown?: Record<string, number>;
  afterSave?: SaleSavedHook;
  /** CC-2 (COST_CENTERS): the header's Şöbə / Layihə; written to the draft before it is posted. Omitted: untouched. */
  costCenter?: DocumentCostCenter;
}

export interface SubmitSaleResult {
  success: boolean;
  error?: string;
  saleId?: string;
  docNo?: string;
  status?: "draft" | "posted";
}

type CreateSaleAtomicItemPayload = {
  product_id: string | null;
  product_code: string | null;
  product_name: string | null;
  warehouse_id: string | null;
  warehouse_name: string | null;
  quantity: number;
  unit: string;
  unit_price: number;
  discount_percent: number;
  discount_type: string;
  vat_rate: number;
  line_total: number;
  extra_info: string | null;
  polywood_sale_mode?: string | null;
  polywood_length_m?: number | null;
  /** PIECES-GENERAL */
  polywood_width_m?: number;
  polywood_pieces?: number;
  cut_piece_id?: string;
  actual_quantity?: number;
  skip_stock: boolean;
  price_tier: string;
  currency: string;
  exchange_rate: number;
  /** LOT-3: only when lots were chosen (LOT_TRACKING); a single lot follows the line quantity. */
  lots?: { lot_id: string; qty: number }[];
};

/** The chosen lots of a line for the payload, or undefined (automatic: no key is sent). */
export function saleLineLots(item: Pick<SaleItem, "lots" | "quantity" | "stock_quantity" | "polywood_sale_mode">): { lot_id: string; qty: number }[] | undefined {
  const lots = (item.lots ?? []).filter((l) => l && typeof l.lot_id === "string" && Number(l.qty) > 0);
  if (!lots.length || item.polywood_sale_mode) return undefined;
  if (lots.length === 1) return [{ lot_id: lots[0].lot_id, qty: Math.round(Number(item.stock_quantity ?? item.quantity) * 1000) / 1000 }];
  return lots.map((l) => ({ lot_id: l.lot_id, qty: Math.round(Number(l.qty) * 1000) / 1000 }));
}

/** One line of the create/amend RPC payload (exported for the GRID-2 payload test). */
export function mapSaleItemToRpcPayload(
  item: SaleItem,
  decrementStock: boolean
): CreateSaleAtomicItemPayload {
  const base: CreateSaleAtomicItemPayload = {
    product_id: resolveSaleItemProductId(item),
    product_code: item.product_code || null,
    product_name: item.product_name || null,
    warehouse_id: item.warehouse_id || null,
    warehouse_name: item.warehouse_name || null,
    quantity: item.quantity,
    unit: item.unit || "Ədəd",
    unit_price: item.unit_price,
    discount_percent: item.discount_percent,
    discount_type: item.discount_type || "percentage",
    vat_rate: item.vat_rate,
    line_total: item.total,
    extra_info: item.extra_info || null,
    skip_stock: !decrementStock || isCustomInventoryHandledItem(item),
    price_tier: item.price_tier || "retail",
    currency: item.currency || "AZN",
    exchange_rate: item.exchange_rate || 1,
  };

  if (!item.polywood_sale_mode) {
    const lots = saleLineLots(item);
    const line = lots ? { ...base, lots } : base;
    // A line in an approximate unit: what it weighed.
    return Number(item.actual_quantity) > 0 ? { ...line, actual_quantity: Number(item.actual_quantity) } : line;
  }

  const polywoodLengthM =
    item.polywood_length_m ??
    (item.polywood_sale_mode === "linear_m"
      ? item.quantity
      : item.polywood_sale_mode === "full_sheet"
        ? (item.polywood_full_sheet_length_m ?? DEFAULT_FULL_SHEET_LENGTH_M) * item.quantity
        : null);

  return {
    ...base,
    polywood_sale_mode: item.polywood_sale_mode,
    polywood_length_m: polywoodLengthM ?? null,
    ...(Number(item.polywood_width_m) > 0 ? { polywood_width_m: Number(item.polywood_width_m) } : {}),
    ...(Number(item.polywood_pieces) > 1 ? { polywood_pieces: Number(item.polywood_pieces) } : {}),
    ...(item.cut_piece_id ? { cut_piece_id: item.cut_piece_id } : {}),
  };
}

type ProcessSalesInvoiceEventResponse = {
  sale_id?: string;
  doc_no?: string;
  event_id?: string;
  journal_entry_id?: string;
  status?: string;
  items?: Array<{
    index?: number;
    id?: string;
    product_id?: string | null;
    polywood_sale_mode?: string | null;
  }>;
  success?: boolean;
  error?: string;
};

function isPolywoodSaleItem(item: SaleItem): boolean {
  return item.polywood_sale_mode === "linear_m" || item.polywood_sale_mode === "full_sheet";
}

/** True for any line item whose stock effect is handled by process_mixed_dimensional_sale
 *  (dimensional auto-cut, accessory deduction, service no-op) instead of the generic
 *  quantity decrement inside process_sales_invoice_event. */
function isCustomInventoryHandledItem(item: SaleItem): boolean {
  return (
    item.sale_item_type === "dimensional" ||
    item.sale_item_type === "accessory" ||
    item.sale_item_type === "service" ||
    isPolywoodSaleItem(item)
  );
}

interface MixedDimensionalCallPlan {
  itemType: MixedDimensionalItemType;
  saleMode?: MixedDimensionalSaleMode | null;
  amount: number;
  pieceCount: number;
}

export function resolveMixedDimensionalCall(item: SaleItem): MixedDimensionalCallPlan | null {
  if (item.sale_item_type === "service") {
    return {
      itemType: "service",
      amount: item.quantity,
      pieceCount: Math.max(1, Math.round(item.quantity) || 1),
    };
  }
  if (item.sale_item_type === "accessory") {
    // An accessory has no polywood_sale_mode, so posting (trg_sales_posted_inventory)
    // already took it out of stock with FIFO cost. Deducting again here halved it.
    return null;
  }
  if (item.sale_item_type === "dimensional") {
    if (item.polywood_sale_mode === "full_sheet") {
      return { itemType: "dimensional", saleMode: "full_sheet", amount: item.quantity, pieceCount: 1 };
    }
    // Meter mode: `quantity` is the number of identical cuts, `polywood_length_m` is
    // the length (in metres) of each individual cut.
    const perPieceLength = item.polywood_length_m || item.quantity;
    return {
      itemType: "dimensional",
      saleMode: "meter",
      amount: perPieceLength,
      pieceCount: item.piece_count || Math.round(item.quantity) || 1,
    };
  }
  if (isPolywoodSaleItem(item)) {
    // `quantity` is the amount itself: a sheet count or metres. An m² line is cut by its length,
    // and several equal pieces ("Select a cut") are cut one by one.
    const pieceCount = item.polywood_sale_mode === "linear_m" ? Math.max(1, Math.round(Number(item.polywood_pieces) || 1)) : 1;
    const metres = item.polywood_sale_mode === "linear_m" ? saleLineMetres(item) : item.quantity;
    return {
      itemType: "dimensional",
      saleMode: item.polywood_sale_mode as MixedDimensionalSaleMode,
      amount: Math.round((metres / pieceCount) * 1000) / 1000,
      pieceCount,
    };
  }
  return null;
}

function buildRpcPayload(payload: SubmitSalePayload, validItems: SaleItem[]) {
  const decrementStock = payload.decrementStock !== false;
  const paymentsJson = toSalePaymentsJson(payload.payments);

  const docNo = payload.header.doc_no || payload.docNo;

  const { created_by: _ignoredCreatedBy, ...headerWithoutCreatedBy } = payload.header as SaleInsert & {
    created_by?: string | null;
  };

  return {
    idempotency_key: saleInvoiceIdempotencyKey(docNo),
    decrement_stock: decrementStock,
    header: {
      ...headerWithoutCreatedBy,
      doc_no: payload.header.doc_no || payload.docNo,
      payments: paymentsJson,
      payment_type: payload.paymentType || "cash",
      due_date: payload.dueDate || null,
      currency: payload.currency || "AZN",
      exchange_rate: payload.exchangeRate ?? 1,
      ...(payload.totalFc != null ? { total_fc: payload.totalFc } : {}),
      currency_breakdown: payload.currencyBreakdown || {},
      additional_expenses_total: sumDocumentAdditionalExpenses(payload.additionalExpenses || []),
      status: payload.mode === "draft" ? "draft" : "posted",
      // The official fields travel with the draft, so posting never leaves them out (FIX-2).
      ...(payload.officialFields ? saleOfficialHeaderFields(payload.officialFields) : {}),
    },
    items: validItems.map((item) => mapSaleItemToRpcPayload(item, decrementStock)),
    payments: payload.payments.map((pay) => ({
      account_id: pay.account_id || null,
      method: pay.method || "",
      amount: pay.amount,
      id: pay.id,
      date: pay.date || null,
    })),
    additional_expenses: documentExpensesToRpcPayload(payload.additionalExpenses || []),
  };
}

/**
 * Applies the dimensional auto-cut / accessory / service stock effects for a
 * submitted invoice via the atomic `process_mixed_dimensional_sale` RPC.
 * Covers both the dedicated Polywood invoice (invoiceMode="polywood",
 * `polywood_sale_mode` set) and the generic mixed-grid items
 * (`sale_item_type` set) used by the multi-category dimensional invoice.
 */
async function applyDimensionalAndAccessoryDeductions(
  validItems: SaleItem[],
  insertedItems: ProcessSalesInvoiceEventResponse["items"]
): Promise<{ ok: true } | { ok: false; error: string }> {
  const byIndex = new Map<number, NonNullable<ProcessSalesInvoiceEventResponse["items"]>[number]>();
  for (const row of insertedItems || []) {
    if (typeof row.index === "number") byIndex.set(row.index, row);
  }

  for (let index = 0; index < validItems.length; index += 1) {
    const item = validItems[index];
    const inserted = byIndex.get(index);
    const plan = resolveMixedDimensionalCall(item);
    if (!plan) {
      if (item.sale_item_type === "accessory" && inserted?.id) {
        await supabase
          .from("sale_items")
          .update({ sale_item_type: "accessory" })
          .eq("id", inserted.id);
      }
      continue;
    }

    if (plan.itemType === "service") {
      const productId = resolveSaleItemProductId(item);
      if (!productId || !inserted?.id) continue;

      const result = await processMixedDimensionalSaleRpc({
        productId,
        warehouseId: item.warehouse_id || null,
        itemType: "service",
        amount: plan.amount,
        pieceCount: plan.pieceCount,
        saleItemId: inserted.id,
      });

      if (!result.ok) {
        return {
          ok: false,
          error: `${item.product_name}: ${result.error || clientT("sales.submitErrors.serviceLine")}`,
        };
      }

      await supabase
        .from("sale_items")
        .update({
          sale_item_type: "service",
          piece_count: plan.pieceCount,
        })
        .eq("id", inserted.id);
      continue;
    }

    const productId = resolveSaleItemProductId(item);
    if (!productId || !inserted?.id) continue;

    const result = await processMixedDimensionalSaleRpc({
      productId,
      warehouseId: item.warehouse_id || null,
      itemType: plan.itemType,
      saleMode: plan.saleMode,
      amount: plan.amount,
      pieceCount: plan.pieceCount,
      saleItemId: inserted.id,
    });

    if (!result.ok) {
      return {
        ok: false,
        error: `${item.product_name}: ${result.error || clientT("sales.submitErrors.stockMovement")}`,
      };
    }

    if (item.sale_item_type) {
      await supabase
        .from("sale_items")
        .update({ sale_item_type: item.sale_item_type, piece_count: plan.pieceCount })
        .eq("id", inserted.id);
    }
  }

  return { ok: true };
}

async function persistOfficialAndCommissions(
  payload: SubmitSalePayload,
  saleId: string,
  docNo: string,
  validItems: SaleItem[],
  runAfterSave: boolean,
  officialSavedWithDraft = true
): Promise<SubmitSaleResult | null> {
  if (runAfterSave && payload.afterSave) {
    await payload.afterSave({
      saleId,
      docNo,
      sellerId: payload.header.seller_id,
      sellerName: payload.header.seller_name,
      items: validItems,
    });
  }

  // save_sales_invoice_draft already stored them; only the legacy immediate path writes them afterwards.
  if (payload.officialFields && !officialSavedWithDraft) {
    const persisted = await persistSaleOfficialFields(saleId, payload.officialFields);
    if (!persisted.ok) {
      return {
        success: false,
        saleId,
        error: persisted.error || clientT("sales.submitErrors.officialFields"),
      };
    }
  }

  return null;
}

export async function submitSale(payload: SubmitSalePayload): Promise<SubmitSaleResult> {
  const validItems = payload.items
    .filter((i) => i.product_id || i.product_name.trim())
    .map((item) => normalizeSaleItemProductId(item));

  if (validItems.length === 0) {
    return { success: false, error: clientT("sales.submitErrors.itemsRequired") };
  }

  const productIdError = validateSaleItemsHaveProductIds(validItems);
  if (productIdError) {
    return { success: false, error: productIdError };
  }

  const paymentCheck = validateCashPaymentsRequireAccount(payload.payments);
  if (payload.mode !== "draft" && !paymentCheck.ok) {
    return { success: false, error: paymentCheck.error };
  }

  const rpcPayload = buildRpcPayload(payload, validItems);
  const mode = payload.mode || "post";

  if (mode === "amend") {
    if (!payload.saleId) return { success: false, error: clientT("sales.submitErrors.noSale") };
    // Newer than the generated Database types.
    const rpc = supabase.rpc as unknown as (
      fn: string,
      args: Record<string, unknown>
    ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
    const { data, error } = await rpc.call(supabase, "amend_posted_sales_invoice", {
      p_sale_id: payload.saleId,
      p_payload: { ...rpcPayload, sale_id: payload.saleId },
      p_reason: payload.amendReason || "",
    });
    if (error) return { success: false, error: error.message };
    const result = (data ?? null) as ProcessSalesInvoiceEventResponse | null;
    const docNo = result?.doc_no ? String(result.doc_no) : payload.docNo;
    // The old Polywood cuts were put back by the amendment: cut the new lines as after posting.
    if (payload.decrementStock !== false) {
      const dimensional = await applyDimensionalAndAccessoryDeductions(validItems, result?.items);
      if (!dimensional.ok) {
        return {
          success: false,
          saleId: payload.saleId,
          error: `${dimensional.error} ${clientT("sales.submitErrors.amendedStockIncomplete", { docNo })}`,
        };
      }
    }
    const officialError = await persistOfficialAndCommissions(payload, payload.saleId, docNo, validItems, true);
    if (officialError) return officialError;
    return { success: true, saleId: payload.saleId, docNo, status: "posted" };
  }

  if (mode === "draft") {
    const { data, error } = await supabase.rpc("save_sales_invoice_draft", {
      p_payload: { ...rpcPayload, sale_id: payload.saleId || null },
    });
    if (error) return { success: false, error: error.message };
    const result = (data ?? null) as ProcessSalesInvoiceEventResponse | null;
    if (result && result.success === false && result.error) {
      return { success: false, error: String(result.error) };
    }
    const saleId = result?.sale_id ? String(result.sale_id) : "";
    if (!saleId) {
      return { success: false, error: clientT("sales.submitErrors.draftNoId") };
    }
    const ccError = payload.costCenter ? await setDocumentCostCenter("sale", saleId, payload.costCenter) : null;
    if (ccError) return { success: false, saleId, error: clientT(ccError) };
    const officialError = await persistOfficialAndCommissions(
      payload,
      saleId,
      result?.doc_no ? String(result.doc_no) : payload.docNo,
      validItems,
      false
    );
    if (officialError) return officialError;
    return {
      success: true,
      saleId,
      docNo: result?.doc_no ? String(result.doc_no) : payload.docNo,
      status: "draft",
    };
  }

  if (payload.saleId) {
    const saved = await supabase.rpc("save_sales_invoice_draft", {
      p_payload: { ...rpcPayload, sale_id: payload.saleId },
    });
    if (saved.error) return { success: false, error: saved.error.message };
    const savedResult = (saved.data ?? null) as ProcessSalesInvoiceEventResponse | null;
    if (savedResult && savedResult.success === false && savedResult.error) {
      return { success: false, error: String(savedResult.error) };
    }
    const ccError = payload.costCenter ? await setDocumentCostCenter("sale", payload.saleId, payload.costCenter) : null;
    if (ccError) return { success: false, saleId: payload.saleId, error: clientT(ccError) };

    const { data, error } = await supabase.rpc("post_sales_invoice_draft", {
      p_sale_id: payload.saleId,
    });
    if (error) return { success: false, error: error.message };
    const result = (data ?? null) as ProcessSalesInvoiceEventResponse | null;
    if (result && result.success === false && result.error) {
      return { success: false, error: String(result.error) };
    }

    const saleId = payload.saleId;
    const docNo = result?.doc_no ? String(result.doc_no) : payload.docNo;

    if (payload.decrementStock !== false) {
      const dimensional = await applyDimensionalAndAccessoryDeductions(
        validItems,
        savedResult?.items
      );
      if (!dimensional.ok) {
        return {
          success: false,
          saleId,
          error: `${dimensional.error} ${clientT("sales.submitErrors.postedStockIncomplete", { docNo })}`,
        };
      }
    }

    const officialError = await persistOfficialAndCommissions(
      payload,
      saleId,
      docNo,
      validItems,
      true
    );
    if (officialError) return officialError;
    return { success: true, saleId, docNo, status: "posted" };
  }

  if (mode === "post") {
    const saved = await supabase.rpc("save_sales_invoice_draft", {
      p_payload: { ...rpcPayload, sale_id: null },
    });
    if (saved.error) return { success: false, error: saved.error.message };
    const savedResult = (saved.data ?? null) as ProcessSalesInvoiceEventResponse | null;
    if (savedResult && savedResult.success === false && savedResult.error) {
      return { success: false, error: String(savedResult.error) };
    }
    const draftId = savedResult?.sale_id ? String(savedResult.sale_id) : "";
    if (!draftId) {
      return { success: false, error: clientT("sales.submitErrors.draftNoId") };
    }
    const ccError = payload.costCenter ? await setDocumentCostCenter("sale", draftId, payload.costCenter) : null;
    if (ccError) return { success: false, saleId: draftId, error: clientT(ccError) };

    const { data, error } = await supabase.rpc("post_sales_invoice_draft", {
      p_sale_id: draftId,
    });
    if (error) return { success: false, error: error.message };
    const result = (data ?? null) as ProcessSalesInvoiceEventResponse | null;
    if (result && result.success === false && result.error) {
      return { success: false, error: String(result.error) };
    }

    const docNo = result?.doc_no ? String(result.doc_no) : savedResult?.doc_no ? String(savedResult.doc_no) : payload.docNo;

    if (payload.decrementStock !== false) {
      const dimensional = await applyDimensionalAndAccessoryDeductions(
        validItems,
        savedResult?.items
      );
      if (!dimensional.ok) {
        return {
          success: false,
          saleId: draftId,
          error: `${dimensional.error} ${clientT("sales.submitErrors.postedStockIncomplete", { docNo })}`,
        };
      }
    }

    const officialError = await persistOfficialAndCommissions(
      payload,
      draftId,
      docNo,
      validItems,
      true
    );
    if (officialError) return officialError;
    return { success: true, saleId: draftId, docNo, status: "posted" };
  }

  const { data, error } = await supabase.rpc("process_sales_invoice_event", {
    p_payload: rpcPayload,
  });

  if (error) {
    return { success: false, error: error.message };
  }

  const result = (data ?? null) as ProcessSalesInvoiceEventResponse | null;
  if (result && result.success === false && result.error) {
    return { success: false, error: String(result.error) };
  }

  const saleId = result?.sale_id ? String(result.sale_id) : "";
  if (!saleId) {
    return { success: false, error: clientT("sales.submitErrors.noId") };
  }

  const docNo = result?.doc_no ? String(result.doc_no) : payload.docNo;

  await supabase
    .from("sales")
    .update({
      status: "posted",
      posted_at: new Date().toISOString(),
      payment_type: payload.paymentType || "cash",
      due_date: payload.dueDate || null,
      currency: payload.currency || "AZN",
      exchange_rate: payload.exchangeRate ?? 1,
    })
    .eq("id", saleId);

  if (payload.decrementStock !== false) {
    const dimensional = await applyDimensionalAndAccessoryDeductions(validItems, result?.items);
    if (!dimensional.ok) {
      return {
        success: false,
        saleId,
        error: `${dimensional.error} ${clientT("sales.submitErrors.createdStockIncomplete", { docNo })}`,
      };
    }
  }

  const officialError = await persistOfficialAndCommissions(payload, saleId, docNo, validItems, true, false);
  if (officialError) return officialError;

  return { success: true, saleId, docNo, status: "posted" };
}
