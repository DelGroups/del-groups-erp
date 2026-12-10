import { type NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { currencyCronAuthorized } from "@/lib/currency/cron";
import { previousMonthEnd } from "@/lib/currency/revaluation";
import { bakuToday } from "@/lib/documents/dateChange";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The monthly revaluation (CUR-3), called by .github/workflows/currency-revaluation.yml with
 * "Authorization: Bearer <CURRENCY_CRON_SECRET>": the last day of the month before. A wrong or missing
 * secret is a 401 before anything is read; with MULTI_CURRENCY off the route does not exist (404). Running
 * it twice posts nothing more; a closed month is refused (409).
 */
export async function POST(request: NextRequest) {
  if (!currencyCronAuthorized(request.headers.get("authorization"))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isMultiCurrencyEnabled()) return NextResponse.json({ error: "Currencies are not enabled" }, { status: 404 });
  const date = previousMonthEnd(bakuToday());
  const client = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
  const { data, error } = await client.rpc("revaluation_scheduled", { p_date: date });
  if (error) {
    console.warn(`[revaluation] ${error.message}`);
    const closed = error.message.startsWith("period_closed");
    return NextResponse.json({ ok: false, date, error: closed ? "period_closed" : "failed" }, { status: closed ? 409 : 500 });
  }
  const result = (data ?? {}) as { accounts?: number };
  return NextResponse.json({ ok: true, date, accounts: Number(result.accounts ?? 0) });
}
