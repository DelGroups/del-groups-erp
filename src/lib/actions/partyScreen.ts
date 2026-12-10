"use server";
import { serverT } from "@/i18n/server";

import { ActionAuthError, actionAuthError, mapRpcError } from "@/lib/auth/serverActionAuth";
import { userHasPermission } from "@/lib/auth/routePermissions";
import { isValidUuid } from "@/lib/auth/validate";
import { isPartyScreenEnabled } from "@/lib/features/partyScreen";
import { ledgerClient, partnerLedgersActiveForRequest, requirePartnerLedgers } from "@/lib/features/partnerLedgersServer";
import { mapBalanceReport, mapTurnoverReport } from "@/lib/reports/debtorReport";
import {
  canEditIdentity,
  changesIdentity,
  mapParty,
  PARTY_COLUMNS,
  partyPatchError,
  partyWrites,
  type PartyPatch,
} from "@/lib/partners/partyScreen";
import { createSupabaseServerClient, getServerAuthContext } from "@/lib/supabaseServer";

type Result<T = null> = { success: true; data: T } | { success: false; error: string };

async function fail(err: unknown): Promise<{ success: false; error: string }> {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  return { success: false, error: err instanceof Error ? mapRpcError(err.message, await serverT()) : "Failed" };
}

/**
 * PARTY_SCREEN: saves the changed fields of a counterparty card. Runs as the signed-in user, so the row
 * policies apply; the name, VÖEN, phone… go to the customer and supplier records the card is made of (the
 * database copies them back), the rest to the card itself.
 */
export async function updatePartyAction(partyId: string, patch: PartyPatch): Promise<Result> {
  try {
    const t = await serverT();
    if (!isPartyScreenEnabled()) throw await actionAuthError("forbidden");
    if (!isValidUuid(partyId)) return { success: false, error: t("partners.notFound") };
    const { user, profile } = await getServerAuthContext();
    if (!user) throw await actionAuthError("auth_required");
    if (profile?.is_active === false) throw await actionAuthError("account_inactive");
    const may = { customers: userHasPermission(profile, "can_manage_customers"), suppliers: userHasPermission(profile, "can_manage_suppliers") };
    if (!may.customers && !may.suppliers) throw await actionAuthError("forbidden");

    const wrong = partyPatchError(patch);
    if (wrong) return { success: false, error: t(`partyScreen.edit.errors.${wrong}`) };

    const db = await createSupabaseServerClient();
    const { data: raw, error: loadError } = await db.from("partners").select(PARTY_COLUMNS).eq("id", partyId).eq("is_deleted", false).maybeSingle();
    if (loadError) throw new Error(loadError.message);
    const party = raw ? mapParty(raw as unknown as Record<string, unknown>) : null;
    if (!party) return { success: false, error: t("partners.notFound") };
    if (changesIdentity(patch) && !canEditIdentity(party, may)) throw await actionAuthError("forbidden");

    const writes = partyWrites(party, patch);
    const targets: [table: "customers" | "suppliers" | "partners", id: string | null, values: Record<string, unknown>][] = [
      ["customers", party.customerId, writes.customers],
      ["suppliers", party.supplierId, writes.suppliers],
      ["partners", party.id, writes.partners],
    ];
    for (const [table, id, values] of targets) {
      if (!id || !Object.keys(values).length) continue;
      const { data, error } = await db.from(table).update(values as never).eq("id", id).select("id");
      if (error) throw new Error(error.message);
      // The row policies hide a row this user may not change instead of failing.
      if (!data?.length) throw await actionAuthError("forbidden");
    }
    return { success: true, data: null };
  } catch (err) {
    return fail(err);
  }
}

export interface PartyAging {
  overdue: number;
  oldestOverdueDays: number | null;
  /** Average days a customer takes to pay (DSO of the last twelve months). */
  dso: number | null;
}

/** Overdue and average payment days of one party, from the partner ledger reports (LED-4); null without access. */
export async function partyAgingAction(partyId: string, today: string): Promise<Result<PartyAging | null>> {
  try {
    if (!isPartyScreenEnabled() || !isValidUuid(partyId) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return { success: true, data: null };
    if (!(await partnerLedgersActiveForRequest())) return { success: true, data: null };
    await requirePartnerLedgers();
    const db = await ledgerClient();
    const { data: party } = await db.from("partners").select("name").eq("id", partyId).maybeSingle();
    if (!party) return { success: true, data: null };
    // The reports have no filter by id: search the name, then take this party's row.
    const filters = { search: String((party as { name?: string }).name ?? "") };
    const from = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`.replace(/-02-29$/, "-02-28");
    const [balance, turnover] = await Promise.all([
      db.rpc("get_debtor_creditor_report", { p_as_of: today, p_tab: "debtors", p_filters: filters, p_sort: "name", p_dir: "asc", p_limit: 200, p_offset: 0 }),
      db.rpc("get_partner_turnover", { p_from: from, p_to: today, p_filters: filters, p_sort: "name", p_dir: "asc", p_limit: 200, p_offset: 0 }),
    ]);
    const debt = balance.error ? undefined : mapBalanceReport(balance.data).rows.find((r) => r.partnerId === partyId);
    const turn = turnover.error ? undefined : mapTurnoverReport(turnover.data).rows.find((r) => r.partnerId === partyId);
    return { success: true, data: { overdue: debt?.overdue ?? 0, oldestOverdueDays: debt?.oldestOverdueDays ?? null, dso: turn?.dso ?? null } };
  } catch (err) {
    return fail(err);
  }
}
