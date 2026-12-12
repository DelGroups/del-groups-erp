import { lotPayloadKeys } from "@/modules/inventory";
import { validateCashPaymentsRequireAccount } from "@/lib/finance/accountLedger";
import { purchaseReceiptIdempotencyKey } from "@/lib/finance/erpEvents";
import {
  documentExpensesToRpcPayload,
  type DocumentAdditionalExpense,
} from "@/lib/forms/documentExpenses";
import type { OfficialDocumentFields } from "@/lib/finance/officialTransaction";
import { persistPurchaseOfficialFields, purchaseOfficialHeaderFields } from "@/lib/finance/officialTransaction";
import { supabase } from "@/lib/supabase";
import { clientT } from "@/i18n/client";
import { setDocumentCostCenter, type DocumentCostCenter } from "@/lib/accounting/costCentersClient";
import type { PurchaseInsert, PurchaseLineItem } from "@/types/database.types";
import { fulfillProductionPurchaseRequestsByPurchaseId } from "./fulfillProductionRequests";
import type { PurchasePaymentRow } from "@/lib/purchases/helpers";
import { applyMetricPurchaseReceipts } from "@/lib/polywood/metricReceive";

export interface SubmitPurchasePayload {
  header: PurchaseInsert & {
    due_date?: string | null;
    additional_expenses_total?: number;
    is_official?: boolean;
    contract_id?: string | null;
    vat_mode?: string | null;
    subtotal_amount?: number | null;
    vat_rate?: number | null;
    vat_amount?: number | null;
    grand_total?: number | null;
    currency_breakdown?: Record<string, number> | null;
    /** CUR-4: the invoice's currency, its rate and its total in that currency. */
    currency?: string;
    exchange_rate?: number;
    total_fc?: number;
  };
  items: PurchaseLineItem[];
  invoiceNumber: string;
  payments?: PurchasePaymentRow[];
  additionalExpenses?: DocumentAdditionalExpense[];
  officialFields?: OfficialDocumentFields;
  mode?: "draft" | "post";
  purchaseId?: string | null;
  /** CC-2 (COST_CENTERS): the header's Şöbə / Layihə; written to the draft before it is posted. Omitted: untouched. */
  costCenter?: DocumentCostCenter;
}

export interface SubmitPurchaseResult {
  success: boolean;
  error?: string;
  purchaseId?: string;
  invoiceNumber?: string;
  status?: "draft" | "posted";
}

type ProcessPurchaseEventResponse = {
  purchase_id?: string;
  invoice_number?: string;
  journal_entry_id?: string;
  event_id?: string;
  success?: boolean;
  error?: string;
  status?: string;
};

function buildDraftRpcPayload(payload: SubmitPurchasePayload, validItems: PurchaseLineItem[]) {
  const payments = (payload.payments || []).map((pay) => ({
    account_id: pay.account_id || null,
    amount: pay.amount,
    payment_date: pay.payment_date || null,
    note: pay.note || "",
  }));

  return {
    purchase_id: payload.purchaseId || null,
    invoice_number: payload.invoiceNumber,
    header: {
      ...payload.header,
      invoice_number: payload.header.invoice_number || payload.invoiceNumber,
      additional_expenses_total: (payload.additionalExpenses || []).reduce(
        (sum, row) => sum + (Number(row.amount) || 0),
        0
      ),
    },
    items: validItems.map((item) => ({
      product_id: item.product_id,
      product_code: item.product_code || null,
      product_name: item.product_name || null,
      quantity: item.quantity,
      unit: item.unit || "Ədəd",
      unit_price: item.unit_price,
      total_price: item.total,
      currency: item.currency || "AZN",
      exchange_rate: item.exchange_rate || 1,
      // PURCHASE-UNIT: the quantity in the product's unit, when the line is bought in another one.
      ...(item.stock_quantity ? { stock_quantity: item.stock_quantity } : {}),
      // WEIGHT-PURCHASE: what a line in an approximate unit weighed (the server keeps it as its stock quantity).
      ...(Number(item.actual_quantity) > 0 ? { actual_quantity: Number(item.actual_quantity) } : {}),
      // A sheet product: the lengths of its pieces, so a draft still makes them when it is posted.
      ...(item.piece_lengths ? { piece_lengths: item.piece_lengths } : {}),
      // LOT-2: the line's lot fields; none when empty (saved exactly as before).
      ...lotPayloadKeys(item.lot),
      // VAT-U2 (VAT_UNIFIED): the line's input VAT %; left out with the flag off.
      ...(item.vat_rate != null ? { vat_rate: item.vat_rate } : {}),
    })),
    payments,
    additional_expenses: documentExpensesToRpcPayload(payload.additionalExpenses || []),
  };
}

