"use server";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ActionAuthError, requirePermissionAction } from "@/lib/auth/serverActionAuth";
import { isValidUuid } from "@/lib/auth/validate";
import { isCostCentersEnabled } from "@/lib/features/costCenters";
import { costCentersErrorKey } from "@/lib/accounting/costCenters";
import {
  mapAssignResult,
  mapUnassignedDocs,
  type AssignBatch,
  type AssignDocArg,
  type AssignQuery,
  type AssignResult,
  type UnassignedDoc,
} from "@/lib/accounting/costCentersAssign";
import { createSupabaseServerClient } from "@/lib/supabaseServer";
import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";

/**
 * CC-4 (COST_CENTERS): the bulk Şöbə / Layihə tool for old posted documents. Admins and can_manage_finance; every
 * RPC (20270113100000_cost_centers_assign.sql) runs with the user's own session and checks again.
 */

export type AssignActionResult<T> = { success: true; data: T } | { success: false; error: string };

type UntypedRpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function errorKey(err: unknown): string {
  if (err instanceof ActionAuthError) return "costCenters.errors.forbidden";
  const message = err instanceof Error ? err.message : typeof err === "object" && err && "message" in err ? String((err as { message: unknown }).message) : "";
  return costCentersErrorKey(message) ?? "costCenters.assign.errors.failed";
}

async function guard() {
  if (!isCostCentersEnabled()) throw new ActionAuthError("costCenters.errors.disabled");
  await requirePermissionAction("can_manage_finance");
  return (await createSupabaseServerClient()) as unknown as { rpc: UntypedRpc };
}

function checkDocs(docs: AssignDocArg[]): boolean {
  return (
    Array.isArray(docs) &&
    docs.length > 0 &&
    docs.length <= 500 &&
    docs.every(
      (d) =>
        ["expense", "sale", "purchase", "payroll"].includes(d.kind) &&
        isValidUuid(d.id) &&
        (!d.department_id || isValidUuid(d.department_id)) &&
        (!d.split_rule_id || isValidUuid(d.split_rule_id))
    )
  );
}

export async function loadUnassignedDocumentsAction(q: AssignQuery): Promise<AssignActionResult<UnassignedDoc[]>> {
  try {
    const client = await guard();
    if (!DAY.test(q.from) || !DAY.test(q.to) || q.from > q.to) return { success: false, error: "costCenters.errors.period" };
    for (const id of [q.partnerId, q.coaId, q.warehouseId]) if (id && !isValidUuid(id)) return { success: false, error: "costCenters.assign.errors.failed" };
    const { data, error } = await client.rpc("cc_unassigned_documents", {
      p_start: q.from,
      p_end: q.to,
      p_kind: q.kind || null,
      p_partner: q.partnerId || null,
      p_coa: q.coaId || null,
      p_warehouse: q.warehouseId || null,
      p_limit: 2000,
    });
    if (error) return { success: false, error: errorKey(error) };
    return { success: true, data: mapUnassignedDocs(data) };
  } catch (err) {
    return { success: false, error: errorKey(err) };
  }
}

export interface AssignFilterOptions {
  accounts: { id: string; code: string; name: string }[];
  warehouses: { id: string; name: string }[];
  partners: { id: string; name: string }[];
}

export async function loadAssignFilterOptionsAction(): Promise<AssignActionResult<AssignFilterOptions>> {
  try {
    await guard();
    const admin = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    const [accounts, warehouses, partners] = await Promise.all([
      admin.from("chart_of_accounts").select("id,code,name").eq("statement", "pnl").in("account_type", ["revenue", "expense", "contra"]).order("code"),
      admin.from("warehouses").select("id,name").order("name"),
      admin.from("partners").select("id,name,full_name,company_name").eq("is_deleted", false).order("name").limit(1000),
    ]);
    for (const r of [accounts, warehouses, partners]) if (r.error) throw r.error;
    const rows = (r: { data: unknown }) => (r.data ?? []) as Record<string, unknown>[];
    return {
      success: true,
      data: {
        accounts: rows(accounts).map((a) => ({ id: String(a.id), code: String(a.code ?? ""), name: String(a.name ?? "") })),
        warehouses: rows(warehouses).map((w) => ({ id: String(w.id), name: String(w.name ?? "") })),
        partners: rows(partners).map((p) => ({ id: String(p.id), name: String(p.full_name || p.company_name || p.name || p.id) })),
      },
    };
  } catch (err) {
    return { success: false, error: errorKey(err) };
  }
}

