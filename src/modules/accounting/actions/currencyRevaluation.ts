"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { serverT } from "@/i18n/server";
import { ActionAuthError, actionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { resolveEffectiveAccess } from "@/lib/auth/permissionMatrix";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import { previousMonthEnd, revaluationError, revaluationRows, type RevaluationRow } from "@/lib/currency/revaluation";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";
import { bakuToday } from "@/lib/documents/dateChange";
import { fetchProfileDisplayNames, type ProfileNamesClient } from "@/lib/profiles/displayNames";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabaseServer";

/**
 * CUR-3: revaluation of foreign-currency accounts, admins only. The database does the work in one
 * transaction (post_revaluation / cancel_revaluation) and checks the admin, the day and the period again;
 * these run with the user's own session, so it knows who did it.
 */
export type RevaluationResult<T> = { success: true; data: T } | { success: false; error: string };

export interface RevaluationRun {
  id: string;
  date: string;
  status: "posted" | "cancelled";
  gain: number;
  loss: number;
  accounts: string[];
  /** Null: the monthly run. */
  createdByName: string | null;
  cancelReason: string | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

async function guard() {
  if (!isMultiCurrencyEnabled()) throw new ActionAuthError("currency.errors.disabled");
  const { profile } = await requirePermissionAction("can_manage_finance", { module: "accounting" });
  if (!resolveEffectiveAccess(profile).isAdmin) throw await actionAuthError("forbidden");
}

function fail(err: unknown, key: string): { success: false; error: string } {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  console.warn(`[revaluation] ${err instanceof Error ? err.message : String(err)}`);
  return { success: false, error: key };
}

async function rpcError(message: string): Promise<{ success: false; error: string }> {
  return { success: false, error: revaluationError(message) ?? mapRpcError(message, await serverT()) };
}

/** The runs, newest day first; and the day the form starts with. */
export async function loadRevaluationsAction(): Promise<RevaluationResult<{ defaultDate: string; runs: RevaluationRun[] }>> {
  try {
    await guard();
    const client = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    const { data, error } = await client
      .from("currency_revaluations")
      .select("id, reval_date, status, total_gain, total_loss, created_by, cancel_reason, currency_revaluation_lines(accounts(name))")
      .order("reval_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    const ids = [...new Set(rows.map((r) => r.created_by).filter((v): v is string => typeof v === "string"))];
    const names = ids.length > 0 ? await fetchProfileDisplayNames(client as unknown as ProfileNamesClient, ids) : new Map<string, string>();
    const runs = rows.map((r): RevaluationRun => ({
      id: String(r.id),
      date: String(r.reval_date),
      status: r.status === "cancelled" ? "cancelled" : "posted",
      gain: Number(r.total_gain) || 0,
      loss: Number(r.total_loss) || 0,
      accounts: ((r.currency_revaluation_lines ?? []) as { accounts: { name: string } | null }[]).map((l) => l.accounts?.name ?? "").filter(Boolean),
      createdByName: typeof r.created_by === "string" ? (names.get(r.created_by) ?? "—") : null,
      cancelReason: typeof r.cancel_reason === "string" ? r.cancel_reason : null,
    }));
    return { success: true, data: { defaultDate: previousMonthEnd(bakuToday()), runs } };
  } catch (err) {
    return fail(err, "currency.revaluation.errors.notLoaded");
  }
}

export async function previewRevaluationAction(date: string): Promise<RevaluationResult<RevaluationRow[]>> {
  try {
    await guard();
    if (!DAY.test(date)) return { success: false, error: "currency.errors.date" };
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("revaluation_preview", { p_date: date });
    if (error) return await rpcError(error.message);
    return { success: true, data: revaluationRows(data) };
  } catch (err) {
    return fail(err, "currency.revaluation.errors.notLoaded");
  }
}

/** `expected` is the net difference of the preview; the database refuses when it has changed since. */
export async function postRevaluationAction(date: string, expected: number): Promise<RevaluationResult<{ accounts: number }>> {
  try {
    await guard();
    if (!DAY.test(date)) return { success: false, error: "currency.errors.date" };
    if (!Number.isFinite(expected)) return { success: false, error: "currency.revaluation.errors.changed" };
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("post_revaluation", { p_date: date, p_expected: expected });
    if (error) return await rpcError(error.message);
    return { success: true, data: { accounts: Number((data as { accounts?: number } | null)?.accounts ?? 0) } };
  } catch (err) {
    return fail(err, "currency.revaluation.errors.notPosted");
  }
}

export async function cancelRevaluationAction(id: string, reason: string): Promise<RevaluationResult<null>> {
  try {
    await guard();
    if (!isValidUuid(id)) return { success: false, error: "currency.revaluation.errors.notFound" };
    const why = clampString(reason ?? "", 500);
    if (why.length < 3) return { success: false, error: "currency.revaluation.errors.reason" };
    const client = await createSupabaseServerClient();
    const { error } = await client.rpc("cancel_revaluation", { p_id: id, p_reason: why });
    if (error) return await rpcError(error.message);
    return { success: true, data: null };
  } catch (err) {
    return fail(err, "currency.revaluation.errors.notCancelled");
  }
}
