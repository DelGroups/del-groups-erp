"use server";

import { getServerAuthContext, createSupabaseServerClient } from "@/lib/supabaseServer";
import { assertModulesEnabled } from "@/lib/modules/server";
import { isValidUuid } from "@/lib/auth/validate";
import { isBudgetEnabled } from "@/lib/features/budget";
import {
  BUDGET_CONTROL_MODES,
  BUDGET_CONTROL_PERIODS,
  BUDGET_CYCLE_STATUSES,
  MONTHS,
  budgetErrorKey,
  mapBudgetAccess,
  mapBudgetControl,
  mapBudgetCycles,
  mapBudgetDetail,
  mapBudgetRequests,
  type BudgetAccess,
  type BudgetControlRow,
  type BudgetCycle,
  type BudgetCycleStatus,
  type BudgetRequestDetail,
  type BudgetRequestRow,
} from "@/lib/accounting/budget";

/**
 * B1 (BUDGET): the yearly budget. Any signed-in active user may call these; who may do what (finance, CEO, the
 * head of the unit) is decided by the SECURITY DEFINER RPCs of 20270114100000_budget_cycle.sql, which run with the
 * user's own session.
 */

export type BudgetActionResult<T> = { success: true; data: T } | { success: false; error: string };

type UntypedRpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

class BudgetGuardError extends Error {}

async function guard(): Promise<{ rpc: UntypedRpc }> {
  if (!isBudgetEnabled()) throw new BudgetGuardError("budget.errors.disabled");
  const { user, profile } = await getServerAuthContext();
  if (!user || profile?.is_active === false) throw new BudgetGuardError("budget.errors.forbidden");
  await assertModulesEnabled("accounting");
  return (await createSupabaseServerClient()) as unknown as { rpc: UntypedRpc };
}

function errorKey(err: unknown): string {
  if (err instanceof BudgetGuardError) return err.message;
  const message = err instanceof Error ? err.message : typeof err === "object" && err && "message" in err ? String((err as { message: unknown }).message) : "";
  return budgetErrorKey(message) ?? "budget.errors.failed";
}

async function call<T>(fn: string, args: Record<string, unknown> | undefined, map: (data: unknown) => T): Promise<BudgetActionResult<T>> {
  try {
    const client = await guard();
    const { data, error } = await client.rpc(fn, args);
    if (error) return { success: false, error: errorKey(error) };
    return { success: true, data: map(data) };
  } catch (err) {
    return { success: false, error: errorKey(err) };
  }
}

const bad = <T>(): BudgetActionResult<T> => ({ success: false, error: "budget.errors.lines" });
const none = () => undefined;

function validMonths(a: unknown): a is number[] {
  return Array.isArray(a) && a.length === MONTHS && a.every((x) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x < 1e12);
}

export async function loadBudgetAccessAction(): Promise<BudgetActionResult<BudgetAccess>> {
  return call("budget_access", undefined, mapBudgetAccess);
}

export async function loadBudgetCyclesAction(): Promise<BudgetActionResult<BudgetCycle[]>> {
  return call("budget_cycles_list", undefined, mapBudgetCycles);
}

export async function openBudgetCycleAction(input: { year: number; deadline: string | null; name: string; note: string }): Promise<BudgetActionResult<string>> {
  if (!Number.isInteger(input.year) || input.year < 2000 || input.year > 2200) return { success: false, error: "budget.errors.year" };
  if (input.deadline && !DAY.test(input.deadline)) return { success: false, error: "budget.errors.deadline" };
  return call(
    "budget_open_cycle",
    { p_year: input.year, p_deadline: input.deadline || null, p_name: input.name.slice(0, 120) || null, p_note: input.note.slice(0, 1000) || null },
    (d) => String(d ?? "")
  );
}

export async function updateBudgetCycleAction(input: { cycleId: string; deadline: string | null; name: string; note: string }): Promise<BudgetActionResult<void>> {
  if (!isValidUuid(input.cycleId)) return { success: false, error: "budget.errors.notFound" };
  if (input.deadline && !DAY.test(input.deadline)) return { success: false, error: "budget.errors.deadline" };
  return call(
    "budget_update_cycle",
    { p_cycle: input.cycleId, p_deadline: input.deadline || null, p_name: input.name.slice(0, 120), p_note: input.note.slice(0, 1000) || null },
    none
  );
}

