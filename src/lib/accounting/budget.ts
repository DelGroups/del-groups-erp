/**
 * B1 (BUDGET): types, mappers and the grid math of the yearly budget (20270114100000_budget_cycle.sql). Pure: no
 * React, no Supabase, so node tests cover it.
 */

export const BUDGET_CYCLE_STATUSES = ["draft", "collecting", "review", "approved", "locked"] as const;
export type BudgetCycleStatus = (typeof BUDGET_CYCLE_STATUSES)[number];
export const BUDGET_REQUEST_STATUSES = ["draft", "submitted", "returned", "approved"] as const;
export type BudgetRequestStatus = (typeof BUDGET_REQUEST_STATUSES)[number];
export type BudgetSection = "revenue" | "cogs" | "expense";
export const BUDGET_CONTROL_MODES = ["display", "warn", "block"] as const;
export type BudgetControlMode = (typeof BUDGET_CONTROL_MODES)[number];
export const BUDGET_CONTROL_PERIODS = ["monthly", "yearly"] as const;
export type BudgetControlPeriod = (typeof BUDGET_CONTROL_PERIODS)[number];

export const MONTHS = 12;
export type Months = number[];

/** The moves of a cycle the server allows (budget_set_cycle_status), in the order the buttons show. */
export const CYCLE_TRANSITIONS: Readonly<Record<BudgetCycleStatus, readonly BudgetCycleStatus[]>> = {
  draft: ["collecting"],
  collecting: ["review"],
  review: ["approved", "collecting"],
  approved: ["locked", "review"],
  locked: [],
};

export interface BudgetAccess {
  canManage: boolean;
  canApprove: boolean;
  headUnits: string[];
}

export interface BudgetCycle {
  id: string;
  fiscalYear: number;
  name: string;
  status: BudgetCycleStatus;
  deadline: string | null;
  note: string | null;
  versionNo: number | null;
  requests: number;
  submitted: number;
  approved: number;
  returned: number;
}

export interface BudgetRequestRow {
  requestId: string;
  departmentId: string;
  departmentName: string;
  headName: string | null;
  status: BudgetRequestStatus;
  revenueTargets: boolean;
  expenseTotal: number;
  revenueTotal: number;
  lastYearExpense: number;
  lastYearRevenue: number;
  submittedAt: string | null;
  decidedAt: string | null;
  returnReason: string | null;
  canEdit: boolean;
}

export interface BudgetLine {
  coaId: string;
  code: string;
  name: string;
  nameI18n: Record<string, string> | null;
  section: BudgetSection;
  amounts: Months;
  original: Months | null;
  comment: string;
  actual: Months;
}

export interface BudgetHistoryEntry {
  id: number;
  action: string;
  oldStatus: string | null;
  newStatus: string | null;
  reason: string | null;
  oldTotal: number | null;
  newTotal: number | null;
  at: string;
  actorName: string | null;
}

export interface BudgetRequestDetail {
  id: string;
  cycleId: string;
  cycleName: string;
  fiscalYear: number;
  cycleStatus: BudgetCycleStatus;
  deadline: string | null;
  departmentId: string;
  departmentName: string;
  headName: string | null;
  status: BudgetRequestStatus;
  revenueTargets: boolean;
  returnReason: string | null;
  canEdit: boolean;
  canDecide: boolean;
  canReturn: boolean;
  canManage: boolean;
  lines: BudgetLine[];
  history: BudgetHistoryEntry[];
}

export interface BudgetControlRow {
  coaId: string;
  code: string;
  name: string;
  section: BudgetSection;
  mode: BudgetControlMode;
  period: BudgetControlPeriod;
}

// ─── Mappers ──────────────────────────────────────────────────────────────────────────────────────────────────
type Row = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => (v == null ? null : num(v));
const bool = (v: unknown): boolean => v === true;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v.filter((r) => r && typeof r === "object") as Row[]) : []);
const pick = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);
const section = (v: unknown): BudgetSection => pick(v, ["revenue", "cogs", "expense"] as const, "expense");

/** Twelve numbers, whatever came in (missing months are 0). */
export function toMonths(v: unknown): Months {
  const a = Array.isArray(v) ? v : [];
  return Array.from({ length: MONTHS }, (_, i) => round2(num(a[i])));
}

export function mapBudgetAccess(v: unknown): BudgetAccess {
  const r = (v && typeof v === "object" ? v : {}) as Row;
  return {
    canManage: bool(r.can_manage),
    canApprove: bool(r.can_approve),
    headUnits: Array.isArray(r.head_units) ? r.head_units.filter((x): x is string => typeof x === "string") : [],
  };
}

