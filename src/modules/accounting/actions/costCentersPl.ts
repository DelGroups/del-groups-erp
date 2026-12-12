"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { isCostCentersEnabled } from "@/lib/features/costCenters";
import { createSupabaseServerClient, getServerAuthContext } from "@/lib/supabaseServer";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { userHasPermission } from "@/lib/auth/routePermissions";
import { isValidUuid } from "@/lib/auth/validate";
import {
  cellRpcArgs,
  mapCellLines,
  mapPlRows,
  plErrorKey,
  type PlCell,
  type PlCellLine,
  type PlQuery,
  type PlRow,
  type PlUnit,
} from "@/lib/accounting/costCentersPl";

/**
 * CC-3 (COST_CENTERS): the P&L by Şöbə / Layihə. The report RPCs (20270112100000_cost_centers_pl.sql) run with the
 * user's own session, so the database decides the scope: admins and finance see everything, a unit head sees the
 * units they head and the ones under them, anyone else is refused.
 */

export type PlResult<T> = { success: true; data: T } | { success: false; error: string };

type UntypedRpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

async function guard() {
  if (!isCostCentersEnabled()) return { error: "costCenters.errors.disabled" as const };
  const { user, profile } = await getServerAuthContext();
  if (!user || profile?.is_active === false) return { error: "costCenters.errors.reportForbidden" as const };
  const seesAll = userHasPermission(profile, "can_view_financial_reports") || userHasPermission(profile, "can_manage_finance");
  const client = (await createSupabaseServerClient()) as unknown as { rpc: UntypedRpc };
  return { client, seesAll };
}

function validQuery(q: PlQuery): boolean {
  return (
    DAY.test(q.from) &&
    DAY.test(q.to) &&
    q.from <= q.to &&
    (q.dimension === "department" || q.dimension === "project") &&
    (!q.unitId || isValidUuid(q.unitId)) &&
    (!q.projectId || isValidUuid(q.projectId))
  );
}

/** Amounts per section, account and Şöbə / Layihə for the period and filters. */
export async function loadPlByDimensionAction(q: PlQuery): Promise<PlResult<PlRow[]>> {
  try {
    const g = await guard();
    if ("error" in g) return { success: false, error: g.error as string };
    if (!validQuery(q)) return { success: false, error: "costCenters.errors.period" };
    const { data, error } = await g.client.rpc("cc_pl_by_dimension", {
      p_start: q.from,
      p_end: q.to,
      p_dimension: q.dimension,
      p_unit: q.unitId || null,
      p_project: q.projectId || null,
    });
    if (error) return { success: false, error: plErrorKey(error.message) };
    return { success: true, data: mapPlRows(data) };
  } catch (err) {
    return { success: false, error: plErrorKey(err instanceof Error ? err.message : null) };
  }
}

/** The journal lines behind one cell (at most 500). */
export async function loadPlCellLinesAction(q: PlQuery, cell: PlCell): Promise<PlResult<PlCellLine[]>> {
  try {
    const g = await guard();
    if ("error" in g) return { success: false, error: g.error as string };
    if (!validQuery(q)) return { success: false, error: "costCenters.errors.period" };
    if (cell.coaId && !isValidUuid(cell.coaId)) return { success: false, error: "costCenters.errors.reportLoad" };
    const { data, error } = await g.client.rpc("cc_pl_cell_lines", { ...cellRpcArgs(q, cell), p_limit: 500 });
    if (error) return { success: false, error: plErrorKey(error.message) };
    return { success: true, data: mapCellLines(data) };
  } catch (err) {
    return { success: false, error: plErrorKey(err instanceof Error ? err.message : null) };
  }
}

export interface PlFilterOptions {
  /** Units the user may filter by: every unit for finance, else the units they head and the ones under them. */
  units: PlUnit[];
  projects: { id: string; code: string; name: string }[];
  seesAll: boolean;
}

/**
 * The filter lists. Units and projects are read with the server key (units sit behind can_view_hr); a unit head gets
 * only their own units (org_user_head_units, asked with their session). Only ids and names leave the server.
 */
export async function loadPlFilterOptionsAction(): Promise<PlResult<PlFilterOptions>> {
  try {
    const g = await guard();
    if ("error" in g) return { success: false, error: g.error as string };
    let allowed: Set<string> | null = null;
    if (!g.seesAll) {
      const { data, error } = await g.client.rpc("org_user_head_units", {});
      if (error) return { success: false, error: plErrorKey(error.message) };
      allowed = new Set((Array.isArray(data) ? data : []).map((v) => String(typeof v === "object" && v ? Object.values(v)[0] : v)));
      if (allowed.size === 0) return { success: false, error: "costCenters.errors.reportForbidden" };
    }
    const admin = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    const [deps, projects] = await Promise.all([
      admin.from("employee_departments").select("id,name,parent_id,sort_order").order("sort_order").order("name"),
      admin.from("projects").select("id,code,name").order("code"),
    ]);
    if (deps.error) throw deps.error;
    if (projects.error) throw projects.error;
    const units = ((deps.data ?? []) as Record<string, unknown>[])
      .map((d) => ({ id: String(d.id), name: String(d.name ?? ""), parentId: d.parent_id ? String(d.parent_id) : null }))
      .filter((u) => !allowed || allowed.has(u.id));
    return {
      success: true,
      data: {
        units,
        projects: ((projects.data ?? []) as Record<string, unknown>[]).map((p) => ({ id: String(p.id), code: String(p.code ?? ""), name: String(p.name ?? "") })),
        seesAll: g.seesAll,
      },
    };
  } catch (err) {
    return { success: false, error: plErrorKey(err instanceof Error ? err.message : null) };
  }
}
