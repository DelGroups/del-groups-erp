"use server";
import { serverT } from "@/i18n/server";

import { ActionAuthError, actionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { isAdminRole } from "@/types/database.types";
import { isPartyBalancesEnabled } from "@/lib/features/partyBalances";
import { mapPartyBalanceDifference, type PartyBalanceDifference } from "@/lib/partners/partyBalances";

export type PartyBalanceDifferencesResult = { success: true; data: PartyBalanceDifference[] } | { success: false; error: string };

/**
 * PARTY-8: Settings > Counterparty check, "Stored balance vs ledger" (admins, PARTY_BALANCES flag). Reads
 * public.party_balance_differences() with the server client after the admin check. Read-only.
 */
export async function fetchPartyBalanceDifferencesAction(): Promise<PartyBalanceDifferencesResult> {
  try {
    if (!isPartyBalancesEnabled()) throw await actionAuthError("forbidden");
    const ctx = await requirePermissionAction("can_manage_settings");
    if (!isAdminRole(ctx.profile?.role)) throw await actionAuthError("forbidden");
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin.rpc("party_balance_differences", {});
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    const rows = ((data as Record<string, unknown>[] | null) ?? [])
      .map(mapPartyBalanceDifference)
      .filter((row): row is PartyBalanceDifference => row !== null);
    return { success: true, data: rows };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? mapRpcError(err.message, await serverT()) : "Failed" };
  }
}