export function mapBudgetCycles(v: unknown): BudgetCycle[] {
  return rows(v).map((r) => ({
    id: str(r.id),
    fiscalYear: num(r.fiscal_year),
    name: str(r.name),
    status: pick(r.status, BUDGET_CYCLE_STATUSES, "draft"),
    deadline: strOrNull(r.request_deadline),
    note: strOrNull(r.note),
    versionNo: numOrNull(r.version_no),
    requests: num(r.requests),
    submitted: num(r.submitted),
    approved: num(r.approved),
    returned: num(r.returned),
  }));
}

export function mapBudgetRequests(v: unknown): BudgetRequestRow[] {
  return rows(v).map((r) => ({
    requestId: str(r.request_id),
    departmentId: str(r.department_id),
    departmentName: str(r.department_name),
    headName: strOrNull(r.head_name),
    status: pick(r.status, BUDGET_REQUEST_STATUSES, "draft"),
    revenueTargets: bool(r.revenue_targets),
    expenseTotal: num(r.expense_total),
    revenueTotal: num(r.revenue_total),
    lastYearExpense: num(r.last_year_expense),
    lastYearRevenue: num(r.last_year_revenue),
    submittedAt: strOrNull(r.submitted_at),
    decidedAt: strOrNull(r.decided_at),
    returnReason: strOrNull(r.return_reason),
    canEdit: bool(r.can_edit),
  }));
}

export function mapBudgetDetail(v: unknown): BudgetRequestDetail {
  const root = (v && typeof v === "object" ? v : {}) as Row;
  const r = (root.request && typeof root.request === "object" ? root.request : {}) as Row;
  return {
    id: str(r.id),
    cycleId: str(r.cycle_id),
    cycleName: str(r.cycle_name),
    fiscalYear: num(r.fiscal_year),
    cycleStatus: pick(r.cycle_status, BUDGET_CYCLE_STATUSES, "draft"),
    deadline: strOrNull(r.deadline),
    departmentId: str(r.department_id),
    departmentName: str(r.department_name),
    headName: strOrNull(r.head_name),
    status: pick(r.status, BUDGET_REQUEST_STATUSES, "draft"),
    revenueTargets: bool(r.revenue_targets),
    returnReason: strOrNull(r.return_reason),
    canEdit: bool(r.can_edit),
    canDecide: bool(r.can_decide),
    canReturn: bool(r.can_return),
    canManage: bool(r.can_manage),
    lines: rows(root.rows).map((l) => ({
      coaId: str(l.coa_id),
      code: str(l.code),
      name: str(l.name),
      nameI18n: l.name_i18n && typeof l.name_i18n === "object" ? (l.name_i18n as Record<string, string>) : null,
      section: section(l.section),
      amounts: toMonths(l.amounts),
      original: Array.isArray(l.original) ? toMonths(l.original) : null,
      comment: str(l.comment),
      actual: toMonths(l.actual),
    })),
    history: rows(root.history).map((h) => ({
      id: num(h.id),
      action: str(h.action),
      oldStatus: strOrNull(h.old_status),
      newStatus: strOrNull(h.new_status),
      reason: strOrNull(h.reason),
      oldTotal: numOrNull(h.old_total),
      newTotal: numOrNull(h.new_total),
      at: str(h.at),
      actorName: strOrNull(h.actor_name),
    })),
  };
}

export function mapBudgetControl(v: unknown): BudgetControlRow[] {
  return rows(v).map((r) => ({
    coaId: str(r.coa_id),
    code: str(r.code),
    name: str(r.name),
    section: section(r.section),
    mode: pick(r.mode, BUDGET_CONTROL_MODES, "display"),
    period: pick(r.period, BUDGET_CONTROL_PERIODS, "yearly"),
  }));
}

// ─── Grid math ────────────────────────────────────────────────────────────────────────────────────────────────
export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Sum of the twelve months of a row. */
export function rowTotal(months: readonly number[]): number {
  return round2(months.reduce((s, x) => s + (Number.isFinite(x) ? x : 0), 0));
}

/** Month totals of the rows (the totals row). */
export function monthTotals(lines: readonly { amounts: readonly number[] }[]): Months {
  const out = Array.from({ length: MONTHS }, () => 0);
  for (const l of lines) for (let i = 0; i < MONTHS; i++) out[i] += Number.isFinite(l.amounts[i]) ? l.amounts[i] : 0;
  return out.map(round2);
}

/** A yearly amount spread over twelve months in cents; what does not divide goes to December. */
export function spreadEvenly(total: number): Months {
  const cents = Math.max(0, Math.round(total * 100));
  const base = Math.floor(cents / MONTHS);
  return Array.from({ length: MONTHS }, (_, i) => (i === MONTHS - 1 ? cents - base * (MONTHS - 1) : base) / 100);
}

/**
 * A yearly amount spread like last year's months (seasonality). Without last year's amounts (or with a
 * total of 0) it is spread evenly. Cents are kept; the rest goes to the largest month.
 */
