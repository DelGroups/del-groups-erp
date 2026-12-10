/**
 * Amounts on foreign-currency accounts (CUR-2). Pure (tests/currencyPayments.test.mjs). The database
 * checks the same rules (supabase/migrations/20261231180000_currency_payments.sql).
 */
import { BASE_CURRENCY, quotedRate, quoteUnits } from "./rates";

const cents = (n: number) => Math.round((n + Number.EPSILON * Math.sign(n)) * 100) / 100;

/** How far an AZN amount may be from amount x rate: the rounding of the foreign amount to its cents. */
export function fcTolerance(rate: number): number {
  return 0.01 + 0.005 * rate;
}

/**
 * The AZN of a foreign amount. `target`, when given, is the AZN to close (a debt): 58.82 USD at 1.70 is
 * 99.99 AZN but pays a 100.00 debt in full, because no other cents of dollars come closer.
 */
export function fcToAzn(amountFc: number | null | undefined, rate: number | null | undefined, target?: number | null): number {
  if (!amountFc || !rate || !(amountFc > 0) || !(rate > 0)) return 0;
  const azn = cents(amountFc * rate);
  if (target != null && target > 0 && Math.abs(target - amountFc * rate) <= fcTolerance(rate) - 1e-9) return cents(target);
  return azn;
}

/** The foreign amount nearest to an AZN amount. */
export function aznToFc(azn: number, rate: number | null | undefined): number | null {
  return rate && rate > 0 ? cents(azn / rate) : null;
}

/** A quoted rate (per 1, 100 or 1 000 000 units) as AZN per one unit. */
export function rateFromQuote(currency: string, quoted: number | null): number | null {
  if (quoted === null || !(quoted > 0)) return null;
  return Number((quoted / quoteUnits(currency)).toFixed(12));
}

export interface TransferSide {
  currency: string;
  amount: number;
  /** AZN per unit on the transfer's day; null when there is none. AZN needs none. */
  rate: number | null;
}

export interface TransferFx {
  /** Units of the target currency for one unit of the source (or the other way round when that is below 1). */
  quote: { base: string; units: number; value: number; other: string } | null;
  aznOut: number | null;
  aznIn: number | null;
  /** AZN in minus AZN out: above zero a gain, below a loss; null when a rate is missing. */
  difference: number | null;
}

/**
 * A transfer between two currencies: the rate the two amounts give, the AZN value of both sides and the
 * difference. The AZN side is worth itself, a foreign side the rate of the day; without a rate the AZN
 * on the other side gives it (no difference then).
 */
export function transferFx(from: TransferSide, to: TransferSide): TransferFx {
  if (!(from.amount > 0) || !(to.amount > 0)) return { quote: null, aznOut: null, aznIn: null, difference: null };
  const rf = from.currency === BASE_CURRENCY ? 1 : (from.rate ?? (to.currency === BASE_CURRENCY ? to.amount / from.amount : null));
  const rt = to.currency === BASE_CURRENCY ? 1 : (to.rate ?? (from.currency === BASE_CURRENCY ? from.amount / to.amount : null));
  const aznOut = rf === null ? null : cents(from.amount * rf);
  const aznIn = rt === null ? null : cents(to.amount * rt);
  // Shown as "1 USD = 1.65 AZN": the foreign (or the dearer) currency is the base.
  const baseIsFrom = to.currency === BASE_CURRENCY || (from.currency !== BASE_CURRENCY && to.amount >= from.amount);
  const [base, other] = baseIsFrom ? [from, to] : [to, from];
  return {
    quote: { base: base.currency, units: quoteUnits(base.currency), value: quotedRate(base.currency, other.amount / base.amount), other: other.currency },
    aznOut,
    aznIn,
    difference: aznOut === null || aznIn === null ? null : cents(aznIn - aznOut),
  };
}

/** What arrives at the day's rates; null when a rate is missing. */
export function transferAmountIn(amount: number, from: Omit<TransferSide, "amount">, to: Omit<TransferSide, "amount">): number | null {
  const rf = from.currency === BASE_CURRENCY ? 1 : from.rate;
  const rt = to.currency === BASE_CURRENCY ? 1 : to.rate;
  if (!(amount > 0)) return null;
  if (from.currency === to.currency) return amount;
  return rf && rt ? cents((amount * rf) / rt) : null;
}

export interface StatementRow {
  id: string;
  date: string;
  category: string;
  description: string;
  /** Signed, in the account's currency. */
  amount: number;
  /** AZN per unit; null on an AZN account. */
  rate: number | null;
  /** Signed, in AZN. */
  azn: number;
  /** After this row, in the account's currency and in AZN. */
  balance: number;
  balanceAzn: number;
  /** CUR-3: a revaluation: only the AZN value changed. */
  revaluation?: boolean;
}

/** A revaluation of the account (currency_revaluation_lines). */
export interface StatementRevaluation {
  id: string;
  reval_date: string;
  difference: number;
  rate: number | null;
}

/** An account's movements, newest first, with the running balance in its own currency and in AZN. */
export function accountStatement(movements: readonly Record<string, unknown>[], currency: string, revaluations: readonly StatementRevaluation[] = []): StatementRow[] {
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const day = (r: Record<string, unknown>) => String(r.transaction_date ?? r.created_at ?? "");
  // A revaluation is of the end of its day.
  const extra = revaluations.map((v) => ({ id: v.id, transaction_date: `${v.reval_date}T23:59:59+04:00`, type: "Mədaxil", amount: v.difference, amount_fc: 0, rate: v.rate, revaluation: true }));
  const sorted = ([...movements, ...extra] as Record<string, unknown>[]).sort((a, b) => Date.parse(day(a)) - Date.parse(day(b)) || String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
  let balance = 0;
  let balanceAzn = 0;
  return sorted
    .map((r) => {
      const sign = r.type === "Mədaxil" ? 1 : -1;
      const azn = sign * num(r.amount);
      const amount = currency === BASE_CURRENCY ? azn : sign * num(r.amount_fc);
      balance = cents(balance + amount);
      balanceAzn = cents(balanceAzn + azn);
      return {
        id: String(r.id),
        date: day(r),
        category: String(r.category ?? ""),
        description: String(r.description || r.notes || ""),
        amount,
        rate: currency === BASE_CURRENCY ? null : num(r.rate) || null,
        azn,
        balance,
        balanceAzn,
        ...(r.revaluation ? { revaluation: true } : {}),
      };
    })
    .reverse();
}
