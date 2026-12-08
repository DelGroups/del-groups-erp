"use server";
import { serverT } from "@/i18n/server";

import { ActionAuthError, actionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { isAdminRole } from "@/types/database.types";
import { mapPartyReportRow, type PartyReportRow } from "@/lib/partners/partyReport";

export type PartyReportResult = { success: true; data: PartyReportRow[] } | { success: false; error: string };

/**
 * PARTY-1: Settings > Counterparty check (admins only). Reads public.party_unification_report() with the
 * server client after the admin check; the function is executable by the service role only. Read-only.
 */
export async function fetchPartyReportAction(): Promise<PartyReportResult> {
  try {
    const ctx = await requirePermissionAction("can_manage_settings");
    if (!isAdminRole(ctx.profile?.role)) throw await actionAuthError("forbidden");
    const admin = await createSupabaseAdminClient();
    const { data, error } = await admin.rpc("party_unification_report");
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    const rows = ((data as Record<string, unknown>[] | null) ?? [])
      .map(mapPartyReportRow)
      .filter((row): row is PartyReportRow => row !== null);
    return { success: true, data: rows };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? mapRpcError(err.message, await serverT()) : "Failed" };
  }
}
