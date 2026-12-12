"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ActionAuthError, mapRpcError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import {
  CC_DOC_TYPES,
  costCentersErrorKey,
  parseCcSettings,
  quickProjectCode,
  validateProject,
  validateSplitRule,
  type CcRequired,
  type SplitLineInput,
} from "@/lib/accounting/costCenters";
import { isCostCentersEnabled } from "@/lib/features/costCenters";
import { bakuToday } from "@/lib/documents/dateChange";
import { createSupabaseServerClient, getServerAuthContext } from "@/lib/supabaseServer";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { userHasPermission } from "@/lib/auth/routePermissions";
import type { PermissionKey } from "@/types/database.types";

/**
 * CC-1 (COST_CENTERS): the analytic dimensions settings page. Settings, warehouse Şöbə and split rules are
 * written by the SECURITY DEFINER RPCs of 20270110100000_cost_centers.sql (admin or can_manage_finance);
 * projects through their RLS policies. Everything runs with the user's own session, so the database checks again.
 */

export type CcResult<T> = { success: true; data: T } | { success: false; error: string };

export interface CcDepartment {
  id: string;
  code: string;
  name: string;
  parentId: string | null;
  active: boolean;
}

export interface CcWarehouse {
  id: string;
  code: string;
  name: string;
  departmentId: string | null;
}

export interface CcProject {
  id: string;
  code: string;
  name: string;
  partnerId: string | null;
  partnerName: string | null;
  status: "open" | "closed";
  startDate: string | null;
  endDate: string | null;
}

export interface CcSplitRule {
  id: string;
  name: string;
  isActive: boolean;
  lines: { departmentId: string; percent: number }[];
}

export interface CostCentersData {
  departments: CcDepartment[];
  warehouses: CcWarehouse[];
  required: CcRequired;
  projects: CcProject[];
  rules: CcSplitRule[];
}

async function guard() {
  if (!isCostCentersEnabled()) throw new ActionAuthError("costCenters.errors.disabled");
  return requirePermissionAction("can_manage_finance", { module: "accounting" });
}

async function db(): Promise<SupabaseClient> {
  return (await createSupabaseServerClient()) as unknown as SupabaseClient;
}

