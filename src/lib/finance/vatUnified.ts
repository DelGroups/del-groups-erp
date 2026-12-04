/**
 * VAT-U1 (VAT_UNIFIED): one VAT model for sales invoices, no "official / unofficial" invoice.
 *
 * Every line carries VAT at the company rate (18%) unless a user with can_change_vat sets it to 0 with a
 * reason; a legal-entity buyer always has VAT. Prices are entered with VAT included (company default), so
 * 63 AZN is 53.39 net + 9.61 VAT. This mirrors _vat_unified_sale_apply in
 * supabase/migrations/20261220100000_vat_unified_sales.sql, which recomputes the header on save: keep both
 * in step.
 */

export interface VatUnifiedLine {
  quantity: number | string | null | undefined;
  unit_price: number | string | null | undefined;
  discount_percent?: number | string | null;
  discount_type?: string | null;
  vat_rate?: number | string | null;
  currency?: string | null;
  exchange_rate?: number | string | null;
}

export interface VatUnifiedTotals {
  /** Σ qty × price in AZN, before discounts (sales.subtotal). */
  subtotal: number;
  /** Line discounts + the global discount (sales.discount_total). */
  discount_total: number;
  /** Σ VAT of the lines, delivery and extras (sales.vat_total). */
  vat_total: number;
  /** total − VAT (sales.subtotal_amount). */
  net_total: number;
  /** What the buyer pays (sales.total_amount). */
  total: number;
  /** Highest line rate (sales.vat_rate); delivery and extras carry VAT at it. */
  top_rate: number;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function roundMoney(value: number): number {
  return Math.round((value + Math.sign(value) * Number.EPSILON) * 100) / 100;
}

/** VAT inside (inclusive) or on top of an amount at rate %, in cents. */
export function vatOf(amount: number, rate: number, inclusive: boolean): number {
  if (!(rate > 0) || !(amount > 0)) return 0;
  return roundMoney(inclusive ? (amount * rate) / (100 + rate) : (amount * rate) / 100);
}

function lineAmounts(line: VatUnifiedLine) {
  const qty = num(line.quantity);
  const price = num(line.unit_price);
  const disc = num(line.discount_percent);
  const gross = qty * price;
  const discount = line.discount_type === "fixed" ? Math.min(disc, Math.max(gross, 0)) : (gross * disc) / 100;
  const mult = !line.currency || line.currency === "AZN" ? 1 : num(line.exchange_rate) || 1;
  return { gross: gross * mult, discount: discount * mult, rate: num(line.vat_rate) };
}

/**
 * The invoice totals under VAT-U1. globalDiscount: the invoice-level discount on top of the line
 * discounts; extras: paid delivery + additional expenses charged to the buyer. extrasVat: false for
 * purchases, where the additional expenses carry no VAT (_vat_unified_purchase_apply, VAT-U2).
 */
export function calcVatUnifiedTotals(
  lines: readonly VatUnifiedLine[],
  options: { globalDiscount?: number; extras?: number; inclusive?: boolean; extrasVat?: boolean } = {}
): VatUnifiedTotals {
  const inclusive = options.inclusive !== false;
  const amounts = lines.map(lineAmounts);
  const subtotal = amounts.reduce((s, a) => s + a.gross, 0);
  const lineDiscount = amounts.reduce((s, a) => s + a.discount, 0);
  const net = subtotal - lineDiscount;
  const global = Math.min(Math.max(num(options.globalDiscount), 0), Math.max(net, 0));
  const extras = num(options.extras);
  const topRate = amounts.reduce((m, a) => Math.max(m, a.rate), 0);

  let vat = 0;
  for (const a of amounts) {
    if (a.rate === 0) continue;
    let base = a.gross - a.discount;
    if (net > 0) base *= 1 - global / net;
    vat += vatOf(base, a.rate, inclusive);
  }
  // Purchases (VAT-U2): additional expenses carry no VAT and are added to the total as they are.
  vat = roundMoney(vat + (options.extrasVat === false ? 0 : vatOf(extras, topRate, inclusive)));

  let total = roundMoney(subtotal - lineDiscount - global + extras);
  if (!inclusive) total = roundMoney(total + vat);

  return {
    subtotal: roundMoney(subtotal),
    discount_total: roundMoney(lineDiscount + global),
    vat_total: vat,
    net_total: roundMoney(total - vat),
    total,
    top_rate: topRate,
  };
}

/** True when a line with a product carries less VAT than the company rate (needs a reason). */
export function hasReducedVat(lines: readonly (VatUnifiedLine & { product_id?: string | null })[], companyRate: number): boolean {
  return companyRate > 0 && lines.some((l) => Boolean(l.product_id) && num(l.vat_rate) < companyRate);
}

export type VatUnifiedProblem = "vat_required_legal" | "vat_change_forbidden" | "vat_reason_required" | null;

/** What the server would refuse about lowered VAT, checked before saving. */
export function vatUnifiedProblem(input: {
  reduced: boolean;
  legalBuyer: boolean;
  canChangeVat: boolean;
  reason: string | null | undefined;
}): VatUnifiedProblem {
  if (!input.reduced) return null;
  if (input.legalBuyer) return "vat_required_legal";
  if (!input.canChangeVat) return "vat_change_forbidden";
  if (!input.reason?.trim()) return "vat_reason_required";
  return null;
}

/**
 * VAT-U5: one VAT rate per invoice. The rate typed in the totals box, as a number 0–100 with at most two
 * decimals, or null when the text is not one (the box then keeps its previous rate). Accepts "18", "8,5", "18%".
 */
export function parseInvoiceVatRate(text: string | number | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  const cleaned = String(text).replace(/%/g, "").replace(",", ".").trim();
  if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Math.round(Number(cleaned) * 100) / 100;
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

/** VAT-U5: every line takes the invoice rate (the server writes it to each line on save as well). */
export function withInvoiceVatRate<T extends VatUnifiedLine>(lines: readonly T[], rate: number): T[] {
  return lines.map((l) => ({ ...l, vat_rate: rate }));
}

/**
 * VAT-U5: the invoice rate of a saved invoice. Invoices saved before VAT-U5 may have different line rates:
 * the header rate (sales.vat_rate / purchases.vat_rate) wins, then the highest product-line rate; a
 * document with a VAT reason (or a header at 0) and only zero lines is at 0; otherwise null (the company rate).
 */
export function savedInvoiceVatRate(input: {
  headerRate?: number | string | null;
  lineRates: readonly (number | string | null | undefined)[];
  reason?: string | null;
}): number | null {
  const lines = input.lineRates.filter((r) => r !== null && r !== undefined && r !== "").map(num);
  const header = input.headerRate === null || input.headerRate === undefined || input.headerRate === "" ? null : num(input.headerRate);
  if (header !== null && header > 0) return header;
  const top = lines.reduce((m, r) => Math.max(m, r), 0);
  if (top > 0) return top;
  if (lines.length > 0 && (input.reason?.trim() || header === 0)) return 0;
  return null;
}

/** VAT-U5: whether prices of a saved invoice include VAT, from its vat_mode; null falls back to the default. */
export function savedPricesIncludeVat(vatMode: string | null | undefined): boolean | null {
  if (vatMode === "inclusive") return true;
  if (vatMode === "exclusive") return false;
  return null;
}
