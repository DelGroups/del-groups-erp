"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ActionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import { coaErrorKey, validateCoaNames, type CoaChartRow, type CoaLocale } from "@/lib/accounting/coaTree";
import { isCoaSettingsEnabled } from "@/lib/features/coaSettings";
import { createSupabaseServerClient } from "@/lib/supabaseServer";

/**
 * COA-4: the chart of accounts settings page. Every write is a SECURITY DEFINER RPC of
 * 20261214100000_coa_settings.sql (admin or can_manage_finance, audited) or the existing
 * coa_remap_account (admins, closed periods refused). Run with the user's own session, so the
 * database checks the permission again.
 */

export type CoaResult<T> = { success: true; data: T } | { success: false; error: string };

export interface CoaRoleRow {
  roleKey: string;
  description: string | null;
  coaId: string;
  updatedAt: string | null;
}

export interface CoaMappingRow {
  oldCode: string;
  newCode: string;
  newNameAz: string | null;
  reason: string | null;
  appliedAt: string | null;
}

export interface CoaSettingsData {
  chart: CoaChartRow[];
  roles: CoaRoleRow[];
  mapping: CoaMappingRow[];
}

async function guard() {
  if (!isCoaSettingsEnabled()) throw new ActionAuthError("coaSettings.errors.disabled");
  return requirePermissionAction("can_manage_finance", { module: "accounting" });
}

async function db(): Promise<SupabaseClient> {
  return (await createSupabaseServerClient()) as unknown as SupabaseClient;
}

/** An RPC refusal as an i18n key where the page knows the code (coa_has_role → coaSettings.errors.coa_has_role). */
function rpcError(message: string): string {
  return coaErrorKey(message) ?? mapRpcError(message);
}

