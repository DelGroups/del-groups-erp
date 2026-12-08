// PARTY-5: merge two counterparties with a preview and an undo. The database side is checked by
// supabase/tests/party_merge.sql. These checks keep the migration's safety rules from drifting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read("supabase/migrations/20261231120000_party_merge.sql")
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join("\n");

const fnBody = (name) => {
  const a = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(a >= 0, `${name} defined`);
  const start = sql.indexOf("AS $$", a);
  return sql.slice(start, sql.indexOf("$$;", start + 5));
};

test("merge and undo preview unless asked", () => {
  assert.match(sql, /merge_parties\(p_source uuid, p_target uuid, p_apply boolean DEFAULT false\)/);
  assert.match(sql, /unmerge_parties\(p_run_id uuid, p_apply boolean DEFAULT false\)/);
  const merge = fnBody("merge_parties");
  // No run id (and so no log rows) on a preview.
  assert.match(merge, /v_run uuid := CASE WHEN p_apply THEN gen_random_uuid\(\) END;/);
  // Every write goes through the logged setter or the logged delete, inside IF p_apply.
  assert.doesNotMatch(merge, /UPDATE public\./);
  // The only delete sits in the apply block that first unlinks the source row.
  assert.equal((merge.match(/DELETE FROM/g) ?? []).length, 1);
  assert.match(merge, /IF p_apply THEN\s+PERFORM public\._party_set\('partners', p_source, v_col, 'null'::jsonb, v_run\);[\s\S]*?DELETE FROM public\.%I[\s\S]*?END IF;\s+run_id := v_run; step := k; action := 'remove_row'/);
  assert.match(merge, /INSERT INTO public\.party_migration_log[^;]*'PARTY-5', v_run, k, v_src, NULL, v_row/);
});

test("the source is kept as a deleted record pointing at the target", () => {
  const merge = fnBody("merge_parties");
  assert.match(merge, /_party_set\('partners', p_source, 'merged_into_id', to_jsonb\(p_target\), v_run\)/);
  assert.match(merge, /_party_set\('partners', p_source, 'is_deleted', 'true'::jsonb, v_run\)/);
  assert.doesNotMatch(merge, /DELETE FROM public\.partners/);
});

test("a customer or supplier with an opening balance is never removed", () => {
  const merge = fnBody("merge_parties");
  const keep = merge.indexOf("coalesce(v_opening, 0) <> 0");
  assert.ok(keep > 0 && keep < merge.indexOf("DELETE FROM public.%I"));
});

test("undo keeps values changed since and is logged as undone", () => {
  const undo = fnBody("unmerge_parties");
  assert.match(undo, /conflict/);
  assert.match(undo, /undone_at/);
  assert.match(undo, /jsonb_populate_record/);
});

