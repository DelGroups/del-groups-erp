/**
 * PARTY-5: the rows of public.merge_parties / unmerge_parties / party_merge_runs
 * (supabase/migrations/20261231120000_party_merge.sql) as the admin screen shows them. Pure, so
 * `node --test` covers it.
 */
import type { PartyReportRow } from "@/lib/partners/partyReport";

export interface MergeStepRow {
  runId: string | null;
  /** target (fill / add_role), customers, suppliers, partners, source. */
  step: string;
  /** fill, add_role, relink, move, keep_row, remove_row, retire. */
  action: string;
  table: string | null;
  column: string | null;
  rows: number;
  detail: string | null;
}

export interface UnmergeRow {
  /** restore, restore_row or conflict. */
  action: string;
  table: string | null;
  rowId: string | null;
  column: string | null;
  detail: string | null;
}

export interface MergeRun {
  runId: string;
  mergedAt: string;
  sourceId: string | null;
  sourceName: string;
  targetId: string | null;
  targetName: string;
  changes: number;
  undone: number;
}

export interface MergeSummary {
  /** Documents and other rows moved to the survivor. */
  moved: number;
  /** Details the survivor takes from the other card. */
  filled: number;
  roles: number;
  /** Customer / supplier rows removed after their documents moved. */
  removed: number;
  /** Customer / supplier rows kept (opening balance, or rows still point at them). */
  kept: number;
  /** Where the moved rows are, biggest first. */
  tables: { table: string; column: string; rows: number }[];
}

const text = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s : null;
};
const count = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

export function mapMergeStepRow(raw: Record<string, unknown>): MergeStepRow {
  return {
    runId: text(raw.run_id),
    step: text(raw.step) ?? "",
    action: text(raw.action) ?? "",
    table: text(raw.table_name),
    column: text(raw.column_name),
    rows: count(raw.rows),
    detail: text(raw.detail),
  };
}

export function mapUnmergeRow(raw: Record<string, unknown>): UnmergeRow {
  return {
    action: text(raw.action) ?? "",
    table: text(raw.table_name),
    rowId: text(raw.row_id),
    column: text(raw.column_name),
    detail: text(raw.detail),
  };
}

export function mapMergeRun(raw: Record<string, unknown>): MergeRun | null {
  const runId = text(raw.run_id);
  if (!runId) return null;
  return {
    runId,
    mergedAt: text(raw.merged_at) ?? "",
    sourceId: text(raw.source_id),
    sourceName: text(raw.source_name) ?? "",
    targetId: text(raw.target_id),
    targetName: text(raw.target_name) ?? "",
    changes: count(raw.changes),
    undone: count(raw.undone),
  };
}

/** A run is undone when every change of it was put back. */
export const isRunUndone = (run: MergeRun): boolean => run.changes > 0 && run.undone >= run.changes;

export function summarizeMerge(rows: readonly MergeStepRow[]): MergeSummary {
  const summary: MergeSummary = { moved: 0, filled: 0, roles: 0, removed: 0, kept: 0, tables: [] };
  const tables = new Map<string, { table: string; column: string; rows: number }>();
  for (const row of rows) {
    if (row.action === "move") {
      summary.moved += row.rows;
      const key = `${row.table}.${row.column}`;
      const entry = tables.get(key) ?? { table: row.table ?? "", column: row.column ?? "", rows: 0 };
      entry.rows += row.rows;
      tables.set(key, entry);
    } else if (row.action === "fill") summary.filled += 1;
    else if (row.action === "add_role") summary.roles += 1;
    else if (row.action === "remove_row") summary.removed += 1;
    else if (row.action === "keep_row") summary.kept += 1;
  }
  summary.tables = [...tables.values()].filter((t) => t.rows > 0).sort((a, b) => b.rows - a.rows || a.table.localeCompare(b.table));
  return summary;
}

export function summarizeUnmerge(rows: readonly UnmergeRow[]): { restored: number; conflicts: number } {
  let restored = 0;
  let conflicts = 0;
  for (const row of rows) {
    if (row.action === "conflict") conflicts += 1;
    else if (row.action === "restore" || row.action === "restore_row") restored += 1;
  }
  return { restored, conflicts };
}

export interface MergePlan {
  targetId: string;
  /** The other cards of the group, once each. */
  sources: { partnerId: string; name: string }[];
  /** Group rows without a partner card: they cannot be merged until linked (PARTY-3). */
  unlinked: PartyReportRow[];
}

/** What merging a duplicate group into the chosen row's partner card would merge. */
export function planGroupMerge(groupRows: readonly PartyReportRow[], target: PartyReportRow): MergePlan | null {
  if (!target.partnerId) return null;
  const seen = new Set<string>([target.partnerId]);
  const sources: MergePlan["sources"] = [];
  const unlinked: PartyReportRow[] = [];
  for (const row of groupRows) {
    if (!row.partnerId) {
      unlinked.push(row);
      continue;
    }
    if (seen.has(row.partnerId)) continue;
    seen.add(row.partnerId);
    sources.push({ partnerId: row.partnerId, name: row.name });
  }
  return { targetId: target.partnerId, sources, unlinked };
}
