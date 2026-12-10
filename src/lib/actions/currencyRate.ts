"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { rateOn, ratesOn } from "@/lib/currency/server";
import { isSystemCurrency } from "@/lib/currency/rates";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";
import { getServerAuthContext } from "@/lib/supabaseServer";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";

async function allowed(): Promise<boolean> {
  if (!isMultiCurrencyEnabled()) return false;
  const { user, profile } = await getServerAuthContext();
  return Boolean(user) && profile?.is_active !== false;
}

/**
 * CUR-2: AZN per one unit of a currency on a day, for the payment and transfer forms (anyone signed in: whoever
 * records a payment may not see the exchange rates page). Null when there is no rate.
 */
export async function exchangeRateAction(currency: string, date: string): Promise<number | null> {
  try {
    if (!(await allowed()) || !isSystemCurrency(currency) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const db = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    return (await rateOn(db, currency, date))?.rate ?? null;
  } catch (err) {
    console.warn(`[currency] rate: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** The rate of every currency on a day. */
export async function exchangeRatesAction(date: string): Promise<Record<string, number>> {
  try {
    if (!(await allowed()) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return {};
    const db = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    return Object.fromEntries([...(await ratesOn(db, date))].map(([c, r]) => [c, r.rate]));
  } catch (err) {
    console.warn(`[currency] rates: ${err instanceof Error ? err.message : String(err)}`);
    return {};
  }
}