export function spreadLikeLastYear(total: number, lastYear: readonly number[]): Months {
  const weights = Array.from({ length: MONTHS }, (_, i) => Math.max(0, Number.isFinite(lastYear[i]) ? lastYear[i] : 0));
  const sum = weights.reduce((s, x) => s + x, 0);
  if (sum <= 0) return spreadEvenly(total);
  const cents = Math.max(0, Math.round(total * 100));
  const parts = weights.map((w) => Math.floor((cents * w) / sum));
  const rest = cents - parts.reduce((s, x) => s + x, 0);
  parts[weights.indexOf(Math.max(...weights))] += rest;
  return parts.map((c) => c / 100);
}

/** Last year's months as the new amounts (negative actuals, e.g. refunds, become 0). */
export function copyLastYear(lastYear: readonly number[]): Months {
  return Array.from({ length: MONTHS }, (_, i) => round2(Math.max(0, Number.isFinite(lastYear[i]) ? lastYear[i] : 0)));
}

/** Every month changed by a percentage (+10 or −5); never below 0. */
export function adjustByPercent(months: readonly number[], percent: number): Months {
  const f = 1 + (Number.isFinite(percent) ? percent : 0) / 100;
  return Array.from({ length: MONTHS }, (_, i) => round2(Math.max(0, (Number.isFinite(months[i]) ? months[i] : 0) * f)));
}

/** Change against last year: amount and percentage (null when last year was 0). */
export function diffVsLastYear(planned: number, lastYear: number): { amount: number; percent: number | null } {
  const amount = round2(planned - lastYear);
  return { amount, percent: lastYear === 0 ? null : round2((amount / Math.abs(lastYear)) * 100) };
}

/** A CEO cut is valid when no month goes up or below 0 and at least one month goes down. */
export function cutError(before: readonly number[], after: readonly number[]): "cutIncrease" | "negative" | "nothingCut" | null {
  let changed = false;
  for (let i = 0; i < MONTHS; i++) {
    if (after[i] < 0) return "negative";
    if (round2(after[i]) > round2(before[i])) return "cutIncrease";
    if (round2(after[i]) !== round2(before[i])) changed = true;
  }
  return changed ? null : "nothingCut";
}

/** The rows grouped as in the P&L: revenue, cost of sales, expenses; each by account code. */
export function groupBySection<L extends { section: BudgetSection; code: string }>(lines: readonly L[]): { section: BudgetSection; lines: L[] }[] {
  const order: BudgetSection[] = ["revenue", "cogs", "expense"];
  return order
    .map((s) => ({ section: s, lines: lines.filter((l) => l.section === s).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true })) }))
    .filter((g) => g.lines.length > 0);
}

/** What budget_save_request takes: rows with an amount or a comment. */
export function linesForSave(lines: readonly BudgetLine[]): { coa_id: string; amounts: number[]; comment: string | null }[] {
  return lines
    .filter((l) => rowTotal(l.amounts) > 0 || l.comment.trim() !== "")
    .map((l) => ({ coa_id: l.coaId, amounts: l.amounts.map(round2), comment: l.comment.trim() || null }));
}

/** What budget_cut_request takes: only the lines the CEO lowered. */
export function linesForCut(before: readonly BudgetLine[], after: readonly BudgetLine[]): { coa_id: string; amounts: number[] }[] {
  const old = new Map(before.map((l) => [l.coaId, l.amounts]));
  return after
    .filter((l) => {
      const o = old.get(l.coaId);
      return o && l.amounts.some((x, i) => round2(x) !== round2(o[i]));
    })
    .map((l) => ({ coa_id: l.coaId, amounts: l.amounts.map(round2) }));
}

/** KPIs of the CEO board. */
export function boardTotals(list: readonly BudgetRequestRow[]): { requested: number; lastYear: number; revenue: number; approved: number; withLines: number } {
  let requested = 0;
  let lastYear = 0;
  let revenue = 0;
  let approved = 0;
  let withLines = 0;
  for (const r of list) {
    requested += r.expenseTotal;
    lastYear += r.lastYearExpense;
    revenue += r.revenueTotal;
    if (r.status === "approved") approved++;
    if (r.status !== "draft" || r.expenseTotal > 0 || r.revenueTotal > 0) withLines++;
  }
  return { requested: round2(requested), lastYear: round2(lastYear), revenue: round2(revenue), approved, withLines };
}

/** The i18n key of a server error message (budget.errors.*), or null. */
export function budgetErrorKey(message: string | null | undefined): string | null {
  const m = /budget\.errors\.[A-Za-z]+/.exec(message ?? "");
  return m ? m[0] : null;
}

export const CHIP_TONE: Readonly<Record<BudgetRequestStatus | BudgetCycleStatus, "neutral" | "info" | "warning" | "success" | "brand">> = {
  draft: "neutral",
  submitted: "info",
  returned: "warning",
  approved: "success",
  collecting: "info",
  review: "brand",
  locked: "neutral",
};
