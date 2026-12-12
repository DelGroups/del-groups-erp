/**
 * CC-3 (COST_CENTERS): the profit and loss report by Şöbə (department) or Layihə (project). Pure helpers: the
 * query in the URL, the matrix the page and the Excel file show (one column per Şöbə / Layihə, a "not assigned"
 * column, a total column), the unit tree of the filter and the Excel sheet. The amounts come from
 * cc_pl_by_dimension (20270112100000_cost_centers_pl.sql), which classifies accounts exactly like the existing P&L
 * (get_gl_pl_summary), so the total column equals that P&L.
 */
import { XLSX_FORMATS, type XlsxCell } from "@/lib/export/exportXlsx";

export type PlDimension = "department" | "project";
export type PlSection = "revenue" | "cogs" | "expense";
export const PL_SECTIONS: readonly PlSection[] = ["revenue", "cogs", "expense"];

/** One row of cc_pl_by_dimension. dimensionId null = no Şöbə / Layihə on the line. */
export interface PlRow {
  section: PlSection;
  coaId: string;
  coaCode: string;
  coaName: string;
  dimensionId: string | null;
  dimensionName: string | null;
  amount: number;
}

export interface PlQuery {
  from: string;
  to: string;
  dimension: PlDimension;
  unitId: string;
  projectId: string;
}

/** Key of the "not assigned" column; every other column is keyed by its id. */
export const UNASSIGNED = "__none__";
/** Key of the total column. */
export const TOTAL = "__total__";

export interface PlColumn {
  key: string;
  /** null for the "not assigned" column. */
  id: string | null;
  name: string;
}

export type PlValues = Record<string, number>;

export interface PlAccountLine {
  coaId: string;
  code: string;
  name: string;
  values: PlValues;
}

export interface PlSectionBlock {
  section: PlSection;
  accounts: PlAccountLine[];
  totals: PlValues;
}