function buildCreatePurchasePayload(payload: SubmitPurchasePayload, validItems: PurchaseLineItem[]) {
  return {
    idempotency_key: purchaseReceiptIdempotencyKey(payload.invoiceNumber),
    invoice_number: payload.invoiceNumber,
    header: {
      invoice_number: payload.header.invoice_number || payload.invoiceNumber,
      supplier_id: payload.header.supplier_id,
      warehouse_id: payload.header.warehouse_id ?? null,
      doc_date: payload.header.doc_date ?? null,
      responsible_id: payload.header.responsible_id ?? null,
      responsible_name: payload.header.responsible_name ?? null,
      total_amount: payload.header.total_amount,
      paid_amount: payload.header.paid_amount,
      debt_amount: payload.header.debt_amount,
      status: payload.header.status ?? null,
      notes: payload.header.notes ?? null,
      // CUR-5: the invoice's currency, its rate and its total in that currency.
      currency: payload.header.currency || "AZN",
      exchange_rate: payload.header.exchange_rate || 1,
      ...(payload.header.total_fc != null ? { total_fc: payload.header.total_fc } : {}),
      // FIX-3: stored by the RPC in the same INSERT as the posting (no second write after it).
      ...(payload.officialFields ? purchaseOfficialHeaderFields(payload.officialFields) : {}),
    },
    items: validItems.map((item) => ({
      product_id: item.product_id,
      product_code: item.product_code || null,
      product_name: item.product_name || null,
      quantity: item.quantity,
      unit: item.unit || "Ədəd",
      unit_price: item.unit_price,
      total_price: item.total,
      currency: item.currency || "AZN",
      exchange_rate: item.exchange_rate || 1,
      ...lotPayloadKeys(item.lot),
    })),
    payments: (payload.payments || []).map((pay) => ({
      account_id: pay.account_id || null,
      amount: pay.amount,
      payment_date: pay.payment_date || null,
      note: pay.note || "",
    })),
    additional_expenses: documentExpensesToRpcPayload(payload.additionalExpenses || []),
  };
}

async function applyPostedMetricReceipts(
  payload: SubmitPurchasePayload,
  validItems: PurchaseLineItem[],
  purchaseId: string
): Promise<SubmitPurchaseResult | null> {
  const warehouseId = payload.header.warehouse_id;
  if (!warehouseId) return null;
  const result = await applyMetricPurchaseReceipts(validItems, warehouseId);
  if (!result.ok) {
    return { success: false, purchaseId, error: result.error };
  }
  return null;
}

async function persistOfficialFields(
  payload: SubmitPurchasePayload,
  purchaseId: string
): Promise<SubmitPurchaseResult | null> {
  if (!payload.officialFields) return null;
  const persisted = await persistPurchaseOfficialFields(purchaseId, payload.officialFields);
  if (!persisted.ok) {
    return {
      success: false,
      purchaseId,
      error: persisted.error || clientT("sales.submitErrors.officialFields"),
    };
  }
  return null;
}