export interface AssignInput {
  docs: AssignDocArg[];
  departmentId: string | null;
  splitRuleId: string | null;
  projectId: string | null;
  overwrite: boolean;
}

async function runAssign(fn: "cc_assign_preview" | "cc_assign_documents", input: AssignInput): Promise<AssignActionResult<AssignResult>> {
  try {
    const client = await guard();
    if (!checkDocs(input.docs)) return { success: false, error: "costCenters.assign.errors.noneSelected" };
    for (const id of [input.departmentId, input.splitRuleId, input.projectId]) if (id && !isValidUuid(id)) return { success: false, error: "costCenters.assign.errors.failed" };
    const { data, error } = await client.rpc(fn, {
      p_docs: input.docs,
      p_department: input.departmentId || null,
      p_split_rule: input.splitRuleId || null,
      p_project: input.projectId || null,
      p_overwrite: input.overwrite === true,
    });
    if (error) return { success: false, error: errorKey(error) };
    return { success: true, data: mapAssignResult(data) };
  } catch (err) {
    return { success: false, error: errorKey(err) };
  }
}

/** What "confirm" would do: the same code, rolled back. */
export async function previewAssignAction(input: AssignInput): Promise<AssignActionResult<AssignResult>> {
  return runAssign("cc_assign_preview", input);
}

export async function applyAssignAction(input: AssignInput): Promise<AssignActionResult<AssignResult>> {
  return runAssign("cc_assign_documents", input);
}

export async function undoAssignBatchAction(batchId: string): Promise<AssignActionResult<{ lines: number }>> {
  try {
    const client = await guard();
    if (!isValidUuid(batchId)) return { success: false, error: "costCenters.errors.notFound" };
    const { data, error } = await client.rpc("cc_assign_undo", { p_batch: batchId });
    if (error) return { success: false, error: errorKey(error) };
    return { success: true, data: { lines: Number((data as Record<string, unknown> | null)?.lines) || 0 } };
  } catch (err) {
    return { success: false, error: errorKey(err) };
  }
}

/** The last 50 batches with names. */
export async function loadAssignBatchesAction(): Promise<AssignActionResult<AssignBatch[]>> {
  try {
    await guard();
    const admin = (await createSupabaseAdminClient()) as unknown as SupabaseClient;
    const { data, error } = await admin
      .from("cost_center_assign_batches")
      .select("id,created_at,created_by,department_id,split_rule_id,project_id,per_document,overwrite,document_count,line_count,undone_at")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    const rows = (data ?? []) as Record<string, unknown>[];
    const ids = (k: string) => [...new Set(rows.map((r) => r[k]).filter(Boolean).map(String))];
    const names = async (table: string, col: string, list: string[]) => {
      if (!list.length) return new Map<string, string>();
      const r = await admin.from(table).select(`id,${col}`).in("id", list);
      if (r.error) throw r.error;
      return new Map(((r.data ?? []) as unknown as Record<string, unknown>[]).map((x) => [String(x.id), String(x[col] ?? "")]));
    };
    const [users, deps, rules, projects] = await Promise.all([
      names("profiles", "full_name", ids("created_by")),
      names("employee_departments", "name", ids("department_id")),
      names("cost_split_rules", "name", ids("split_rule_id")),
      names("projects", "name", ids("project_id")),
    ]);
    const get = (m: Map<string, string>, v: unknown) => (v ? (m.get(String(v)) ?? null) : null);
    return {
      success: true,
      data: rows.map((r) => ({
        id: String(r.id),
        createdAt: String(r.created_at ?? ""),
        createdByName: get(users, r.created_by),
        departmentName: get(deps, r.department_id),
        ruleName: get(rules, r.split_rule_id),
        projectName: get(projects, r.project_id),
        perDocument: r.per_document === true,
        overwrite: r.overwrite === true,
        documentCount: Number(r.document_count) || 0,
        lineCount: Number(r.line_count) || 0,
        undoneAt: r.undone_at ? String(r.undone_at) : null,
      })),
    };
  } catch (err) {
    return { success: false, error: errorKey(err) };
  }
}