export interface PlMatrix {
  columns: PlColumn[];
  sections: PlSectionBlock[];
  grossProfit: PlValues;
  netProfit: PlValues;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[0-9a-f-]{36}$/i;

/** Money in whole cents while adding, so a long column never drifts. */
const toCents = (v: number) => Math.round((Number(v) || 0) * 100);
const fromCents = (c: number) => c / 100;

function monthStart(today: string): string {
  return `${today.slice(0, 7)}-01`;
}

/** The query from the URL: period (default this month to today), dimension, unit, project. */
export function parsePlQuery(params: { get(name: string): string | null }, today: string): PlQuery {
  const day = (v: string | null, fallback: string) => (v && DAY.test(v) ? v : fallback);
  let from = day(params.get("from"), monthStart(today));
  const to = day(params.get("to"), today);
  if (from > to) from = to;
  const dim = params.get("by");
  const id = (v: string | null) => (v && ID.test(v) ? v : "");
  return {
    from,
    to,
    dimension: dim === "project" ? "project" : "department",
    unitId: id(params.get("unit")),
    projectId: id(params.get("project")),
  };
}

/** The URL query of a report view; defaults are left out. */
export function plQueryString(q: PlQuery, today: string): string {
  const p = new URLSearchParams();
  if (q.from !== monthStart(today)) p.set("from", q.from);
  if (q.to !== today) p.set("to", q.to);
  if (q.dimension === "project") p.set("by", "project");
  if (q.unitId) p.set("unit", q.unitId);
  if (q.projectId) p.set("project", q.projectId);
  return p.toString();
}

/** cc_pl_by_dimension's rows, typed. Unknown sections are dropped. */
export function mapPlRows(data: unknown): PlRow[] {
  if (!Array.isArray(data)) return [];
  const out: PlRow[] = [];
  for (const raw of data as Record<string, unknown>[]) {
    const section = String(raw.section ?? "") as PlSection;
    if (!PL_SECTIONS.includes(section)) continue;
    out.push({
      section,
      coaId: String(raw.coa_id ?? ""),
      coaCode: String(raw.coa_code ?? ""),
      coaName: String(raw.coa_name ?? ""),
      dimensionId: raw.dimension_id ? String(raw.dimension_id) : null,
      dimensionName: raw.dimension_name ? String(raw.dimension_name) : null,
      amount: Number(raw.amount) || 0,
    });
  }
  return out;
}

/**
 * The report matrix: a column per Şöbə / Layihə that has an amount (by name), then "not assigned" (always shown,
 * so an empty one says every line has a Şöbə), then the total. Accounts by code inside each section; gross profit =
 * revenue − cost of sales, net profit = gross profit − expenses, as on the existing P&L.
 */
export function buildPlMatrix(rows: readonly PlRow[], unassignedLabel: string, locale = "az"): PlMatrix {
  const names = new Map<string, string>();
  for (const r of rows) if (r.dimensionId) names.set(r.dimensionId, r.dimensionName || r.dimensionId);
  const columns: PlColumn[] = [...names.entries()]
    .sort((a, b) => a[1].localeCompare(b[1], locale) || a[0].localeCompare(b[0]))
    .map(([id, name]) => ({ key: id, id, name }));
  columns.push({ key: UNASSIGNED, id: null, name: unassignedLabel });
  const keys = [...columns.map((c) => c.key), TOTAL];
  const zero = (): Record<string, number> => Object.fromEntries(keys.map((k) => [k, 0]));

  const blocks = new Map<PlSection, Map<string, { line: PlAccountLine; cents: Record<string, number> }>>();
  for (const s of PL_SECTIONS) blocks.set(s, new Map());
  for (const r of rows) {
    const block = blocks.get(r.section)!;
    let acc = block.get(r.coaId);
    if (!acc) {
      acc = { line: { coaId: r.coaId, code: r.coaCode, name: r.coaName, values: {} }, cents: zero() };
      block.set(r.coaId, acc);
    }
    const c = toCents(r.amount);
    acc.cents[r.dimensionId ?? UNASSIGNED] += c;
    acc.cents[TOTAL] += c;
  }

  const sectionCents: Record<PlSection, Record<string, number>> = { revenue: zero(), cogs: zero(), expense: zero() };
  const sections: PlSectionBlock[] = PL_SECTIONS.map((section) => {
    const accounts = [...blocks.get(section)!.values()]
      .sort((a, b) => a.line.code.localeCompare(b.line.code, undefined, { numeric: true }))
      .map(({ line, cents }) => {
        for (const k of keys) sectionCents[section][k] += cents[k];
        return { ...line, values: Object.fromEntries(keys.map((k) => [k, fromCents(cents[k])])) };
      });
    return { section, accounts, totals: Object.fromEntries(keys.map((k) => [k, fromCents(sectionCents[section][k])])) };
  });
  const grossProfit: PlValues = {};
  const netProfit: PlValues = {};
  for (const k of keys) {
    const gross = sectionCents.revenue[k] - sectionCents.cogs[k];
    grossProfit[k] = fromCents(gross);
    netProfit[k] = fromCents(gross - sectionCents.expense[k]);
  }
  return { columns, sections, grossProfit, netProfit };
}

/** True when every row's total equals the sum of its columns (it always should; the tests check it). */
export function columnsAddUp(m: PlMatrix): boolean {
  const lines: PlValues[] = [...m.sections.flatMap((s) => [...s.accounts.map((a) => a.values), s.totals]), m.grossProfit, m.netProfit];
  return lines.every((v) => toCents(v[TOTAL]) === m.columns.reduce((sum, c) => sum + toCents(v[c.key]), 0));
}

// ── Unit tree of the filter ────────────────────────────────────────────────

export interface PlUnit {
  id: string;
  name: string;
  parentId: string | null;
}

/** Units in tree order (children under their parent, by name) with their depth, for an indented list. */
export function unitTree(units: readonly PlUnit[], locale = "az"): (PlUnit & { depth: number })[] {
  const ids = new Set(units.map((u) => u.id));
  const children = new Map<string | null, PlUnit[]>();
  for (const u of units) {
    const parent = u.parentId && ids.has(u.parentId) ? u.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), u]);
  }
  const out: (PlUnit & { depth: number })[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const u of (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name, locale))) {
      if (seen.has(u.id)) continue;
      seen.add(u.id);
      out.push({ ...u, depth });
      walk(u.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** A unit and every unit under it (what the unit filter takes, like the SQL). */
export function unitWithDescendants(units: readonly PlUnit[], id: string): Set<string> {
  const result = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const u of units) {
      if (u.parentId && result.has(u.parentId) && !result.has(u.id)) {
        result.add(u.id);
        grew = true;
      }
    }
  }
  return result;
}

// ── Drill-down ─────────────────────────────────────────────────────────────

export interface PlCell {
  /** A column key: an id, UNASSIGNED or TOTAL. */
  column: string;
  section: PlSection | null;
  coaId: string | null;
}