export async function submitPurchase(
  payload: SubmitPurchasePayload
): Promise<SubmitPurchaseResult> {
  const validItems = payload.items.filter((i) => i.product_id && i.quantity > 0);
  if (validItems.length === 0) {
    return { success: false, error: clientT("sales.submitErrors.itemsRequired") };
  }

  const mode = payload.mode || "post";
  const paymentCheck = validateCashPaymentsRequireAccount(payload.payments || []);
  if (mode !== "draft" && !paymentCheck.ok) {
    return { success: false, error: paymentCheck.error };
  }

  const draftPayload = buildDraftRpcPayload(payload, validItems);

  if (mode === "draft") {
    const { data, error } = await supabase.rpc("save_purchase_invoice_draft", {
      p_payload: draftPayload,
    });
    if (error) return { success: false, error: error.message };
    const result = (data ?? null) as ProcessPurchaseEventResponse | null;
    if (result && result.success === false && result.error) {
      return { success: false, error: String(result.error) };
    }
    const purchaseId = result?.purchase_id ? String(result.purchase_id) : "";
    if (!purchaseId) {
      return { success: false, error: clientT("purchases.submitErrors.draftNoId") };
    }
    const ccError = payload.costCenter ? await setDocumentCostCenter("purchase", purchaseId, payload.costCenter) : null;
    if (ccError) return { success: false, purchaseId, error: clientT(ccError) };
    const officialError = await persistOfficialFields(payload, purchaseId);
    if (officialError) return officialError;
    return {
      success: true,
      purchaseId,
      invoiceNumber: result?.invoice_number
        ? String(result.invoice_number)
        : payload.invoiceNumber,
      status: "draft",
    };
  }

  if (payload.purchaseId) {
    const saved = await supabase.rpc("save_purchase_invoice_draft", {
      p_payload: { ...draftPayload, purchase_id: payload.purchaseId },
    });
    if (saved.error) return { success: false, error: saved.error.message };
    const savedResult = (saved.data ?? null) as ProcessPurchaseEventResponse | null;
    if (savedResult && savedResult.success === false && savedResult.error) {
      return { success: false, error: String(savedResult.error) };
    }
    const ccError = payload.costCenter ? await setDocumentCostCenter("purchase", payload.purchaseId, payload.costCenter) : null;
    if (ccError) return { success: false, purchaseId: payload.purchaseId, error: clientT(ccError) };

    const { data, error } = await supabase.rpc("post_purchase_invoice_draft", {
      p_purchase_id: payload.purchaseId,
    });
    if (error) return { success: false, error: error.message };
    const result = (data ?? null) as ProcessPurchaseEventResponse | null;
    if (result && result.success === false && result.error) {
      return { success: false, error: String(result.error) };
    }

    const officialError = await persistOfficialFields(payload, payload.purchaseId);
    if (officialError) return officialError;
    const metricError = await applyPostedMetricReceipts(payload, validItems, payload.purchaseId);
    if (metricError) return metricError;
    await fulfillProductionPurchaseRequestsByPurchaseId(payload.purchaseId);

    return {
      success: true,
      purchaseId: payload.purchaseId,
      invoiceNumber: result?.invoice_number
        ? String(result.invoice_number)
        : payload.invoiceNumber,
      status: "posted",
    };
  }

  const saved = await supabase.rpc("save_purchase_invoice_draft", {
    p_payload: { ...draftPayload, purchase_id: null },
  });
  if (saved.error) return { success: false, error: saved.error.message };
  const savedResult = (saved.data ?? null) as ProcessPurchaseEventResponse | null;
  if (savedResult && savedResult.success === false && savedResult.error) {
    return { success: false, error: String(savedResult.error) };
  }
  const draftId = savedResult?.purchase_id ? String(savedResult.purchase_id) : "";
  if (!draftId) {
    return { success: false, error: clientT("purchases.submitErrors.draftNoId") };
  }
  const ccError = payload.costCenter ? await setDocumentCostCenter("purchase", draftId, payload.costCenter) : null;
  if (ccError) return { success: false, purchaseId: draftId, error: clientT(ccError) };

  const { data, error } = await supabase.rpc("post_purchase_invoice_draft", {
    p_purchase_id: draftId,
  });
  if (error) return { success: false, error: error.message };
  const result = (data ?? null) as ProcessPurchaseEventResponse | null;
  if (result && result.success === false && result.error) {
    return { success: false, error: String(result.error) };
  }

  const officialError = await persistOfficialFields(payload, draftId);
  if (officialError) return officialError;
  const metricError = await applyPostedMetricReceipts(payload, validItems, draftId);
  if (metricError) return metricError;
  await fulfillProductionPurchaseRequestsByPurchaseId(draftId);

  return {
    success: true,
    purchaseId: draftId,
    invoiceNumber: result?.invoice_number
      ? String(result.invoice_number)
      : savedResult?.invoice_number
        ? String(savedResult.invoice_number)
        : payload.invoiceNumber,
    status: "posted",
  };
}