function fail(err: unknown): { success: false; error: string } {
  if (err instanceof ActionAuthError) return { success: false, error: err.message };
  const message = err instanceof Error ? err.message : String((err as { message?: unknown })?.message ?? "");
  return { success: false, error: costCentersErrorKey(message) ?? (message ? mapRpcError(message) : "costCenters.errors.failed") };
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

export async function loadCostCentersAction(): Promise<CcResult<CostCentersData>> {
  try {
    await guard();
    const supabase = await db();
    const [deps, whs, setting, projects, rules, lines] = await Promise.all([
      supabase.from("employee_departments").select("id,code,name,parent_id,is_active,closed_on").order("sort_order").order("name"),
      supabase.from("warehouses").select("id,code,name,department_id").order("name"),
      supabase.from("system_settings").select("value").eq("key", "cost_centers").maybeSingle(),
      supabase.from("projects").select("id,code,name,partner_id,status,start_date,end_date,partners(name)").order("code"),
      supabase.from("cost_split_rules").select("id,name,is_active").order("name"),
      supabase.from("cost_split_rule_lines").select("rule_id,department_id,percent"),
    ]);
    for (const r of [deps, whs, setting, projects, rules, lines]) if (r.error) throw r.error;
    const now = bakuToday();
    const byRule = new Map<string, CcSplitRule["lines"]>();
    for (const l of (lines.data ?? []) as Record<string, unknown>[]) {
      const list = byRule.get(String(l.rule_id)) ?? [];
      list.push({ departmentId: String(l.department_id), percent: Number(l.percent) });
      byRule.set(String(l.rule_id), list);
    }
    return {
      success: true,
      data: {
        departments: ((deps.data ?? []) as Record<string, unknown>[]).map((d) => ({
          id: String(d.id),
          code: String(d.code ?? ""),
          name: String(d.name ?? ""),
          parentId: str(d.parent_id),
          active: d.is_active !== false && !(typeof d.closed_on === "string" && d.closed_on <= now),
        })),
        warehouses: ((whs.data ?? []) as Record<string, unknown>[]).map((w) => ({
          id: String(w.id),
          code: String(w.code ?? ""),
          name: String(w.name ?? ""),
          departmentId: str(w.department_id),
        })),
        required: parseCcSettings((setting.data as { value?: unknown } | null)?.value),
        projects: ((projects.data ?? []) as Record<string, unknown>[]).map((p) => ({
          id: String(p.id),
          code: String(p.code ?? ""),
          name: String(p.name ?? ""),
          partnerId: str(p.partner_id),
          partnerName: str((p.partners as { name?: unknown } | null)?.name),
          status: p.status === "closed" ? "closed" : "open",
          startDate: str(p.start_date),
          endDate: str(p.end_date),
        })),
        rules: ((rules.data ?? []) as Record<string, unknown>[]).map((r) => ({
          id: String(r.id),
          name: String(r.name ?? ""),
          isActive: r.is_active !== false,
          lines: byRule.get(String(r.id)) ?? [],
        })),
      },
    };
  } catch (err) {
    return fail(err);
  }
}

export async function saveCostCenterSettingsAction(required: CcRequired): Promise<CcResult<CcRequired>> {
  try {
    await guard();
    const payload = Object.fromEntries(CC_DOC_TYPES.map((k) => [k, required?.[k] === true]));
    const { data, error } = await (await db()).rpc("cc_save_settings", { p_required: payload });
    if (error) throw error;
    return { success: true, data: parseCcSettings({ required: data }) };
  } catch (err) {
    return fail(err);
  }
}

export async function setWarehouseDepartmentAction(warehouseId: string, departmentId: string | null): Promise<CcResult<true>> {
  try {
    await guard();
    if (!isValidUuid(warehouseId) || (departmentId !== null && !isValidUuid(departmentId))) throw new ActionAuthError("costCenters.errors.notFound");
    const { error } = await (await db()).rpc("cc_set_warehouse_department", { p_warehouse: warehouseId, p_department: departmentId });
    if (error) throw error;
    return { success: true, data: true };
  } catch (err) {
    return fail(err);
  }
}

export interface ProjectDraft {
  code: string;
  name: string;
  partnerId: string | null;
  startDate: string | null;
  endDate: string | null;
}

export async function createProjectAction(draft: ProjectDraft): Promise<CcResult<{ id: string }>> {
  try {
    await guard();
    const p = {
      code: clampString(draft.code, 40).trim(),
      name: clampString(draft.name, 200).trim(),
      startDate: draft.startDate || null,
      endDate: draft.endDate || null,
    };
    const invalid = validateProject(p, []);
    if (invalid) throw new ActionAuthError(`costCenters.errors.${invalid}`);
    const partnerId = draft.partnerId && isValidUuid(draft.partnerId) ? draft.partnerId : null;
    const { data, error } = await (await db())
      .from("projects")
      .insert({ code: p.code, name: p.name, partner_id: partnerId, start_date: p.startDate, end_date: p.endDate })
      .select("id")
      .single();
    if (error) throw error;
    return { success: true, data: { id: String((data as { id: unknown }).id) } };
  } catch (err) {
    return fail(err);
  }
}

export async function setProjectStatusAction(id: string, status: "open" | "closed"): Promise<CcResult<true>> {
  try {
    await guard();
    if (!isValidUuid(id) || (status !== "open" && status !== "closed")) throw new ActionAuthError("costCenters.errors.notFound");
    const { error } = await (await db()).from("projects").update({ status }).eq("id", id);
    if (error) throw error;
    return { success: true, data: true };
  } catch (err) {
    return fail(err);
  }
}

export interface SplitRuleDraft {
  id: string | null;
  name: string;
  isActive: boolean;
  lines: SplitLineInput[];
}

export async function saveSplitRuleAction(draft: SplitRuleDraft): Promise<CcResult<{ id: string }>> {
  try {
    await guard();
    const name = clampString(draft.name, 120).trim();
    const check = validateSplitRule(name, draft.lines ?? []);
    if (!check.ok) {
      const key = check.form === "name" ? "nameRequired" : check.form === "empty" ? "splitEmpty" : check.form === "total" ? "splitTotal" : "splitLine";
      throw new ActionAuthError(`costCenters.errors.${key}`);
    }
    const lines = draft.lines.map((l) => ({ department_id: l.departmentId, percent: Number(String(l.percent).trim().replace(",", ".")) }));
    const { data, error } = await (await db()).rpc("cc_save_split_rule", {
      p_id: draft.id && isValidUuid(draft.id) ? draft.id : null,
      p_name: name,
      p_is_active: draft.isActive !== false,
      p_lines: lines,
    });
    if (error) throw error;
    return { success: true, data: { id: String(data) } };
  } catch (err) {
    return fail(err);
  }
}

export async function setSplitRuleActiveAction(id: string, active: boolean): Promise<CcResult<true>> {
  try {
    await guard();
    if (!isValidUuid(id)) throw new ActionAuthError("costCenters.errors.notFound");
    const { error } = await (await db()).from("cost_split_rules").update({ is_active: active === true, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) throw error;
    return { success: true, data: true };
  } catch (err) {
    return fail(err);
  }
}

/** Partners for the project's customer field (name contains the typed text). */
export async function searchProjectPartnersAction(query: string): Promise<CcResult<{ id: string; name: string }[]>> {
  try {
    await guard();
    const q = clampString(query ?? "", 80).trim().replace(/[%_,()]/g, " ");
    let req = (await db()).from("partners").select("id,name").order("name").limit(20);
    if (q) req = req.ilike("name", `%${q}%`);
    const { data, error } = await req;
    if (error) throw error;
    return { success: true, data: ((data ?? []) as Record<string, unknown>[]).map((p) => ({ id: String(p.id), name: String(p.name ?? "") })) };
  } catch (err) {
    return fail(err);
  }
}

// ─── CC-2: the Şöbə / Layihə fields of the document forms ──────────────────────────────────────────────────────

/** Who fills in a document that carries a Şöbə: expenses, sales or purchases. */
const DOCUMENT_PERMISSIONS: PermissionKey[] = [
  "can_manage_finance",
  "can_view_expenses",
  "can_manage_expenses",
  "can_view_sales",
  "can_edit_sales",
  "can_create_invoice",
  "can_view_purchases",
  "can_edit_purchases",
  "can_create_purchase",
];
/** Who may quick-create a project from a document. */
const CREATE_PROJECT_PERMISSIONS: PermissionKey[] = [
  "can_manage_finance",
  "can_manage_expenses",
  "can_edit_sales",
  "can_create_invoice",
  "can_edit_purchases",
  "can_create_purchase",
];

async function documentGuard(permissions: PermissionKey[]) {
  if (!isCostCentersEnabled()) throw new ActionAuthError("costCenters.errors.disabled");
  const { user, profile } = await getServerAuthContext();
  if (!user || profile?.is_active === false) throw new ActionAuthError("costCenters.errors.documentForbidden");
  if (!permissions.some((p) => userHasPermission(profile, p))) throw new ActionAuthError("costCenters.errors.documentForbidden");
  return { user };
}

export interface CcPickerData {
  required: CcRequired;
  /** Active units only. */
  departments: { id: string; name: string }[];
  /** Active rules with lines. */
  rules: CcSplitRule[];
  /** Open projects. */
  projects: { id: string; code: string; name: string }[];
  /** The default Şöbə of each warehouse that has one. */
  warehouseDepartments: Record<string, string>;
}

/**
 * The lists of the Şöbə / Layihə fields. Units live behind can_view_hr, so they are read with the server key after
 * checking that the user works with documents; only ids and names leave the server.
 */
export async function loadCostCenterPickerAction(): Promise<CcResult<CcPickerData>> {
  try {
    await documentGuard(DOCUMENT_PERMISSIONS);
    const admin = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    const [deps, whs, setting, projects, rules, lines] = await Promise.all([
      admin.from("employee_departments").select("id,name,is_active,closed_on,sort_order").order("sort_order").order("name"),
      admin.from("warehouses").select("id,department_id").not("department_id", "is", null),
      admin.from("system_settings").select("value").eq("key", "cost_centers").maybeSingle(),
      admin.from("projects").select("id,code,name").eq("status", "open").order("code"),
      admin.from("cost_split_rules").select("id,name").eq("is_active", true).order("name"),
      admin.from("cost_split_rule_lines").select("rule_id,department_id,percent"),
    ]);
    for (const r of [deps, whs, setting, projects, rules, lines]) if (r.error) throw r.error;
    const now = bakuToday();
    const byRule = new Map<string, CcSplitRule["lines"]>();
    for (const l of (lines.data ?? []) as Record<string, unknown>[]) {
      const list = byRule.get(String(l.rule_id)) ?? [];
      list.push({ departmentId: String(l.department_id), percent: Number(l.percent) });
      byRule.set(String(l.rule_id), list);
    }
    const warehouseDepartments: Record<string, string> = {};
    for (const w of (whs.data ?? []) as Record<string, unknown>[]) warehouseDepartments[String(w.id)] = String(w.department_id);
    return {
      success: true,
      data: {
        required: parseCcSettings((setting.data as { value?: unknown } | null)?.value),
        departments: ((deps.data ?? []) as Record<string, unknown>[])
          .filter((d) => d.is_active !== false && !(typeof d.closed_on === "string" && d.closed_on <= now))
          .map((d) => ({ id: String(d.id), name: String(d.name ?? "") })),
        rules: ((rules.data ?? []) as Record<string, unknown>[])
          .map((r) => ({ id: String(r.id), name: String(r.name ?? ""), isActive: true, lines: byRule.get(String(r.id)) ?? [] }))
          .filter((r) => r.lines.length > 0),
        projects: ((projects.data ?? []) as Record<string, unknown>[]).map((p) => ({
          id: String(p.id),
          code: String(p.code ?? ""),
          name: String(p.name ?? ""),
        })),
        warehouseDepartments,
      },
    };
  } catch (err) {
    return fail(err);
  }
}

/** A project made from a document's Layihə field: the name typed, a code made from it. */
export async function quickCreateProjectAction(name: string): Promise<CcResult<{ id: string; code: string; name: string }>> {
  try {
    const { user } = await documentGuard(CREATE_PROJECT_PERMISSIONS);
    const clean = clampString(name, 200).trim();
    if (!clean) throw new ActionAuthError("costCenters.errors.nameRequired");
    const admin = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    const existing = await admin.from("projects").select("code");
    if (existing.error) throw existing.error;
    const code = quickProjectCode(
      clean,
      ((existing.data ?? []) as { code: unknown }[]).map((r) => String(r.code ?? ""))
    );
    const { data, error } = await admin
      .from("projects")
      .insert({ code, name: clean, created_by: user.id })
      .select("id,code,name")
      .single();
    if (error) throw error;
    const row = data as { id: unknown; code: unknown; name: unknown };
    return { success: true, data: { id: String(row.id), code: String(row.code), name: String(row.name) } };
  } catch (err) {
    return fail(err);
  }
}

