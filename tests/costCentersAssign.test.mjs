// CC-4: bulk Şöbə / Layihə for old posted documents (src/lib/accounting/costCentersAssign.ts) and its migration
// 20270113100000_cost_centers_assign.sql (its behaviour is checked by supabase/tests/cost_centers_assign.sql).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  assignChoiceError,
  assignQueryString,
  buildAssignDocs,
  defaultAssignFrom,
  docKey,
  mapAssignResult,
  mapUnassignedDocs,
  parseAssignQuery,
  summarizePreview,
  totalsByKind,
} from "../src/lib/accounting/costCentersAssign.ts";

const TODAY = "2026-12-12";
const params = (o) => new URLSearchParams(o);
const ID = "00000000-0000-0000-0000-0000000000a1";
const ID2 = "00000000-0000-0000-0000-0000000000a2";

const row = (over = {}) => ({
  kind: "sale",
  document_id: ID,
  doc_no: "SS-1",
  doc_date: "2026-05-01",
  partner_name: "Alfa",
  warehouse_name: "Anbar",
  employee_name: null,
  line_count: 2,
  revenue: "100.10",
  cost: "40.05",
  closed_period: false,
  suggested_department_id: ID2,
  suggested_split_rule_id: null,
  suggestion_source: "warehouse",
  ...over,
});

test("query: defaults, bad values dropped, round trip", () => {
  const q = parseAssignQuery(params({}), TODAY);
  assert.deepEqual(q, { from: defaultAssignFrom(TODAY), to: TODAY, kind: "", partnerId: "", coaId: "", warehouseId: "" });
  assert.equal(defaultAssignFrom(TODAY), "2023-01-01");
  assert.equal(assignQueryString(q, TODAY), "");
  const bad = parseAssignQuery(params({ from: "2026-13", kind: "invoice", partner: "x'; drop", account: ID }), TODAY);
  assert.equal(bad.from, "2023-01-01");
  assert.equal(bad.kind, "");
  assert.equal(bad.partnerId, "");
  assert.equal(bad.coaId, ID);
  const full = { from: "2025-01-01", to: "2025-06-30", kind: "expense", partnerId: ID, coaId: ID2, warehouseId: ID };
  assert.deepEqual(parseAssignQuery(params(assignQueryString(full, TODAY)), TODAY), full);
  assert.equal(parseAssignQuery(params({ from: "2026-12-31", to: "2026-01-01" }), TODAY).from, "2026-01-01");
});

test("rows: mapped, unknown kinds and sources dropped", () => {
  const docs = mapUnassignedDocs([row(), row({ kind: "invoice" }), row({ kind: "expense", suggestion_source: "magic", document_id: ID2 })]);
  assert.equal(docs.length, 2);
  assert.equal(docs[0].revenue, 100.1);
  assert.equal(docs[0].suggestionSource, "warehouse");
  assert.equal(docs[1].suggestionSource, null);
  assert.deepEqual(mapUnassignedDocs(null), []);
  assert.equal(docKey(docs[0]), `sale:${ID}`);
});

test("totals: all four kinds, cents exact", () => {
  const docs = mapUnassignedDocs([row({ revenue: "0.10", cost: "0.20" }), row({ revenue: "0.20", cost: "0.10", document_id: ID2 }), row({ kind: "payroll", revenue: 0, cost: 700 })]);
  const t = totalsByKind(docs);
  assert.deepEqual(t.map((x) => x.kind), ["expense", "sale", "purchase", "payroll"]);
  assert.deepEqual(t[1], { kind: "sale", count: 2, revenue: 0.3, cost: 0.3 });
  assert.equal(t[3].cost, 700);
  assert.equal(t[0].count, 0);
});

test("assign list: suggestion mode carries each document's own target, closed periods left out", () => {
  const docs = mapUnassignedDocs([
    row(),
    row({ kind: "expense", document_id: ID2, suggested_department_id: null, suggested_split_rule_id: ID }),
    row({ kind: "purchase", suggested_department_id: null }),
    row({ kind: "payroll", closed_period: true }),
  ]);
  const s = buildAssignDocs(docs, "suggested");
  assert.deepEqual(s.docs, [
    { kind: "sale", id: ID, department_id: ID2 },
    { kind: "expense", id: ID2, split_rule_id: ID },
  ]);
  assert.equal(s.withoutSuggestion, 1);
  assert.equal(s.closed, 1);
  const one = buildAssignDocs(docs, "one");
  assert.equal(one.docs.length, 3);
  assert.ok(one.docs.every((d) => !("department_id" in d) && !("split_rule_id" in d)));
});

test("choice errors", () => {
  const none = { departmentId: null, splitRuleId: null, projectId: null };
  assert.equal(assignChoiceError("one", none, 0), "costCenters.assign.errors.noneSelected");
  assert.equal(assignChoiceError("one", none, 2), "costCenters.assign.errors.chooseTarget");
  assert.equal(assignChoiceError("one", { ...none, projectId: ID }, 2), null);
  assert.equal(assignChoiceError("suggested", none, 2), null);
});

test("result and preview summary", () => {
  const r = mapAssignResult({
    batch_id: ID,
    documents: 2,
    lines: 4,
    results: [
      { kind: "sale", id: ID, status: "ok", lines: 2, parts: 0, amount: 0.1 },
      { kind: "expense", id: ID2, status: "ok", lines: 1, parts: 1, amount: 0.2 },
      { kind: "sale", id: ID2, status: "periodClosed" },
      { kind: "sale", id: ID2, status: "weird" },
    ],
  });
  assert.equal(r.batchId, ID);
  assert.equal(r.results[3].status, "nothing");
  const s = summarizePreview(r);
  assert.deepEqual(s, { ok: 2, nothing: 1, periodClosed: 1, notFound: 0, lines: 3, parts: 1, amount: 0.3 });
  assert.equal(mapAssignResult(null).batchId, null);
});

test("migration: only Şöbə / Layihə change, audited, guarded, granted", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20270113100000_cost_centers_assign.sql", import.meta.url), "utf8");
  // The only line columns ever written are department_id / project_id (and debit/credit for split parts via
  // _cc_stamp_entry and the undo, which restores the logged amounts).
  for (const m of sql.matchAll(/UPDATE public\.journal_entry_lines l\s+SET([\s\S]*?)(?:FROM|WHERE)/g)) {
    const cols = [...m[1].matchAll(/(\w+)\s*=/g)].map((x) => x[1]);
    assert.ok(cols.every((c) => ["department_id", "project_id", "debit", "credit"].includes(c)), cols.join(","));
  }
  assert.doesNotMatch(sql, /DELETE FROM public\.journal_entry_lines/);
  assert.match(sql, /is_accounting_period_closed/);
  assert.match(sql, /_cc_stamp_entry\(v_entry, v_dept, v_rule, NULL\)/);
  for (const fn of ["cc_unassigned_documents", "cc_assign_documents", "cc_assign_preview", "cc_assign_undo"]) {
    assert.match(sql, new RegExp(`FUNCTION public\\.${fn}\\([\\s\\S]*?_cc_assign_allowed\\(\\)`), fn);
    assert.match(sql, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\) TO authenticated, service_role`), fn);
  }
  for (const fn of ["_cc_assign_run", "_cc_doc_index", "_cc_assign_allowed"]) {
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM PUBLIC, anon, authenticated`), fn);
  }
  assert.match(sql, /REVOKE ALL ON public\.cost_center_assign_log FROM anon, authenticated/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
});