/** Legacy immediate-post path (modal edit of already-posted documents). */
export async function submitPurchaseImmediate(
  payload: SubmitPurchasePayload
): Promise<SubmitPurchaseResult> {
  const validItems = payload.items.filter((i) => i.product_id && i.quantity > 0);
  if (validItems.length === 0) {
    return { success: false, error: clientT("sales.submitErrors.itemsRequired") };
  }

  const paymentCheck = validateCashPaymentsRequireAccount(payload.payments || []);
  if (!paymentCheck.ok) {
    return { success: false, error: paymentCheck.error };
  }

  const { data, error } = await supabase.rpc("process_purchase_receipt_event", {
    p_payload: buildCreatePurchasePayload(payload, validItems),
  });

  if (error) {
    return { success: false, error: error.message };
  }

  const result = (data ?? null) as ProcessPurchaseEventResponse | null;
  if (result && result.success === false && result.error) {
    return { success: false, error: String(result.error) };
  }

  const purchaseId = result?.purchase_id ? String(result.purchase_id) : "";
  if (!purchaseId) {
    return { success: false, error: clientT("purchases.submitErrors.noId") };
  }

  // FIX-3: the official fields were stored by process_purchase_receipt_event itself (header above).
  await fulfillProductionPurchaseRequestsByPurchaseId(purchaseId);

  return {
    success: true,
    purchaseId,
    invoiceNumber: result?.invoice_number
      ? String(result.invoice_number)
      : payload.invoiceNumber,
    status: "posted",
  };
}

/** Edit flow — still multi-step until update_purchase_atomic is implemented. */
/**
 * Admins (or a role granted can_edit_posted_purchases) change a posted purchase (fix F1): the
 * database reverses the old version and posts the new one in one transaction
 * (amend_posted_purchase_invoice). Payments already made stay as they are.
 */
export async function amendPurchase(
  purchaseId: string,
  payload: SubmitPurchasePayload,
  reason: string
): Promise<SubmitPurchaseResult> {
  const validItems = payload.items.filter((i) => i.product_id && i.quantity > 0);
  if (validItems.length === 0) {
    return { success: false, error: clientT("sales.submitErrors.itemsRequired") };
  }
  // Metric receipts create Polywood pieces outside the database transaction; posting them again
  // would duplicate the pieces, so such a purchase is cancelled and created again instead.
  if (validItems.some((item) => item.metric_receive_mode)) {
    return { success: false, error: clientT("purchases.submitErrors.metricAmend") };
  }
  const draftPayload = buildDraftRpcPayload({ ...payload, purchaseId }, validItems);
  // Newer than the generated Database types.
  const rpc = supabase.rpc as unknown as (
    fn: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
  const { data, error } = await rpc.call(supabase, "amend_posted_purchase_invoice", {
    p_purchase_id: purchaseId,
    p_payload: draftPayload,
    p_reason: reason,
  });
  if (error) return { success: false, error: error.message };
  const officialError = await persistOfficialFields(payload, purchaseId);
  if (officialError) return officialError;
  const result = (data ?? null) as ProcessPurchaseEventResponse | null;
  return {
    success: true,
    purchaseId,
    invoiceNumber: result?.invoice_number ? String(result.invoice_number) : payload.invoiceNumber,
    status: "posted",
  };
}

