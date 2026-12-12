"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { serverT } from "@/i18n/server";
import { ActionAuthError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { isOrgChartEnabled } from "@/lib/features/orgChart";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabaseServer";
import { bakuToday } from "@/lib/documents/dateChange";
import { slugifyDepartmentCode } from "../lib/employeeDepartments";
import { ORG_CHANGE_TYPES, orgChangePayload, validateOrgChange, type OrgAssignment, type OrgChange, type OrgChangeForm, type OrgPosition, type OrgUnit } from "../lib/orgChart";

export interface OrgChartData {
  units: OrgUnit[];
  positions: OrgPosition[];
  assignments: OrgAssignment[];
  changes: OrgChange[];
  employees: { id: string; full_name: string }[];
  warehouses: { id: string; name: string }[];
  /** created_by → name, for the history. */
  users: Record<string, string>;
}

export type OrgActionResult<T = void> = { success: true; data: T } | { success: false; error: string };

async function fail(err: unknown): Promise<{ success: false; error: string }> {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  const message = err instanceof Error ? err.message : String(err);
  // The database answers with an i18n key (orgChart.errors.*) for the user's mistakes.
  if (message.startsWith("orgChart.errors.")) return { success: false, error: (await serverT())(message) };
  return { success: false, error: message };
}

/** The whole chart, read with the user's own rights (can_view_hr). */
export async function fetchOrgChartAction(): Promise<OrgActionResult<OrgChartData>> {
  try {
    if (!isOrgChartEnabled()) throw new ActionAuthError((await serverT())("orgChart.errors.disabled"));
    await requirePermissionAction("can_view_hr");
    await applyDueChanges();
    // org_* tables are not in the generated types yet.
    const db = (await createSupabaseServerClient()) as unknown as SupabaseClient;
    const [units, positions, assignments, changes, employees, warehouses] = await Promise.all([
      db.from("employee_departments").select("id, code, name, parent_id, default_warehouse_id, closed_on, is_active, sort_order").order("sort_order"),
      db.from("org_positions").select("id, department_id, title, is_head, headcount, sort_order, is_active"),
      db.from("org_assignments").select("id, position_id, employee_id, start_date, end_date, is_acting, basis"),
      db.from("org_changes").select("id, change_type, effective_date, department_id, payload, basis, created_by, created_at, applied_at, apply_error").order("effective_date", { ascending: false }).order("created_at", { ascending: false }),
      db.from("employees").select("id, full_name").order("full_name"),
      db.from("warehouses").select("id, name").order("name"),
    ]);
    for (const r of [units, positions, assignments, changes, employees, warehouses]) if (r.error) throw new Error(r.error.message);
    const changeRows = (changes.data ?? []) as OrgChange[];
    const userIds = [...new Set(changeRows.map((c) => c.created_by).filter((x): x is string => !!x))];
    const users: Record<string, string> = {};
    if (userIds.length) {
      const { data } = await db.from("profiles").select("id, full_name").in("id", userIds);
      for (const p of (data ?? []) as { id: string; full_name: string | null }[]) users[p.id] = p.full_name ?? "";
    }
    return {
      success: true,
      data: {
        units: ((units.data ?? []) as OrgUnit[]).map((u) => ({ ...u, sort_order: Number(u.sort_order) || 0 })),
        positions: ((positions.data ?? []) as OrgPosition[]).map((p) => ({ ...p, headcount: Number(p.headcount) || 0 })),
        assignments: (assignments.data ?? []) as OrgAssignment[],
        changes: changeRows,
        employees: (employees.data ?? []) as { id: string; full_name: string }[],
        warehouses: (warehouses.data ?? []) as { id: string; name: string }[],
        users,
      },
    };
  } catch (err) {
    return fail(err);
  }
}

/**
 * ORG-2: pending changes whose date has come take effect (the daily pg_cron job does it where pg_cron exists;
 * without it, opening the chart does). Best effort: the chart still opens if this fails.
 */
async function applyDueChanges(): Promise<void> {
  try {
    const admin = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    await admin.rpc("org_apply_due_changes");
  } catch {
    // The page shows the chart as it is; the next visit tries again.
  }
}

type ChangeRpcResult = { change_id?: string; pending?: boolean; result?: { position_id?: string } } | null;

async function runChange(type: string, date: string, payload: Record<string, unknown>, basis: string | null, actor: string): Promise<ChangeRpcResult> {
  const admin = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
  const { data, error } = await admin.rpc("org_apply_change", { p_type: type, p_effective_date: date, p_payload: payload, p_basis: basis, p_actor: actor });
  if (error) throw new Error(error.message);
  return data as ChangeRpcResult;
}

/** ORG-2: cancels a change still waiting for its date (a new 'cancel' row; the history stays). */
export async function cancelOrgChangeAction(changeId: string): Promise<OrgActionResult<{ changeId: string }>> {
  try {
    if (!isOrgChartEnabled()) throw new ActionAuthError((await serverT())("orgChart.errors.disabled"));
    const { user } = await requirePermissionAction("can_manage_hr");
    const data = await runChange("cancel", bakuToday(), { change_id: changeId }, null, user.id);
    return { success: true, data: { changeId: String(data?.change_id ?? "") } };
  } catch (err) {
    return fail(err);
  }
}

/**
 * ORG-2: the unit and position chosen on the employee card. A new position goes through an employee transfer
 * dated today (org_apply_change), so the assignment history stays the source of truth; without a position only
 * the unit is set (refused while the employee holds a position in another unit).
 */
export async function setEmployeeOrgPlaceAction(employeeId: string, departmentId: string, positionId: string | null): Promise<OrgActionResult<{ changed: boolean }>> {
  try {
    if (!isOrgChartEnabled()) throw new ActionAuthError((await serverT())("orgChart.errors.disabled"));
    const { user } = await requirePermissionAction("can_manage_hr");
    const admin = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    const today = bakuToday();
    const { data: current, error } = await admin
      .from("org_assignments")
      .select("position_id, org_positions!inner(department_id)")
      .eq("employee_id", employeeId)
      .eq("is_acting", false)
      .lte("start_date", today)
      .or(`end_date.is.null,end_date.gte.${today}`);
    if (error) throw new Error(error.message);
    const held = ((current ?? []) as unknown as { position_id: string; org_positions: { department_id: string } | { department_id: string }[] }[]).map((r) => ({
      positionId: r.position_id,
      departmentId: Array.isArray(r.org_positions) ? r.org_positions[0]?.department_id : r.org_positions.department_id,
    }));
    if (positionId) {
      if (held.some((h) => h.positionId === positionId)) return { success: true, data: { changed: false } };
      await runChange("employee_transfer", today, { employee_id: employeeId, position_id: positionId }, null, user.id);
      return { success: true, data: { changed: true } };
    }
    if (held.some((h) => h.departmentId !== departmentId)) throw new Error("orgChart.errors.positionRequired");
    const { data: unit, error: unitError } = await admin.from("employee_departments").select("code").eq("id", departmentId).maybeSingle();
    if (unitError) throw new Error(unitError.message);
    if (!unit) throw new Error("orgChart.errors.unitRequired");
    const { error: updateError } = await admin.from("employees").update({ department_id: departmentId, department: (unit as { code: string }).code }).eq("id", employeeId);
    if (updateError) throw new Error(updateError.message);
    return { success: true, data: { changed: true } };
  } catch (err) {
    return fail(err);
  }
}

/** Every change to the chart goes through here (can_manage_hr), one dated row in the history each. */
export async function applyOrgChangeAction(form: OrgChangeForm): Promise<OrgActionResult<{ changeId: string; pending: boolean; positionId: string | null }>> {
  try {
    if (!isOrgChartEnabled()) throw new ActionAuthError((await serverT())("orgChart.errors.disabled"));
    const { user } = await requirePermissionAction("can_manage_hr");
    if (!form.type || !ORG_CHANGE_TYPES.includes(form.type)) throw new Error("orgChart.errors.typeRequired");
    const errors = Object.values(validateOrgChange(form));
    if (errors.length) throw new Error(`orgChart.errors.${errors[0]}`);
    const code = form.type === "new_unit" ? slugifyDepartmentCode(form.name) : undefined;
    const data = await runChange(form.type, form.date, orgChangePayload(form, code), form.basis.trim() || null, user.id);
    return { success: true, data: { changeId: String(data?.change_id ?? ""), pending: data?.pending === true, positionId: data?.result?.position_id ?? null } };
  } catch (err) {
    return fail(err);
  }
}
