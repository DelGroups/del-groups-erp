import type { SupabaseClient } from "@supabase/supabase-js";
import { cbarUrl, parseCbarXml } from "../imports/cbar";
import { BASE_CURRENCY, bulletinRows, pickRate, RATE_CURRENCIES, type RateRow } from "./rates";

/** Server side of the exchange rates (CUR-1). `db` is the admin client: the callers check the permission. */
export type RateDb = Pick<SupabaseClient, "from">;

export interface RateOn {
  currency: string;
  rate: number;
  /** The day the rate is from (on or before the asked day). */
  date: string;
  source: RateRow["source"];
}

/** AZN per one unit of a currency on a day: the latest rate on or before it (manual wins on the same day). */
export async function rateOn(db: RateDb, currency: string, date: string): Promise<RateOn | null> {
  if (currency === BASE_CURRENCY) return { currency, rate: 1, date, source: "manual" };
  // The latest day has at most two rows (cbar and manual).
  const { data, error } = await db
    .from("exchange_rates")
    .select("currency_code, rate_date, rate_to_azn, source")
    .eq("currency_code", currency)
    .lte("rate_date", date)
    .order("rate_date", { ascending: false })
    .limit(2);
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as unknown as RateRow[]).map((r) => ({ ...r, rate_to_azn: Number(r.rate_to_azn) }));
  const best = pickRate(rows, currency, date);
  return best ? { currency, rate: best.rate_to_azn, date: best.rate_date, source: best.source } : null;
}

/** The rate of every currency on a day; a currency with no rate yet is left out. */
export async function ratesOn(db: RateDb, date: string): Promise<Map<string, RateOn>> {
  const all = await Promise.all(RATE_CURRENCIES.map((c) => rateOn(db, c, date)));
  return new Map(all.filter((r): r is RateOn => r !== null).map((r) => [r.currency, r]));
}

export type FetchRatesResult = { ok: true; date: string; saved: string[] } | { ok: false; error: string };

/** Reads the official bulletin of a day and stores it as 'cbar'; manual rates are other rows and stay. */
export async function fetchCbarRates(db: RateDb, date: string): Promise<FetchRatesResult> {
  const url = cbarUrl(date);
  if (!url) return { ok: false, error: "currency.errors.date" };
  let xml: string;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
    if (!response.ok) return { ok: false, error: "currency.errors.cbarDown" };
    xml = await response.text();
  } catch {
    return { ok: false, error: "currency.errors.cbarDown" };
  }
  const bulletin = parseCbarXml(xml);
  const rows = bulletin ? bulletinRows(bulletin) : [];
  if (!bulletin || !rows.length) return { ok: false, error: "currency.errors.cbarEmpty" };
  const { error } = await db.from("exchange_rates").upsert(rows as never, { onConflict: "currency_code,rate_date,source" });
  if (error) {
    console.warn(`[currency] rates not saved: ${error.message}`);
    return { ok: false, error: "currency.errors.notSaved" };
  }
  return { ok: true, date: bulletin.date, saved: rows.map((r) => r.currency_code) };
}
