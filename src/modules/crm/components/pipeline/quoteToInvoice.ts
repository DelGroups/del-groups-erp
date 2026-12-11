"use client";

import { supabase } from "@/lib/supabase";
import { companyToday } from "@/lib/dates/today";
import { submitSale } from "@/modules/sales";
import { calcSaleTotals, type CrmQuotation, type SaleInsert, type SaleItem } from "@/types/database.types";
import { inDocumentCurrency, totalFromAzn } from "@/lib/currency/documentCurrency";
import type { SystemCurrency } from "@/lib/currency/rates";
import { quotationAmounts } from "../../lib/quotationCurrency";
import { quotationToInvoiceLines, quoteVatNeed, type QuoteVatNeed } from "../../lib/pipeline";
import { linkQuotationSaleAction } from "../../actions/pipeline";

export type QuoteToInvoiceResult =
  | { ok: true; saleId: string; docNo: string }
  | { ok: false; error: "noCustomer" | "noLines" | "missingProducts" | "save" | "link"; detail?: string; missing?: string[] }
  | { ok: false; error: "vat"; need: QuoteVatNeed; quoteRate: number; companyRate: number };

/** The answer to a "vat" result: the reason for the quotation's lower VAT, or the company rate instead. */
export type QuoteVatAnswer = { reason: string } | { companyRate: true };

/** What the database says about VAT now (vat_unified_settings) and whether the buyer is a company. */
async function vatRules(customerId: string) {
  const [settings, customer] = await Promise.all([
    supabase.rpc("vat_unified_settings"),
    supabase.from("customers").select("entity_type").eq("id", customerId).maybeSingle(),
  ]);
  if (settings.error) return { error: settings.error.message };
  if (customer.error) return { error: customer.error.message };
  const d = (settings.data ?? {}) as Record<string, unknown>;
  return { companyRate: Number(d.rate) || 0, canChangeVat: d.can_change_vat === true, legalBuyer: customer.data?.entity_type === "legal" };
}

/**
 * Quotation → sales invoice (prompt 21) through the sales module's own save (submitSale), as a
 * DRAFT: no stock, payment or ledger effect until someone checks the warehouse and posts it in
 * Sales. The quotation then points at the invoice and the deal is won.
 */
export async function quotationToDraftInvoice(input: {
  quotation: CrmQuotation;
  customerId: string | null;
  customerName: string;
  seller: { id: string | null; name: string | null };
  note: string;
  /** VAT_UNIFIED is on: the invoice keeps the quotation's VAT by the rules of the unified invoice. */
  vatUnified: boolean;
  vatAnswer?: QuoteVatAnswer;
}): Promise<QuoteToInvoiceResult> {
  if (!input.customerId) return { ok: false, error: "noCustomer" };
  // CUR-6: the invoice takes the quotation's currency and rate; its lines are already in that currency.
  const own = quotationAmounts(input.quotation);
  const { lines, missing } = quotationToInvoiceLines({ items: input.quotation.items_json, discount: own.discount, tax: own.tax });
  if (missing.length) return { ok: false, error: "missingProducts", missing };
  if (!lines.length) return { ok: false, error: "noLines" };

  let vatRate = Math.round((lines[0].vat_rate ?? 0) * 100) / 100;
  let vatReason: string | null = null;
  if (input.vatUnified) {
    const rules = await vatRules(input.customerId);
    if ("error" in rules) return { ok: false, error: "save", detail: rules.error };
    const need = quoteVatNeed({ rate: vatRate, ...rules });
    if (need && input.vatAnswer && "companyRate" in input.vatAnswer) vatRate = rules.companyRate;
    else if (need === "reason" && input.vatAnswer && "reason" in input.vatAnswer) vatReason = input.vatAnswer.reason;
    else if (need) return { ok: false, error: "vat", need, quoteRate: vatRate, companyRate: rules.companyRate };
  }

  const items: SaleItem[] = lines.map((l, i) => ({
    id: `crm-${input.quotation.id}-${i}`,
    product_id: l.product_id,
    product_code: l.product_code,
    product_name: l.product_name,
    warehouse_id: "",
    warehouse_name: "",
    quantity: l.quantity,
    unit: l.unit,
    unit_price: l.unit_price,
    discount_percent: l.discount_percent,
    discount_type: "percentage",
    vat_rate: input.vatUnified ? vatRate : l.vat_rate,
    total: l.total,
    ...(own.foreign ? { currency: own.currency as SystemCurrency, exchange_rate: own.rate } : {}),
    extra_info: "",
  }));
  const totals = calcSaleTotals(items, [], "free", 0);
  const header = {
    doc_no: "",
    doc_date: companyToday(),
    customer_id: input.customerId,
    customer_name: input.customerName,
    seller_id: input.seller.id,
    seller_name: input.seller.name,
    warehouse_name: "",
    subtotal: totals.subtotal,
    discount_total: totals.discount_total,
    vat_total: totals.vat_total,
    total_amount: totals.grand_total,
    paid_amount: 0,
    remaining_balance: totals.grand_total,
    delivery_address: "",
    delivery_type: "free",
    delivery_fee: 0,
    note: input.note,
    created_at: new Date().toISOString(),
    // A quotation's tax is always on top of its prices.
    ...(input.vatUnified ? { vat_rate: vatRate, prices_include_vat: false, vat_inclusive: null, vat_override_reason: vatReason } : {}),
  } as unknown as SaleInsert;

  // The total in the quotation's currency; with the unified VAT the invoice total includes it.
  const totalFc = input.vatUnified
    ? totalFromAzn((own.total - own.tax) * (1 + vatRate / 100), 1)
    : totalFromAzn(calcSaleTotals(inDocumentCurrency(items), [], "free", 0).grand_total, 1);
  const saved = await submitSale({
    header, items, payments: [], docNo: "", mode: "draft", decrementStock: true,
    ...(own.foreign
      ? { currency: own.currency as SystemCurrency, exchangeRate: own.rate, totalFc }
      : {}),
  });
  if (!saved.success || !saved.saleId) return { ok: false, error: "save", detail: saved.error };
  const linked = await linkQuotationSaleAction(input.quotation.id, saved.saleId);
  if (!linked.success) return { ok: false, error: "link", detail: linked.error };
  return { ok: true, saleId: saved.saleId, docNo: saved.docNo ?? "" };
}
