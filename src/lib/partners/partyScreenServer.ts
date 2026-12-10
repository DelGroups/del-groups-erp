// Server code only (the /customers and /suppliers pages import it).
import { redirect } from "next/navigation";
import { isValidUuid } from "@/lib/auth/validate";
import { isPartyScreenEnabled } from "@/lib/features/partyScreen";
import { partyListHref } from "@/lib/partners/partyScreen";
import { createSupabaseServerClient } from "@/lib/supabaseServer";

export type PageSearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * PARTY_SCREEN: /customers and /suppliers open the counterparty list with that role, and a link to one record
 * (?record=<id>) opens its card. With `view=old` the old page still opens (delete, opening balance, custom
 * fields). Does nothing while the flag is off.
 */
export async function redirectToPartyScreen(role: "customer" | "supplier", searchParams: PageSearchParams): Promise<void> {
  if (!isPartyScreenEnabled()) return;
  const params = await searchParams;
  if (params.view === "old") return;
  const record = typeof params.record === "string" && isValidUuid(params.record) ? params.record : null;
  let partyId: string | null = null;
  if (record) {
    const db = await createSupabaseServerClient();
    const { data } = await db
      .from("partners")
      .select("id")
      .eq(role === "customer" ? "customer_id" : "supplier_id", record)
      .eq("is_deleted", false)
      .limit(1)
      .maybeSingle();
    partyId = data?.id ?? null;
  }
  redirect(partyListHref(role, partyId));
}