function fail(err: unknown): { success: false; error: string } {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  return { success: false, error: err instanceof Error ? rpcError(err.message) : "coaSettings.errors.failed" };
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const str = (v: unknown) => (typeof v === "string" ? v : null);

function toChartRow(r: Record<string, unknown>): CoaChartRow {
  return {
    id: String(r.id),
    code: String(r.code ?? ""),
    name: String(r.name ?? ""),
    name_i18n: r.name_i18n && typeof r.name_i18n === "object" ? (r.name_i18n as Partial<Record<CoaLocale, string>>) : null,
    account_type: str(r.account_type),
    normal_side: str(r.normal_side),
    statement: str(r.statement),
    legacy_code: str(r.legacy_code),
    parent_id: str(r.parent_id),
    is_group: r.is_group === true,
    is_active: r.is_active !== false,
    is_system: r.is_system === true,
    debit: num(r.debit),
    credit: num(r.credit),
    line_count: num(r.line_count),
    roles: strs(r.roles),
    cash_accounts: strs(r.cash_accounts),
  };
}

/** The chart (balances as of `asOf`, today in Baku when empty), the GL roles and the old → new code map. */
export async function loadCoaSettingsAction(asOf?: string | null): Promise<CoaResult<CoaSettingsData>> {
  try {
    await guard();
    const date = typeof asOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : null;
    const client = await db();
    const [chart, roles, mapping] = await Promise.all([
      client.rpc("coa_settings_chart", { p_as_of: date }),
      client.from("gl_account_roles").select("role_key, description, coa_id, updated_at").order("role_key"),
      client.from("coa_migration_map").select("old_code, new_code, new_name_az, reason, applied_at").order("old_code"),
    ]);
    if (chart.error) return { success: false, error: rpcError(chart.error.message) };
    if (roles.error) return { success: false, error: rpcError(roles.error.message) };
    // The map exists after COA-3; without it the tab is empty rather than the page failing.
    const mapRows = mapping.error ? [] : ((mapping.data ?? []) as Record<string, unknown>[]);
    return {
      success: true,
      data: {
        chart: ((chart.data ?? []) as Record<string, unknown>[]).map(toChartRow),
        roles: ((roles.data ?? []) as Record<string, unknown>[]).map((r) => ({
          roleKey: String(r.role_key),
          description: str(r.description),
          coaId: String(r.coa_id),
          updatedAt: str(r.updated_at),
        })),
        mapping: mapRows.map((r) => ({
          oldCode: String(r.old_code),
          newCode: String(r.new_code ?? ""),
          newNameAz: str(r.new_name_az),
          reason: str(r.reason),
          appliedAt: str(r.applied_at),
        })),
      },
    };
  } catch (err) {
    return fail(err);
  }
}

function namesOrError(names: Partial<Record<CoaLocale, string>>): { names: Record<CoaLocale, string> } | { error: string } {
  const checked = validateCoaNames(names);
  if (!checked.ok) return { error: checked.error === "required" ? "coaSettings.errors.nameRequired" : "coaSettings.errors.nameTooLong" };
  return { names: checked.names };
}

/** A new XXX.NN sub-account under a 3-digit account; the database picks the next free code. */
export async function addCoaSubaccountAction(parentId: string, names: Partial<Record<CoaLocale, string>>): Promise<CoaResult<{ id: string; code: string }>> {
  try {
    await guard();
    if (!isValidUuid(parentId)) return { success: false, error: "coaSettings.errors.coa_not_found" };
    const checked = namesOrError(names);
    if ("error" in checked) return { success: false, error: checked.error };
    const { data, error } = await (await db()).rpc("coa_add_subaccount", { p_parent: parentId, p_names: checked.names });
    if (error) return { success: false, error: rpcError(error.message) };
    const res = (data ?? {}) as { id?: string; code?: string };
    if (!res.id || !res.code) return { success: false, error: "coaSettings.errors.failed" };
    return { success: true, data: { id: res.id, code: res.code } };
  } catch (err) {
    return fail(err);
  }
}

export async function renameCoaSubaccountAction(id: string, names: Partial<Record<CoaLocale, string>>): Promise<CoaResult<true>> {
  try {
    await guard();
    if (!isValidUuid(id)) return { success: false, error: "coaSettings.errors.coa_not_found" };
    const checked = namesOrError(names);
    if ("error" in checked) return { success: false, error: checked.error };
    const { error } = await (await db()).rpc("coa_rename_subaccount", { p_id: id, p_names: checked.names });
    if (error) return { success: false, error: rpcError(error.message) };
    return { success: true, data: true };
  } catch (err) {
    return fail(err);
  }
}

/** Switch a sub-account off (refused with a balance, a GL role or a linked cash/bank account) or on again. */
export async function setCoaSubaccountActiveAction(id: string, active: boolean): Promise<CoaResult<true>> {
  try {
    await guard();
    if (!isValidUuid(id)) return { success: false, error: "coaSettings.errors.coa_not_found" };
    const { error } = await (await db()).rpc("coa_set_subaccount_active", { p_id: id, p_active: active === true });
    if (error) return { success: false, error: rpcError(error.message) };
    return { success: true, data: true };
  } catch (err) {
    return fail(err);
  }
}

/** Point a GL role at another active sub-account of the same type and side; the reason goes to the audit log. */
export async function setCoaRoleAccountAction(roleKey: string, coaId: string, reason: string): Promise<CoaResult<true>> {
  try {
    await guard();
    const role = clampString(String(roleKey ?? ""), 100);
    const why = clampString(String(reason ?? ""), 500);
    if (!role) return { success: false, error: "coaSettings.errors.coa_role_not_found" };
    if (!isValidUuid(coaId)) return { success: false, error: "coaSettings.errors.targetRequired" };
    if (!why) return { success: false, error: "coaSettings.errors.reasonRequired" };
    const { error } = await (await db()).rpc("coa_set_role_account", { p_role: role, p_coa_id: coaId, p_reason: why });
    if (error) return { success: false, error: rpcError(error.message) };
    return { success: true, data: true };
  } catch (err) {
    return fail(err);
  }
}

/** Move every journal line, cash/bank link and GL role from one account to another (coa_remap_account, admins). */
export async function remapCoaAccountAction(fromId: string, toId: string, reason: string): Promise<CoaResult<{ lines: number; from: string; to: string }>> {
  try {
    await guard();
    const why = clampString(String(reason ?? ""), 500);
    if (!isValidUuid(fromId)) return { success: false, error: "coaSettings.errors.coa_not_found" };
    if (!isValidUuid(toId)) return { success: false, error: "coaSettings.errors.targetRequired" };
    if (!why) return { success: false, error: "coaSettings.errors.reasonRequired" };
    const { data, error } = await (await db()).rpc("coa_remap_account", { p_from: fromId, p_to: toId, p_reason: why });
    if (error) return { success: false, error: rpcError(error.message) };
    const res = (data ?? {}) as { lines?: number; from?: string; to?: string };
    return { success: true, data: { lines: num(res.lines), from: String(res.from ?? ""), to: String(res.to ?? "") } };
  } catch (err) {
    return fail(err);
  }
}