export async function setBudgetCycleStatusAction(cycleId: string, status: BudgetCycleStatus): Promise<BudgetActionResult<void>> {
  if (!isValidUuid(cycleId) || !BUDGET_CYCLE_STATUSES.includes(status)) return { success: false, error: "budget.errors.transition" };
  return call("budget_set_cycle_status", { p_cycle: cycleId, p_status: status }, none);
}

export async function loadBudgetRequestsAction(cycleId: string): Promise<BudgetActionResult<BudgetRequestRow[]>> {
  if (!isValidUuid(cycleId)) return { success: false, error: "budget.errors.notFound" };
  return call("budget_cycle_requests", { p_cycle: cycleId }, mapBudgetRequests);
}

export async function loadBudgetRequestAction(requestId: string): Promise<BudgetActionResult<BudgetRequestDetail>> {
  if (!isValidUuid(requestId)) return { success: false, error: "budget.errors.notFound" };
  return call("budget_request_detail", { p_request: requestId }, mapBudgetDetail);
}

export async function saveBudgetRequestAction(
  requestId: string,
  lines: { coa_id: string; amounts: number[]; comment: string | null }[]
): Promise<BudgetActionResult<void>> {
  if (!isValidUuid(requestId) || !Array.isArray(lines) || lines.length > 1000) return bad();
  if (!lines.every((l) => isValidUuid(l.coa_id) && validMonths(l.amounts) && (l.comment === null || (typeof l.comment === "string" && l.comment.length <= 500)))) return bad();
  return call("budget_save_request", { p_request: requestId, p_lines: lines }, none);
}

export async function submitBudgetRequestAction(requestId: string): Promise<BudgetActionResult<void>> {
  if (!isValidUuid(requestId)) return { success: false, error: "budget.errors.notFound" };
  return call("budget_submit_request", { p_request: requestId }, none);
}

export async function approveBudgetRequestAction(requestId: string): Promise<BudgetActionResult<void>> {
  if (!isValidUuid(requestId)) return { success: false, error: "budget.errors.notFound" };
  return call("budget_approve_request", { p_request: requestId }, none);
}

export async function cutBudgetRequestAction(requestId: string, lines: { coa_id: string; amounts: number[] }[], reason: string): Promise<BudgetActionResult<void>> {
  if (!isValidUuid(requestId) || !Array.isArray(lines) || lines.length === 0 || lines.length > 1000) return bad();
  if (!lines.every((l) => isValidUuid(l.coa_id) && validMonths(l.amounts))) return bad();
  return call("budget_cut_request", { p_request: requestId, p_lines: lines, p_reason: reason.slice(0, 1000) || null }, none);
}

export async function returnBudgetRequestAction(requestId: string, reason: string): Promise<BudgetActionResult<void>> {
  if (!isValidUuid(requestId)) return { success: false, error: "budget.errors.notFound" };
  if (!reason.trim()) return { success: false, error: "budget.errors.reasonRequired" };
  return call("budget_return_request", { p_request: requestId, p_reason: reason.slice(0, 1000) }, none);
}

export async function setBudgetRequestRevenueAction(requestId: string, on: boolean): Promise<BudgetActionResult<void>> {
  if (!isValidUuid(requestId)) return { success: false, error: "budget.errors.notFound" };
  return call("budget_set_request_revenue", { p_request: requestId, p_on: on === true }, none);
}

export async function loadBudgetControlAction(): Promise<BudgetActionResult<BudgetControlRow[]>> {
  return call("budget_control_list", undefined, mapBudgetControl);
}

export async function setBudgetControlAction(coaId: string, mode: string, period: string): Promise<BudgetActionResult<void>> {
  if (!isValidUuid(coaId) || !(BUDGET_CONTROL_MODES as readonly string[]).includes(mode) || !(BUDGET_CONTROL_PERIODS as readonly string[]).includes(period)) {
    return { success: false, error: "budget.errors.control" };
  }
  return call("budget_set_control", { p_coa: coaId, p_mode: mode, p_period: period }, none);
}