test("admins only for signed-in users; closed to clients", () => {
  assert.match(fnBody("merge_parties"), /auth\.uid\(\) IS NOT NULL AND NOT public\._guard_is_admin\(\)/);
  assert.match(fnBody("unmerge_parties"), /auth\.uid\(\) IS NOT NULL AND NOT public\._guard_is_admin\(\)/);
  for (const sig of [
    "merge_parties(uuid, uuid, boolean)",
    "unmerge_parties(uuid, boolean)",
    "party_merge_runs(integer)",
    "_party_ref_columns(text)",
    "_party_move_refs(text, uuid, uuid, uuid, boolean)",
    "_party_set(text, uuid, text, jsonb, uuid)",
  ]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon, authenticated;`), sig);
    assert.ok(sql.includes(`GRANT EXECUTE ON FUNCTION public.${sig} TO service_role;`), sig);
  }
});

test("the module table is touched only through to_regclass guards", () => {
  assert.doesNotMatch(sql, /public\.consignment_partners/);
  assert.match(sql, /to_regclass\('public\.contracts'\)/);
});

test("types, preflight and CI know the migration", () => {
  const types = read("src/types/supabase.generated.ts");
  assert.match(types, /      merge_parties: \{\n        Args: \{ p_apply\?: boolean; p_source: string; p_target: string \}/);
  assert.match(types, /      unmerge_parties: \{/);
  assert.match(types, /      party_merge_runs: \{/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261231120000_party_merge/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/party_merge\.sql/);
});

// ── The admin screen's pure helpers (src/lib/partners/partyMerge.ts) ──────────────────────────────
const lib = await import("../src/lib/partners/partyMerge.ts");

const reportRow = (over) => ({
  section: "duplicate", kind: "same_voen", groupKey: "same_voen:1", entityKey: "p:x", partnerId: null, customerId: null,
  supplierId: null, consigneeIds: [], roles: [], name: "", voen: null, phone: null, documents: 0, receivable: null,
  payable: null, details: null, ...over,
});

test("a group merge plan takes each other card once and leaves out unlinked records", () => {
  const target = reportRow({ partnerId: "T", name: "Keep" });
  const rows = [
    target,
    reportRow({ partnerId: "A", name: "A1" }),
    reportRow({ partnerId: "A", name: "A2" }),
    reportRow({ partnerId: null, customerId: "C", name: "Loose" }),
    reportRow({ partnerId: "B", name: "B" }),
  ];
  const plan = lib.planGroupMerge(rows, target);
  assert.equal(plan.targetId, "T");
  assert.deepEqual(plan.sources, [{ partnerId: "A", name: "A1" }, { partnerId: "B", name: "B" }]);
  assert.equal(plan.unlinked.length, 1);
  assert.equal(lib.planGroupMerge(rows, reportRow({ partnerId: null })), null);
});

test("the preview summary counts moves, fills, roles, removed and kept rows", () => {
  const rows = [
    { run_id: null, step: "target", action: "fill", table_name: "customers", column_name: "phone", rows: 1, detail: "050" },
    { step: "target", action: "add_role", table_name: "partners", column_name: "is_supplier", rows: 1 },
    { step: "customers", action: "move", table_name: "invoices", column_name: "customer_id", rows: "3" },
    { step: "partners", action: "move", table_name: "transactions", column_name: "partner_id", rows: 5 },
    { step: "partners", action: "move", table_name: "invoices", column_name: "customer_id", rows: 1 },
    { step: "partners", action: "move", table_name: "notes", column_name: "partner_id", rows: 0 },
    { step: "customers", action: "remove_row", table_name: "customers", rows: 1 },
    { step: "suppliers", action: "keep_row", table_name: "suppliers", rows: 1, detail: "opening_balance 10" },
    { step: "source", action: "retire", table_name: "partners", column_name: "merged_into_id", rows: 1 },
  ].map(lib.mapMergeStepRow);
  const s = lib.summarizeMerge(rows);
  assert.deepEqual(
    { moved: s.moved, filled: s.filled, roles: s.roles, removed: s.removed, kept: s.kept },
    { moved: 9, filled: 1, roles: 1, removed: 1, kept: 1 },
  );
  assert.deepEqual(s.tables, [
    { table: "transactions", column: "partner_id", rows: 5 },
    { table: "invoices", column: "customer_id", rows: 4 },
  ]);
});

test("undo summary and run status", () => {
  const u = lib.summarizeUnmerge(
    [{ action: "restore" }, { action: "restore_row" }, { action: "conflict" }].map(lib.mapUnmergeRow),
  );
  assert.deepEqual(u, { restored: 2, conflicts: 1 });
  const run = lib.mapMergeRun({ run_id: "r", merged_at: "2026-12-08T10:00:00Z", source_name: "S", target_name: "T", changes: 4, undone: 4 });
  assert.equal(lib.isRunUndone(run), true);
  assert.equal(lib.isRunUndone({ ...run, undone: 1 }), false);
  assert.equal(lib.mapMergeRun({ run_id: null }), null);
});

test("the merge tools stay off unless PARTY_MERGE is true", async () => {
  const { isPartyMergeEnabled } = await import("../src/lib/features/partyMerge.ts");
  assert.equal(isPartyMergeEnabled({}), false);
  assert.equal(isPartyMergeEnabled({ PARTY_MERGE: "false" }), false);
  assert.equal(isPartyMergeEnabled({ PARTY_MERGE: " TRUE " }), true);
});
