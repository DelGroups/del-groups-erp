import type { OfficialVatBreakdown, VatMode } from "@/lib/finance/vatEngine";

export interface TreasuryPaymentSplit {
  amount: number;
  accountId: string;
  method: string;
  label: string;
  notes?: string;
  /** CUR-2: on a foreign-currency account, the amount in it and AZN per unit (amount stays AZN). */
  amountFc?: number;
  rate?: number;
}

export interface OfficialTransactionState {
  isOfficial: boolean;
  contractId: string | null;
  vatMode: VatMode;
  voenVerification: string;
}

export interface OfficialDocumentFields {
  is_official: boolean;
  contract_id: string | null;
  vat_mode: VatMode;
  subtotal_amount: number;
  vat_rate: number;
  vat_amount: number;
  grand_total: number;
}

export function buildOfficialDocumentFields(
  state: OfficialTransactionState,
  amounts: OfficialVatBreakdown
): OfficialDocumentFields {
  return {
    is_official: state.isOfficial,
    contract_id: state.isOfficial ? state.contractId : null,
    vat_mode: state.isOfficial ? state.vatMode : "none",
    subtotal_amount: amounts.subtotal_amount,
    vat_rate: amounts.vat_rate,
    vat_amount: amounts.vat_amount,
    grand_total: amounts.grand_total,
  };
}

/**
 * The official fields as sales header keys, for save_sales_invoice_draft: the draft carries them, so the invoice is
 * posted with them in one step (FIX-2). vat_total and total_amount follow them, as persistSaleOfficialFields did.
 */
export function saleOfficialHeaderFields(fields: OfficialDocumentFields) {
  return {
    is_official: fields.is_official,
    contract_id: fields.contract_id,
    vat_mode: fields.vat_mode,
    subtotal_amount: fields.subtotal_amount,
    vat_rate: fields.vat_rate,
    vat_amount: fields.vat_amount,
    grand_total: fields.grand_total,
    vat_total: fields.vat_amount,
    total_amount: fields.grand_total,
  };
}

/** Writes the official fields after the fact. Only the legacy immediate path still needs it. */
export async function persistSaleOfficialFields(
  saleId: string,
  fields: OfficialDocumentFields
): Promise<{ ok: boolean; error?: string }> {
  const { supabase } = await import("@/lib/supabase");
  const { data, error } = await supabase
    .from("sales")
    .update({
      is_official: fields.is_official,
      contract_id: fields.contract_id,
      vat_mode: fields.vat_mode,
      subtotal_amount: fields.subtotal_amount,
      vat_rate: fields.vat_rate,
      vat_amount: fields.vat_amount,
      grand_total: fields.grand_total,
      vat_total: fields.vat_amount,
      total_amount: fields.grand_total,
    })
    .eq("id", saleId)
    .select("id");

  if (error) {
    return { ok: false, error: error.message };
  }
  // VAT-U1: row security hides the row from a user without can_edit_sales; the update then changes
  // nothing and returns no error. That silently dropped the official flag of 6 invoices: report it.
  if (!data || data.length === 0) {
    // No row matched (row security or a deleted document): the caller shows its own message.
    return { ok: false };
  }
  return { ok: true };
}

/**
 * FIX-3: the official / VAT fields of a purchase as header keys for process_purchase_receipt_event, which
 * stores them in the same INSERT (and transaction) as the posting. total_amount stays the posted total
 * (paid + debt), so it is not overridden here.
 */
export function purchaseOfficialHeaderFields(fields: OfficialDocumentFields) {
  return {
    is_official: fields.is_official,
    contract_id: fields.contract_id,
    vat_mode: fields.vat_mode,
    subtotal_amount: fields.subtotal_amount,
    vat_rate: fields.vat_rate,
    vat_amount: fields.vat_amount,
    grand_total: fields.grand_total,
  };
}

export async function persistPurchaseOfficialFields(
  purchaseId: string,
  fields: OfficialDocumentFields
): Promise<{ ok: boolean; error?: string }> {
  const { supabase } = await import("@/lib/supabase");
  const { data, error } = await supabase
    .from("purchases")
    .update({
      is_official: fields.is_official,
      contract_id: fields.contract_id,
      vat_mode: fields.vat_mode,
      subtotal_amount: fields.subtotal_amount,
      vat_rate: fields.vat_rate,
      vat_amount: fields.vat_amount,
      grand_total: fields.grand_total,
      total_amount: fields.grand_total,
    })
    .eq("id", purchaseId)
    .select("id");

  if (error) {
    return { ok: false, error: error.message };
  }
  if (!data || data.length === 0) {
    // No row matched (row security or a deleted document): the caller shows its own message.
    return { ok: false };
  }
  return { ok: true };
}
