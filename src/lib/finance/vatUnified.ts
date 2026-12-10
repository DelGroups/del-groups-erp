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

// ─── VAT-INCL-1: "prices include VAT" turns the line prices into net prices ─────────────────────

/**
 * What the form remembers of a line while "prices include VAT" is on. The line itself then carries net
 * amounts (unit_price, and discount_percent when the discount is fixed), so the lines add up to the net sum.
 */
export interface VatInMark {
  /** The net unit price on the line. */
  net: number;
  /** The price it came from, VAT included; null when the net price was typed. */
  entered: number | null;
  /** The net fixed discount on the line (0 for a percent). */
  disc: number;
  /** The fixed discount it came from, VAT included; null when none or typed net. */
  discEntered: number | null;
  /** The VAT rate the net amounts were taken at. */
  rate: number;
}

interface VatInLine extends VatUnifiedLine {
  vat_in?: VatInMark | null;
}

/**
 * Rounded half up the way the database's ROUND does it: a product that only misses the half in binary
 * (25 × 8.4746 = 211.865) goes up too.
 */
function roundAt(value: number, decimals: number): number {
  const scale = 10 ** decimals;
  return Math.round(Number((value * scale).toFixed(4))) / scale;
}

/** A net line total in cents. */
export function roundLineTotal(value: number): number {
  return roundAt(value, 2);
}

/** A fixed discount without its VAT, in cents. */
export function netOfVat(withVat: number, rate: number): number {
  return rate > 0 ? roundAt(withVat / (1 + rate / 100), 2) : withVat;
}

/** A unit price without its VAT, with 4 decimals (Del: large quantities must not move the VAT). */
export function netPriceOfVat(withVat: number, rate: number): number {
  return rate > 0 ? roundAt(withVat / (1 + rate / 100), 4) : withVat;
}

/**
 * One line with "prices include VAT" on: a price not yet taken apart becomes net, a price replaced since
 * (another product, price type) is taken apart again, and a new rate starts from the entered price. Returns
 * the same object when nothing changes, so it can run on every render.
 */
export function settleVatInLine<T extends VatInLine>(line: T, rate: number): T {
  const price = num(line.unit_price);
  const fixed = line.discount_type === "fixed";
  const disc = fixed ? num(line.discount_percent) : 0;
  const mark = line.vat_in ?? null;
  if (!mark && price === 0 && disc === 0) return line;
  if (mark && mark.net === price && mark.disc === disc && mark.rate === rate) return line;
  const entered = mark && mark.net === price ? mark.entered : price;
  const discEntered = !fixed ? null : !mark ? disc : mark.disc === disc ? mark.discEntered : null;
  const net = entered === null ? price : netPriceOfVat(entered, rate);
  const netDisc = discEntered === null ? disc : netOfVat(discEntered, rate);
  return {
    ...line,
    unit_price: net,
    ...(fixed ? { discount_percent: netDisc } : {}),
    vat_in: { net, entered, disc: netDisc, discEntered, rate },
  };
}

/** One line with the switch off again: the entered price and discount come back; a typed net price stays. */
export function unsettleVatInLine<T extends VatInLine>(line: T): T {
  const mark = line.vat_in;
  if (!mark) return line;
  const next: T = { ...line, vat_in: undefined };
  if (mark.entered !== null && num(line.unit_price) === mark.net) next.unit_price = mark.entered;
  if (line.discount_type === "fixed" && mark.discEntered !== null && num(line.discount_percent) === mark.disc) {
    next.discount_percent = mark.discEntered;
  }
  return next;
}

/** The lines for the switch: net prices (on) or entered prices (off), totals redone. Same array when unchanged. */
export function linesForVatSwitch<T extends VatInLine>(
  lines: readonly T[],
  on: boolean,
  rate: number,
  withTotal: (line: T) => T
): T[] {
  let changed = false;
  const next = lines.map((line) => {
    const row = on ? settleVatInLine(line, rate) : unsettleVatInLine(line);
    if (row === line) return line;
    changed = true;
    return withTotal(row);
  });
  return changed ? next : (lines as T[]);
}

/** A price typed while the switch is on is the new net price; the entered one is forgotten. */
export function typedNetPricePatch<T extends VatInLine>(line: T, patch: Partial<T>, rate: number): Partial<T> {
  if (patch.unit_price === undefined || num(patch.unit_price) === num(line.unit_price)) return patch;
  const fixed = line.discount_type === "fixed";
  return {
    ...patch,
    vat_in: {
      net: num(patch.unit_price),
      entered: null,
      disc: line.vat_in?.disc ?? (fixed ? num(line.discount_percent) : 0),
      discEntered: line.vat_in?.discEntered ?? null,
      rate,
    },
  };
}

