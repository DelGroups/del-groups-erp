/**
 * CC-4 (COST_CENTERS): give old posted documents a Şöbə / Layihə in bulk. Pure helpers of the tool page: the
 * filters in the URL, the rows of cc_unassigned_documents, the totals per document type, the list sent to
 * cc_assign_documents / cc_assign_preview (20270113100000_cost_centers_assign.sql) and the preview summary.
 */
import type { CcDimensions } from "./costCenters";

export type AssignKind = "expense" | "sale" | "purchase" | "payroll";
export const ASSIGN_KINDS: readonly AssignKind[] = ["expense", "sale", "purchase", "payroll"];
export type SuggestionSource = "document" | "warehouse" | "employee";

export interface AssignQuery {
  from: string;
  to: string;
  kind: AssignKind | "";
  partnerId: string;
  coaId: string;
  warehouseId: string;
}

export interface UnassignedDoc {
  kind: AssignKind;
  id: string;
  docNo: string;
  docDate: string;
  partnerName: string | null;
  warehouseName: string | null;
  employeeName: string | null;
  lineCount: number;
  revenue: number;
  cost: number;
  closedPeriod: boolean;
  suggestedDepartmentId: string | null;
  suggestedSplitRuleId: string | null;
  suggestionSource: SuggestionSource | null;
}

/** Same document key everywhere (selection, grid rows). */
export const docKey = (d: { kind: string; id: string }) => `${d.kind}:${d.id}`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[0-9a-f-]{36}$/i;

/** Default period: the start of the year three years back to today, so old documents show at once. */
export function defaultAssignFrom(today: string): string {
  return `${Number(today.slice(0, 4)) - 3}-01-01`;
}

export function parseAssignQuery(params: { get(name: string): string | null }, today: string): AssignQuery {
  const day = (v: string | null, fallback: string) => (v && DAY.test(v) ? v : fallback);
  const id = (v: string | null) => (v && ID.test(v) ? v : "");
  let from = day(params.get("from"), defaultAssignFrom(today));
  const to = day(params.get("to"), today);
  if (from > to) from = to;
  const kind = params.get("kind") ?? "";
  return {
    from,
    to,
    kind: (ASSIGN_KINDS as readonly string[]).includes(kind) ? (kind as AssignKind) : "",
    partnerId: id(params.get("partner")),
    coaId: id(params.get("account")),
    warehouseId: id(params.get("warehouse")),
  };
}

export function assignQueryString(q: AssignQuery, today: string): string {
  const p = new URLSearchParams();
  if (q.from !== defaultAssignFrom(today)) p.set("from", q.from);
  if (q.to !== today) p.set("to", q.to);
  if (q.kind) p.set("kind", q.kind);
  if (q.partnerId) p.set("partner", q.partnerId);
  if (q.coaId) p.set("account", q.coaId);
  if (q.warehouseId) p.set("warehouse", q.warehouseId);
  return p.toString();
}

export function mapUnassignedDocs(data: unknown): UnassignedDoc[] {
  if (!Array.isArray(data)) return [];
  const out: UnassignedDoc[] = [];
  for (const r of data as Record<string, unknown>[]) {
    const kind = String(r.kind ?? "") as AssignKind;
    if (!ASSIGN_KINDS.includes(kind)) continue;
    const source = String(r.suggestion_source ?? "");
    out.push({
      kind,
      id: String(r.document_id ?? ""),
      docNo: String(r.doc_no ?? ""),
      docDate: String(r.doc_date ?? ""),
      partnerName: r.partner_name ? String(r.partner_name) : null,
      warehouseName: r.warehouse_name ? String(r.warehouse_name) : null,
      employeeName: r.employee_name ? String(r.employee_name) : null,
      lineCount: Number(r.line_count) || 0,
      revenue: Number(r.revenue) || 0,
      cost: Number(r.cost) || 0,
      closedPeriod: r.closed_period === true,
      suggestedDepartmentId: r.suggested_department_id ? String(r.suggested_department_id) : null,
      suggestedSplitRuleId: r.suggested_split_rule_id ? String(r.suggested_split_rule_id) : null,
      suggestionSource: source === "document" || source === "warehouse" || source === "employee" ? source : null,
    });
  }
  return out;
}

export interface KindTotal {
  kind: AssignKind;
  count: number;
  revenue: number;
  cost: number;
}

