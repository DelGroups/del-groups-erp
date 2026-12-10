"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ActionAuthError, actionAuthError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { resolveEffectiveAccess } from "@/lib/auth/permissionMatrix";
import { isValidUuid } from "@/lib/auth/validate";
import { rateProblem, SYSTEM_CURRENCIES, type RateRow } from "@/lib/currency/rates";
import { fetchCbarRates, ratesOn, type RateOn } from "@/lib/currency/server";
import { bakuToday } from "@/lib/documents/dateChange";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";

/**
 * CUR-1: the exchange rates page. Finance managers read and type rates; only admins fetch the official
 * ones by hand. The rows are read and written with the admin client after the permission check (the RLS
 * of exchange_rates knows only the imports permissions).
 */
export type RatesResult<T> = { success: true; data: T } | { success: false; error: string };

export interface ExchangeRateRow extends RateRow {
  id: string;
}

export interface ExchangeRatesData {
  today: RateOn[];
  rows: ExchangeRateRow[];
}

async function guard() {
  if (!isMultiCurrencyEnabled()) throw new ActionAuthError("currency.errors.disabled");
  return requirePermissionAction("can_manage_finance", { module: "accounting" });
}

async function db(): Promise<SupabaseClient> {
  return (await createSupabaseAdminClient()) as unknown as SupabaseClient;
}

function fail(err: unknown, key: string): { success: false; error: string } {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  console.warn(`[currency] ${err instanceof Error ? err.message : String(err)}`);
  return { success: false, error: key };
}

async function audit(client: SupabaseClient, userId: string, action: "CREATE" | "UPDATE" | "DELETE", before: unknown, after: unknown) {
  const { error } = await client.from("audit_logs").insert({
    user_id: userId,
    action,
    module: "FINANCE",
    table_name: "exchange_rates",
    old_values_json: before,
    new_values_json: after,
  });
  if (error) console.warn(`[currency] audit: ${error.message}`);
}

export async function loadExchangeRatesAction(): Promise<RatesResult<ExchangeRatesData>> {
  try {
    await guard();
    const client = await db();
    const [today, list] = await Promise.all([
      ratesOn(client, bakuToday()),
      client
        .from("exchange_rates")
        .select("id, currency_code, rate_date, rate_to_azn, source")
        .in("currency_code", [...SYSTEM_CURRENCIES])
        .order("rate_date", { ascending: false })
        .limit(1000),
    ]);
    if (list.error) throw new Error(list.error.message);
    const rows = ((list.data ?? []) as unknown as ExchangeRateRow[]).map((r) => ({ ...r, rate_to_azn: Number(r.rate_to_azn) }));
    return { success: true, data: { today: [...today.values()], rows } };
  } catch (err) {
    return fail(err, "currency.errors.notLoaded");
  }
}

/** A typed rate of a day; saving the same day again corrects it. */
export async function saveManualRateAction(input: { currency: string; date: string; rate: number }): Promise<RatesResult<null>> {
  try {
    const { user } = await guard();
    const problem = rateProblem(input, bakuToday());
    if (problem) return { success: false, error: problem };
    const client = await db();
    const key = { currency_code: input.currency, rate_date: input.date, source: "manual" };
    const before = await client.from("exchange_rates").select("rate_to_azn").match(key).maybeSingle();
    if (before.error) throw new Error(before.error.message);
    const row = { ...key, rate_to_azn: input.rate, created_by: user.id };
    const { error } = await client.from("exchange_rates").upsert(row, { onConflict: "currency_code,rate_date,source" });
    if (error) throw new Error(error.message);
    await audit(client, user.id, before.data ? "UPDATE" : "CREATE", before.data ? { ...key, ...before.data } : null, row);
    return { success: true, data: null };
  } catch (err) {
    return fail(err, "currency.errors.notSaved");
  }
}

/** Removes a typed rate (the official one, or the day before, applies again); official rates stay. */
export async function deleteManualRateAction(id: string): Promise<RatesResult<null>> {
  try {
    const { user } = await guard();
    if (!isValidUuid(id)) return { success: false, error: "currency.errors.notSaved" };
    const client = await db();
    const { data, error } = await client.from("exchange_rates").delete().eq("id", id).eq("source", "manual").select("currency_code, rate_date, rate_to_azn, source");
    if (error) throw new Error(error.message);
    if (!data?.length) return { success: false, error: "currency.errors.notSaved" };
    await audit(client, user.id, "DELETE", data[0], null);
    return { success: true, data: null };
  } catch (err) {
    return fail(err, "currency.errors.notSaved");
  }
}

/** The "Fetch now" button: today's official bulletin, admins only. */
export async function fetchRatesNowAction(): Promise<RatesResult<{ date: string; saved: string[] }>> {
  try {
    const { profile } = await guard();
    if (!resolveEffectiveAccess(profile).isAdmin) throw await actionAuthError("forbidden");
    const result = await fetchCbarRates(await db(), bakuToday());
    return result.ok ? { success: true, data: { date: result.date, saved: result.saved } } : { success: false, error: result.error };
  } catch (err) {
    return fail(err, "currency.errors.cbarDown");
  }
}