/** The arguments of cc_pl_cell_lines for one cell. */
export function cellRpcArgs(q: PlQuery, cell: PlCell) {
  return {
    p_start: q.from,
    p_end: q.to,
    p_dimension: q.dimension,
    p_dimension_id: cell.column === UNASSIGNED || cell.column === TOTAL ? null : cell.column,
    p_unassigned: cell.column === UNASSIGNED,
    p_section: cell.section,
    p_coa: cell.coaId,
    p_unit: q.unitId || null,
    p_project: q.projectId || null,
  };
}

export interface PlCellLine {
  lineId: string;
  entryId: string;
  entryNo: string;
  entryDate: string;
  documentType: string | null;
  documentId: string | null;
  description: string;
  coaCode: string;
  coaName: string;
  departmentName: string | null;
  projectName: string | null;
  debit: number;
  credit: number;
  amount: number;
}

export function mapCellLines(data: unknown): PlCellLine[] {
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[]).map((r) => ({
    lineId: String(r.line_id ?? ""),
    entryId: String(r.entry_id ?? ""),
    entryNo: String(r.entry_no ?? ""),
    entryDate: String(r.entry_date ?? ""),
    documentType: r.document_type ? String(r.document_type) : null,
    documentId: r.document_id ? String(r.document_id) : null,
    description: String(r.line_memo || r.description || ""),
    coaCode: String(r.coa_code ?? ""),
    coaName: String(r.coa_name ?? ""),
    departmentName: r.department_name ? String(r.department_name) : null,
    projectName: r.project_name ? String(r.project_name) : null,
    debit: Number(r.debit) || 0,
    credit: Number(r.credit) || 0,
    amount: Number(r.amount) || 0,
  }));
}

// ── Excel ──────────────────────────────────────────────────────────────────

export interface PlSheetLabels {
  title: string;
  account: string;
  total: string;
  sections: Record<PlSection, string>;
  sectionTotals: Record<PlSection, string>;
  grossProfit: string;
  netProfit: string;
}

export interface PlSheet {
  rows: XlsxCell[][];
  widths: number[];
  /** 0-based row indexes to make bold. */
  boldRows: number[];
}

/** The report as one sheet: title, filter lines, header, sections with their accounts and totals, the profits. */
export function buildPlSheet(m: PlMatrix, labels: PlSheetLabels, filterLines: readonly [string, string][]): PlSheet {
  const text = (v: string): XlsxCell => (v ? { t: "s", v } : { t: "z" });
  const money = (v: number): XlsxCell => ({ t: "n", v: Math.round(v * 100) / 100, z: XLSX_FORMATS.money });
  const keys = [...m.columns.map((c) => c.key), TOTAL];
  const rows: XlsxCell[][] = [];
  const bold: number[] = [];
  const valueRow = (label: string, values: PlValues, isBold: boolean) => {
    if (isBold) bold.push(rows.length);
    rows.push([text(label), ...keys.map((k) => money(values[k] ?? 0))]);
  };
  bold.push(0);
  rows.push([text(labels.title)]);
  for (const [k, v] of filterLines) rows.push([text(k), text(v)]);
  rows.push([]);
  bold.push(rows.length);
  rows.push([text(labels.account), ...m.columns.map((c) => text(c.name)), text(labels.total)]);
  for (const s of m.sections) {
    bold.push(rows.length);
    rows.push([text(labels.sections[s.section])]);
    for (const a of s.accounts) valueRow(`${a.code} ${a.name}`.trim(), a.values, false);
    valueRow(labels.sectionTotals[s.section], s.totals, true);
    if (s.section === "cogs") valueRow(labels.grossProfit, m.grossProfit, true);
  }
  valueRow(labels.netProfit, m.netProfit, true);
  const widths = [0, ...keys].map((_, i) =>
    Math.min(
      i === 0 ? 48 : 22,
      Math.max(
        12,
        ...rows.map((r) => {
          const x = r[i];
          if (!x || x.t === "z") return 0;
          return x.t === "n" ? String(Math.trunc(Math.abs(Number(x.v)))).length + 5 : String(x.v).length + 2;
        })
      )
    )
  );
  return { rows, widths, boldRows: bold };
}

/** File name: pl-by-department-<from>-<to>.xlsx (or by-project). */
export function plFileName(q: Pick<PlQuery, "from" | "to" | "dimension">): string {
  return `pl-by-${q.dimension}-${q.from}-${q.to}.xlsx`;
}

/** An i18n key of a report error, else the generic one. */
export function plErrorKey(message: string | null | undefined): string {
  const m = String(message ?? "");
  const hit = m.match(/costCenters\.errors\.[A-Za-z]+/);
  return hit ? hit[0] : "costCenters.errors.reportLoad";
}