/** Counts and amounts of unassigned P&L per document type (always all four, in a fixed order). */
export function totalsByKind(docs: readonly UnassignedDoc[]): KindTotal[] {
  return ASSIGN_KINDS.map((kind) => {
    let count = 0;
    let rev = 0;
    let cost = 0;
    for (const d of docs) {
      if (d.kind !== kind) continue;
      count += 1;
      rev += Math.round(d.revenue * 100);
      cost += Math.round(d.cost * 100);
    }
    return { kind, count, revenue: rev / 100, cost: cost / 100 };
  });
}

export type AssignMode = "suggested" | "one";

export interface AssignDocArg {
  kind: AssignKind;
  id: string;
  department_id?: string;
  split_rule_id?: string;
}

/**
 * The p_docs argument. "suggested": each document carries its own suggestion (documents without one are left out
 * and counted); "one": the batch's Şöbə / rule applies to all. Closed periods are left out (the server skips them too).
 */
export function buildAssignDocs(docs: readonly UnassignedDoc[], mode: AssignMode): { docs: AssignDocArg[]; withoutSuggestion: number; closed: number } {
  const out: AssignDocArg[] = [];
  let withoutSuggestion = 0;
  let closed = 0;
  for (const d of docs) {
    if (d.closedPeriod) {
      closed += 1;
      continue;
    }
    if (mode === "one") {
      out.push({ kind: d.kind, id: d.id });
    } else if (d.suggestedSplitRuleId) {
      out.push({ kind: d.kind, id: d.id, split_rule_id: d.suggestedSplitRuleId });
    } else if (d.suggestedDepartmentId) {
      out.push({ kind: d.kind, id: d.id, department_id: d.suggestedDepartmentId });
    } else {
      withoutSuggestion += 1;
    }
  }
  return { docs: out, withoutSuggestion, closed };
}

/** The i18n key of what is missing before a preview, or null when it can go. */
export function assignChoiceError(mode: AssignMode, dims: CcDimensions, docCount: number): string | null {
  if (docCount === 0) return "costCenters.assign.errors.noneSelected";
  if (mode === "one" && !dims.departmentId && !dims.splitRuleId && !dims.projectId) return "costCenters.assign.errors.chooseTarget";
  return null;
}

export type AssignStatus = "ok" | "nothing" | "notFound" | "periodClosed";

export interface AssignDocResult {
  kind: AssignKind;
  id: string;
  status: AssignStatus;
  lines: number;
  parts: number;
  amount: number;
}

export interface AssignResult {
  batchId: string | null;
  documents: number;
  lines: number;
  results: AssignDocResult[];
}

export function mapAssignResult(data: unknown): AssignResult {
  const r = (data ?? {}) as Record<string, unknown>;
  const results = Array.isArray(r.results) ? (r.results as Record<string, unknown>[]) : [];
  return {
    batchId: r.batch_id ? String(r.batch_id) : null,
    documents: Number(r.documents) || 0,
    lines: Number(r.lines) || 0,
    results: results.map((x) => ({
      kind: String(x.kind) as AssignKind,
      id: String(x.id),
      status: (["ok", "nothing", "notFound", "periodClosed"].includes(String(x.status)) ? String(x.status) : "nothing") as AssignStatus,
      lines: Number(x.lines) || 0,
      parts: Number(x.parts) || 0,
      amount: Number(x.amount) || 0,
    })),
  };
}

export interface PreviewSummary {
  ok: number;
  nothing: number;
  periodClosed: number;
  notFound: number;
  lines: number;
  parts: number;
  amount: number;
}

export function summarizePreview(r: AssignResult): PreviewSummary {
  const s: PreviewSummary = { ok: 0, nothing: 0, periodClosed: 0, notFound: 0, lines: 0, parts: 0, amount: 0 };
  let cents = 0;
  for (const x of r.results) {
    s[x.status] += 1;
    s.lines += x.lines;
    s.parts += x.parts;
    cents += Math.round(x.amount * 100);
  }
  s.amount = cents / 100;
  return s;
}

export interface AssignBatch {
  id: string;
  createdAt: string;
  createdByName: string | null;
  departmentName: string | null;
  ruleName: string | null;
  projectName: string | null;
  perDocument: boolean;
  overwrite: boolean;
  documentCount: number;
  lineCount: number;
  undoneAt: string | null;
}
