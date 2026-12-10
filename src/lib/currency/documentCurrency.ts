/**
 * CUR-4 (MULTI_CURRENCY): one currency and rate per invoice. Pure: no React, no Supabase
 * (tests/currencyDocuments.test.mjs).
 *
 * Every product line carries the invoice's currency and rate, so whatever counts in AZN (line × rate)
 * stays as it was. Line prices are in the document currency; header totals, payments and balances are AZN.
 */
import { netOfVat, netPriceOfVat, type VatInMark } from "../finance/vatUnified";
import { fcToAzn } from "./fx";
import { BASE_CURRENCY, isSystemCurrency, type SystemCurrency } from "./rates";

export interface CurrencyLine {
  product_id?: string | null;
  product_name?: string | null;
  currency?: string | null;
  exchange_rate?: number | string | null;
}

export interface PricedLine extends CurrencyLine {
  unit_price: number;
  discount_percent?: number | null;
  discount_type?: string | null;
  vat_in?: VatInMark | null;
  /** Form only: the AZN price before the currency was changed, so changing back gives exactly it. */
  azn_before?: AznBefore | null;
}

/** An AZN price (and fixed discount) and what it was converted to. */
export interface AznBefore {
  unit_price: number;
  discount_percent: number | null | undefined;
  vat_in: VatInMark | null | undefined;
  to_price: number;
  to_discount: number | null | undefined;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (v: number, decimals: number): number => {
  const scale = 10 ** decimals;
  return Math.round(Number((v * scale).toFixed(4))) / scale;
};

export type LinesCurrency = { kind: "one"; currency: SystemCurrency; rate: number } | { kind: "mixed" };

/** The one currency and rate of an invoice's product lines, or "mixed" (an old invoice with a currency per line). */
export function linesCurrency(lines: readonly CurrencyLine[]): LinesCurrency {
  let found: { currency: SystemCurrency; rate: number } | null = null;
  for (const line of lines) {
    if (!line.product_id && !line.product_name?.trim()) continue;
    const currency = isSystemCurrency(line.currency) ? line.currency : BASE_CURRENCY;
    const rate = currency === BASE_CURRENCY ? 1 : num(line.exchange_rate) || 1;
    if (!found) found = { currency, rate };
    else if (found.currency !== currency || found.rate !== rate) return { kind: "mixed" };
  }
  return { kind: "one", ...(found ?? { currency: BASE_CURRENCY, rate: 1 }) };
}

/** Every line with the invoice's currency and rate. The same array when nothing changes (runs on every render). */
export function withDocumentCurrency<T extends CurrencyLine>(lines: readonly T[], currency: string, rate: number): T[] {
  const same = (l: T) => (l.currency || BASE_CURRENCY) === currency && (currency === BASE_CURRENCY || num(l.exchange_rate) === rate);
  return lines.every(same) ? (lines as T[]) : lines.map((l) => (same(l) ? l : { ...l, currency, exchange_rate: rate }));
}

/** The lines as if their currency were the base, so the AZN totals code adds them up in the document currency. */
export function inDocumentCurrency<T extends CurrencyLine>(lines: readonly T[]): T[] {
  return lines.map((l) => ({ ...l, currency: BASE_CURRENCY, exchange_rate: 1 }));
}

/** An AZN amount in the document currency: two decimals, four below 1. */
export function fromAzn(azn: number, rate: number | null | undefined): number {
  const value = num(azn) / (rate && rate > 0 ? rate : 1);
  return round(value, Math.abs(value) >= 1 ? 2 : 4);
}

/** A total in the document currency, in cents. */
export function totalFromAzn(azn: number, rate: number | null | undefined): number {
  return round(num(azn) / (rate && rate > 0 ? rate : 1), 2);
}

/** One line's price (and fixed discount) times a factor, for a changed document currency. */
export function convertLinePrice<T extends PricedLine>(line: T, factor: number, change: { from: string; to: string }): T {
  const fixed = line.discount_type === "fixed";
  if (change.to === BASE_CURRENCY && line.azn_before && line.azn_before.to_price === line.unit_price && line.azn_before.to_discount === line.discount_percent) {
    const { unit_price, discount_percent, vat_in } = line.azn_before;
    return { ...line, unit_price, discount_percent, vat_in, azn_before: null } as T;
  }
  const mark = line.vat_in ?? null;
  const price = num(line.unit_price);
  const disc = fixed ? num(line.discount_percent) : 0;
  const entered = mark && mark.net === price && mark.entered !== null ? fromAzn(mark.entered * factor, 1) : null;
  const discEntered = mark && mark.disc === disc && mark.discEntered !== null ? round(mark.discEntered * factor, 2) : null;
  const nextPrice = entered !== null && mark ? netPriceOfVat(entered, mark.rate) : mark ? round(price * factor, 4) : fromAzn(price * factor, 1);
  const nextDisc = discEntered !== null && mark ? netOfVat(discEntered, mark.rate) : round(disc * factor, 2);
  const next = {
    ...line,
    unit_price: nextPrice,
    ...(fixed ? { discount_percent: nextDisc } : {}),
    ...(mark ? { vat_in: { ...mark, net: nextPrice, entered, disc: nextDisc, discEntered } } : {}),
    azn_before:
      change.from === BASE_CURRENCY
        ? {
            unit_price: line.unit_price,
            discount_percent: line.discount_percent,
            vat_in: line.vat_in,
            to_price: nextPrice,
            to_discount: fixed ? nextDisc : line.discount_percent,
          }
        : null,
  };
  return next as T;
}

/** What a printed or exported invoice needs: the document currency and how its AZN amounts convert. */
export function documentCurrency(doc: { currency?: string | null; exchange_rate?: number | null }): { currency: string; rate: number; foreign: boolean } {
  const currency = doc.currency?.trim().toUpperCase() || BASE_CURRENCY;
  const rate = num(doc.exchange_rate);
  if (currency === BASE_CURRENCY || !(rate > 0)) return { currency: BASE_CURRENCY, rate: 1, foreign: false };
  return { currency, rate, foreign: true };
}

/** A saved invoice's total in its currency: the stored one, else the AZN total at the rate. Null for AZN. */
export function documentTotalFc(doc: { currency?: string | null; exchange_rate?: number | null; total_fc?: number | null }, totalAzn: number): number | null {
  const { rate, foreign } = documentCurrency(doc);
  if (!foreign) return null;
  return doc.total_fc != null && num(doc.total_fc) !== 0 ? num(doc.total_fc) : totalFromAzn(totalAzn, rate);
}

/** "1 200.00 USD" for a foreign-currency invoice, null for an AZN one. */
export function documentTotalText(
  doc: { currency?: string | null; exchange_rate?: number | null; total_fc?: number | null },
  totalAzn: number,
  format: (value: number) => string = (value) => value.toFixed(2)
): string | null {
  const total = documentTotalFc(doc, totalAzn);
  return total === null ? null : `${format(total)} ${documentCurrency(doc).currency}`;
}

/** CUR-6: the currency fields a document's row saves with its AZN total. */
export interface DocumentAmount {
  currency: string;
  exchange_rate: number;
  total_fc: number | null;
}

/** An amount typed in the document currency, as it is saved: the AZN total and the currency fields. */
export function savedAmount(amount: number, doc: { active: boolean; currency: string; rate: number | null }): { azn: number } & DocumentAmount {
  if (!doc.active || !doc.rate) return { azn: amount, currency: BASE_CURRENCY, exchange_rate: 1, total_fc: null };
  return { azn: fcToAzn(amount, doc.rate), currency: doc.currency, exchange_rate: doc.rate, total_fc: amount };
}

/** A quotation line whose catalogue cost was converted: back in AZN it gets exactly the cost it had. */
export interface CostLine {
  cost_price: number;
  azn_cost?: { cost: number; converted: number } | null;
}

/** CUR-6: a quotation line's cost in a changed document currency; its prices follow from the cost. */
export function convertLineCost<T extends CostLine>(line: T, factor: number, change: { from: string; to: string }): T {
  if (change.to === BASE_CURRENCY && line.azn_cost && line.azn_cost.converted === line.cost_price) {
    return { ...line, cost_price: line.azn_cost.cost, azn_cost: null };
  }
  const converted = fromAzn(line.cost_price * factor, 1);
  return { ...line, cost_price: converted, azn_cost: change.from === BASE_CURRENCY ? { cost: line.cost_price, converted } : null };
}
