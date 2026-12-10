/**
 * Currencies and exchange rates (CUR-1). Pure: no React, no Supabase (tests/currency.test.mjs).
 *
 * A rate is AZN per ONE unit (exchange_rates.rate_to_azn). Small currencies are shown and typed per a
 * larger number of units (100 RUB, 1 000 000 IRR), so nobody has to read 0.0000012.
 */
import type { CbarBulletin } from "../imports/cbar";

export const BASE_CURRENCY = "AZN";
export const SYSTEM_CURRENCIES = ["AZN", "USD", "EUR", "TRY", "RUB", "IRR"] as const;
export type SystemCurrency = (typeof SYSTEM_CURRENCIES)[number];
/** The currencies that have a rate (all but the base). */
export const RATE_CURRENCIES: readonly SystemCurrency[] = SYSTEM_CURRENCIES.filter((c) => c !== BASE_CURRENCY);
/** In the central bank's bulletin. The rial is not, so its rate is typed by hand. */
export const CBAR_CURRENCIES: readonly SystemCurrency[] = ["USD", "EUR", "TRY", "RUB"];

export type RateSource = "cbar" | "manual";

export interface RateRow {
  currency_code: string;
  /** yyyy-mm-dd */
  rate_date: string;
  rate_to_azn: number;
  source: RateSource;
}

export function isSystemCurrency(value: unknown): value is SystemCurrency {
  return typeof value === "string" && (SYSTEM_CURRENCIES as readonly string[]).includes(value);
}

/** How many units of a currency its rate is shown and typed for. */
export function quoteUnits(currency: string): number {
  return currency === "IRR" ? 1_000_000 : currency === "RUB" ? 100 : 1;
}

/** A rate as it is shown: AZN for quoteUnits(currency) units. */
export function quotedRate(currency: string, rate: number): number {
  return Number((rate * quoteUnits(currency)).toPrecision(12));
}

/** A typed rate ("2,0625" for 100 RUB) as AZN per one unit; null when it is not a positive number. */
export function parseQuotedRate(currency: string, text: string): number | null {
  const clean = text.replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  const rate = Number((Number(clean) / quoteUnits(currency)).toFixed(12));
  return rate > 0 && Number.isFinite(rate) ? rate : null;
}

/** The rate valid on a date: the latest day on or before it; on one day the manual rate wins over cbar. */
export function pickRate<R extends RateRow>(rows: readonly R[], currency: string, date: string): R | null {
  let best: R | null = null;
  for (const r of rows) {
    if (r.currency_code !== currency || r.rate_date > date || !(r.rate_to_azn > 0)) continue;
    if (!best || r.rate_date > best.rate_date || (r.rate_date === best.rate_date && r.source === "manual")) best = r;
  }
  return best;
}

/** An amount in AZN; null when the currency has no rate (zero needs none). */
export function toAzn(amount: number, rate: number | null | undefined): number | null {
  if (!amount) return 0;
  return rate && rate > 0 ? Math.round(amount * rate * 100) / 100 : null;
}

/** The exchange_rates rows of a bulletin, for the system's currencies. */
export function bulletinRows(bulletin: CbarBulletin): RateRow[] {
  return RATE_CURRENCIES.flatMap((c) => {
    const rate = bulletin.rates[c] ?? 0;
    return rate > 0 ? [{ currency_code: c, rate_date: bulletin.date, rate_to_azn: rate, source: "cbar" as const }] : [];
  });
}

/** Why a typed rate cannot be saved (an i18n key), or null. */
export function rateProblem(input: { currency: unknown; date: unknown; rate: unknown }, today: string): string | null {
  if (!isSystemCurrency(input.currency) || input.currency === BASE_CURRENCY) return "currency.errors.currency";
  if (typeof input.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(input.date))) return "currency.errors.date";
  if (input.date > today) return "currency.errors.future";
  if (typeof input.rate !== "number" || !Number.isFinite(input.rate) || input.rate < 1e-10 || input.rate > 1e6) return "currency.errors.rate";
  return null;
}

/** An account's currency; a row read before the migration has none and is AZN. */
export function accountCurrency(row: object | null | undefined): string {
  const code = (row as { currency_code?: unknown } | null | undefined)?.currency_code;
  return typeof code === "string" && code ? code : BASE_CURRENCY;
}

/** Only payments, transfers and opening balances take these accounts (CUR-2); other documents offer AZN ones. */
export function isForeignAccount(row: object | null | undefined): boolean {
  return accountCurrency(row) !== BASE_CURRENCY;
}

export function payableAccounts<R extends object>(rows: readonly R[] | null | undefined): R[] {
  return (rows ?? []).filter((r) => !isForeignAccount(r));
}
