"use server";
import { serverT } from "@/i18n/server";

import { ActionAuthError, actionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { isAdminRole } from "@/types/database.types";
import { isPartyMergeEnabled } from "@/lib/features/partyMerge";
import {
  mapMergeRun,
  mapMergeStepRow,
  mapUnmergeRow,
  type MergeRun,
  type MergeStepRow,
  type UnmergeRow,
} from "@/lib/partners/partyMerge";

type Result<T> = { success: true; data: T } | { success: false; error: string };

/**
 * PARTY-5: Settings > Counterparty check, merge tools (admins, PARTY_MERGE flag). The SQL functions are
 * executable by the service role only, so they run with the server client after the checks here.
 */
async function adminClient() {
  if (!isPartyMergeEnabled()) throw await actionAuthError("forbidden");
  const ctx = await requirePermissionAction("can_manage_settings");
  if (!isAdminRole(ctx.profile?.role)) throw await actionAuthError("forbidden");
  return createSupabaseAdminClient();
}

async function fail(err: unknown): Promise<{ success: false; error: string }> {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  return { success: false, error: err instanceof Error ? mapRpcError(err.message, await serverT()) : "Failed" };
}

const rowsOf = (data: unknown): Record<string, unknown>[] => (Array.isArray(data) ? (data as Record<string, unknown>[]) : []);

/** Lists (apply = false) or does (apply = true) the merge of one card into another. */
export async function mergePartiesAction(sourceId: string, targetId: string, apply: boolean): Promise<Result<MergeStepRow[]>> {
  try {
    const admin = await adminClient();
    const { data, error } = await admin.rpc("merge_parties", { p_source: sourceId, p_target: targetId, p_apply: apply === true });
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    return { success: true, data: rowsOf(data).map(mapMergeStepRow) };
  } catch (err) {
    return fail(err);
  }
}

/** Lists (apply = false) or does (apply = true) the undo of one merge. */
export async function unmergePartiesAction(runId: string, apply: boolean): Promise<Result<UnmergeRow[]>> {
  try {
    const admin = await adminClient();
    const { data, error } = await admin.rpc("unmerge_parties", { p_run_id: runId, p_apply: apply === true });
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    return { success: true, data: rowsOf(data).map(mapUnmergeRow) };
  } catch (err) {
    return fail(err);
  }
}

/** The latest merges, newest first. */
export async function listPartyMergeRunsAction(): Promise<Result<MergeRun[]>> {
  try {
    const admin = await adminClient();
    const { data, error } = await admin.rpc("party_merge_runs", { p_limit: 50 });
    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    return { success: true, data: rowsOf(data).map(mapMergeRun).filter((r): r is MergeRun => r !== null) };
  } catch (err) {
    return fail(err);
  }
}
