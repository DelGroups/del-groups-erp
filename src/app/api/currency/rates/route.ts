import { type NextRequest, NextResponse } from "next/server";
import { currencyCronAuthorized } from "@/lib/currency/cron";
import { fetchCbarRates, type RateDb } from "@/lib/currency/server";
import { bakuToday } from "@/lib/documents/dateChange";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The daily exchange rates (CUR-1), called by .github/workflows/currency-rates.yml with
 * "Authorization: Bearer <CURRENCY_CRON_SECRET>". A wrong or missing secret is a 401 before anything is
 * read; with MULTI_CURRENCY off the route does not exist (404). Running it twice stores the same rates.
 */
export async function POST(request: NextRequest) {
  if (!currencyCronAuthorized(request.headers.get("authorization"))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isMultiCurrencyEnabled()) return NextResponse.json({ error: "Currencies are not enabled" }, { status: 404 });
  const result = await fetchCbarRates((await createSupabaseAdminClient()) as unknown as RateDb, bakuToday());
  return NextResponse.json(result, { status: result.ok ? 200 : 502 });
}