/**
 * The invoice totals with "prices include VAT" on. The lines are net; the total is what the entered prices
 * come to (discounts and extras as always), and VAT is the rest after the net line totals (in cents), so
 * rounding never moves the total. A line whose net price was typed counts with VAT on top. Delivery and extras keep their VAT inside.
 * Mirrors the vat_inclusive branch of 20261231160000_vat_inclusive_lines.sql.
 */
export function calcVatInclusiveTotals(
  lines: readonly VatInLine[],
  options: {
    globalDiscount?: number;
    /** The same discount with VAT, from the lines' sum with VAT. */
    globalDiscountWithVat?: (linesWithVat: number) => number;
    extras?: number;
    extrasVat?: boolean;
  } = {}
): VatUnifiedTotals {
  let subtotal = 0;
  let lineDiscount = 0;
  let withVat = 0;
  let topRate = 0;
  for (const line of lines) {
    const { gross, discount, rate } = lineAmounts(line);
    const factor = 1 + rate / 100;
    const mark = line.vat_in;
    const full = lineAmounts({
      ...line,
      unit_price: mark?.entered ?? num(line.unit_price) * factor,
      discount_percent:
        line.discount_type === "fixed" ? (mark?.discEntered ?? num(line.discount_percent) * factor) : line.discount_percent,
    });
    const lineGross = roundLineTotal(gross);
    subtotal += lineGross;
    lineDiscount += lineGross - roundLineTotal(gross - discount);
    withVat += full.gross - full.discount;
    topRate = Math.max(topRate, rate);
  }
  const net = subtotal - lineDiscount;
  const global = roundLineTotal(Math.min(Math.max(num(options.globalDiscount), 0), Math.max(net, 0)));
  const globalWithVat = Math.min(Math.max(num(options.globalDiscountWithVat?.(withVat)), 0), Math.max(withVat, 0));
  const extras = num(options.extras);
  const extrasVat = options.extrasVat === false ? 0 : vatOf(extras, topRate, true);
  const total = roundMoney(withVat - globalWithVat + extras);
  const vat = topRate > 0 ? Math.max(roundMoney(total - roundMoney(net - global + extras) + extrasVat), 0) : 0;
  return {
    subtotal: roundMoney(subtotal),
    discount_total: roundMoney(lineDiscount + global),
    vat_total: vat,
    net_total: roundMoney(total - vat),
    total,
    top_rate: topRate,
  };
}

/** Header vat_inclusive (sales / purchases): the exact total and the entered prices, for reopening the invoice. */
export type SavedVatInclusive = {
  total: number;
  lines: { product_id: string; price: number; disc: number; entered: number | null; disc_entered: number | null; rate: number }[];
};

export function vatInclusiveForSave(
  lines: readonly (VatInLine & { product_id?: string | null })[],
  total: number
): SavedVatInclusive {
  return {
    total,
    lines: lines.flatMap((l) =>
      l.vat_in && l.product_id
        ? [{ product_id: l.product_id, price: l.vat_in.net, disc: l.vat_in.disc, entered: l.vat_in.entered, disc_entered: l.vat_in.discEntered, rate: l.vat_in.rate }]
        : []
    ),
  };
}

/**
 * The lines of a saved invoice with what vat_inclusive remembers about them (matched by product and net
 * price). A line it does not know keeps its saved price as net. Unchanged when the invoice has none.
 */
export function linesFromSavedVatInclusive<T extends VatInLine & { product_id?: string | null }>(
  lines: readonly T[],
  saved: unknown,
  rate: number
): T[] {
  const list = (saved as SavedVatInclusive | null | undefined)?.lines;
  if (!saved || typeof saved !== "object" || !Array.isArray(list)) return lines as T[];
  const pool = [...list];
  return lines.map((line) => {
    const price = num(line.unit_price);
    const disc = line.discount_type === "fixed" ? num(line.discount_percent) : 0;
    const at = pool.findIndex((s) => s.product_id === line.product_id && num(s.price) === price && num(s.disc) === disc);
    const found = at >= 0 ? pool.splice(at, 1)[0] : null;
    return {
      ...line,
      vat_in: {
        net: price,
        entered: found?.entered ?? null,
        disc,
        discEntered: found?.disc_entered ?? null,
        rate: found ? num(found.rate) : rate,
      },
    };
  });
}
