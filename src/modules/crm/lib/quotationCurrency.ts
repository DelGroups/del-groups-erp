/**
 * CUR-6: a quotation's currency. Its lines (items_json) are in the currency; total_amount, discount and tax are
 * AZN at its rate, with total_fc, discount_fc and tax_fc the amounts in the currency. Pure
 * (tests/currencyOtherDocuments.test.mjs).
 */
import { documentCurrency, documentTotalFc, totalFromAzn } from "@/lib/currency/documentCurrency";
import { fcToAzn } from "@/lib/currency/fx";
import type { CrmQuotation } from "@/types/database.types";

type QuotationMoney = Pick<CrmQuotation, "total_amount" | "discount" | "tax" | "currency" | "exchange_rate" | "total_fc" | "discount_fc" | "tax_fc">;

export interface QuotationAmounts {
  foreign: boolean;
  currency: string;
  rate: number;
  discount: number;
  tax: number;
  total: number;
}

/** The discount, tax and total in the quotation's own currency (as its lines are). */
export function quotationAmounts(q: QuotationMoney): QuotationAmounts {
  const { currency, rate, foreign } = documentCurrency(q);
  if (!foreign) return { foreign, currency, rate, discount: q.discount, tax: q.tax, total: q.total_amount };
  return {
    foreign,
    currency,
    rate,
    discount: q.discount_fc ?? totalFromAzn(q.discount, rate),
    tax: q.tax_fc ?? totalFromAzn(q.tax, rate),
    total: documentTotalFc(q, q.total_amount) ?? q.total_amount,
  };
}

/** The columns of a saved quotation, from totals in its currency. `rate` 1 or an AZN currency: an AZN quotation. */
export function quotationColumns(totals: { discount: number; tax: number; total: number }, currency: string, rate: number) {
  const cents = (n: number) => totalFromAzn(n, 1);
  if (currency === "AZN") {
    return { total_amount: totals.total, discount: totals.discount, tax: totals.tax, currency: "AZN", exchange_rate: 1, total_fc: null, discount_fc: null, tax_fc: null };
  }
  return {
    total_amount: fcToAzn(cents(totals.total), rate),
    discount: fcToAzn(totals.discount, rate),
    tax: fcToAzn(totals.tax, rate),
    currency,
    exchange_rate: rate,
    total_fc: cents(totals.total),
    discount_fc: cents(totals.discount),
    tax_fc: cents(totals.tax),
  };
}
