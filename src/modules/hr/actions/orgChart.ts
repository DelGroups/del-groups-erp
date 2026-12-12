"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { serverT } from "@/i18n/server";
import { ActionAuthError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { isOrgChartEnabled } from "@/lib/features/orgChart";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabaseServer";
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
    // org_* tables are not in the generated types yet.
    const db = (await createSupabaseServerClient()) as unknown as SupabaseClient;
    const [units, positions, assignments, changes, employees, warehouses] = await Promise.all([
      db.from("employee_departments").select("id, code, name, parent_id, default_warehouse_id, closed_on, is_active, sort_order").order("sort_order"),
      db.from("org_positions").select("id, department_id, title, is_head, headcount, sort_order, is_active"),
      db.from("org_assignments").select("id, position_id, employee_id, start_date, end_date, is_acting, basis"),
      db.from("org_changes").select("id, change_type, effective_date, department_id, payload, basis, created_by, created_at").order("effective_date", { ascending: false }).order("created_at", { ascending: false }),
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

/** Every change to the chart goes through here (can_manage_hr), one dated row in the history each. */
export async function applyOrgChangeAction(form: OrgChangeForm): Promise<OrgActionResult<{ changeId: string }>> {
  try {
    if (!isOrgChartEnabled()) throw new ActionAuthError((await serverT())("orgChart.errors.disabled"));
    const { user } = await requirePermissionAction("can_manage_hr");
    if (!form.type || !ORG_CHANGE_TYPES.includes(form.type)) throw new Error("orgChart.errors.typeRequired");
    const errors = Object.values(validateOrgChange(form));
    if (errors.length) throw new Error(`orgChart.errors.${errors[0]}`);
    const code = form.type === "new_unit" ? slugifyDepartmentCode(form.name) : undefined;
    const admin = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    const { data, error } = await admin.rpc("org_apply_change", {
      p_type: form.type,
      p_effective_date: form.date,
      p_payload: orgChangePayload(form, code),
      p_basis: form.basis.trim() || null,
      p_actor: user.id,
    });
    if (error) throw new Error(error.message);
    return { success: true, data: { changeId: String((data as { change_id?: string } | null)?.change_id ?? "") } };
  } catch (err) {
    return fail(err);
  }
}
