// B1 (BUDGET): the grid math and mappers of the yearly budget (src/lib/accounting/budget.ts) and its migration
// 20270114100000_budget_cycle.sql (behaviour checked by supabase/tests/budget_cycle.sql).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CYCLE_TRANSITIONS,
  adjustByPercent,
  boardTotals,
  budgetErrorKey,
  copyLastYear,
  cutError,
  diffVsLastYear,
  groupBySection,
  linesForCut,
  linesForSave,
  mapBudgetAccess,
  mapBudgetDetail,
  monthTotals,
  rowTotal,
  spreadEvenly,
  spreadLikeLastYear,
  toMonths,
} from "../src/lib/accounting/budget.ts";
import { isBudgetEnabled } from "../src/lib/features/budget.ts";

const zeros = () => Array(12).fill(0);
const line = (over = {}) => ({ coaId: "a", code: "721", name: "Rent", nameI18n: null, section: "expense", amounts: zeros(), original: null, comment: "", actual: zeros(), ...over });

test("spreadEvenly keeps every cent and puts the rest in December", () => {
  const m = spreadEvenly(1000);
  assert.equal(m.length, 12);
  assert.equal(rowTotal(m), 1000);
  assert.equal(m[0], 83.33);
  assert.equal(m[11], 83.37);
  assert.deepEqual(spreadEvenly(-5), zeros());
  assert.equal(rowTotal(spreadEvenly(0.05)), 0.05);
});

test("spreadLikeLastYear follows last year's months; no history spreads evenly", () => {
  const last = [0, 100, 300, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const m = spreadLikeLastYear(1000, last);
  assert.equal(rowTotal(m), 1000);
  assert.equal(m[1], 250);
  assert.equal(m[2], 750);
  assert.equal(m[0], 0);
  assert.deepEqual(spreadLikeLastYear(120, zeros()), spreadEvenly(120));
  // Rounding rest goes to the largest month.
  const r = spreadLikeLastYear(100, [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(rowTotal(r), 100);
});

test("copyLastYear drops negative actuals; adjustByPercent never goes below 0", () => {
  const last = [10.005, -5, 3, 0, 0, 0, 0, 0, 0, 0, 0, 1];
  assert.deepEqual(copyLastYear(last).slice(0, 3), [10.01, 0, 3]);
  assert.deepEqual(adjustByPercent([100, 50, ...Array(10).fill(0)], 10).slice(0, 2), [110, 55]);
  assert.deepEqual(adjustByPercent([100, ...Array(11).fill(0)], -150)[0], 0);
});

test("row and month totals; diff against last year", () => {
  const rows = [line({ amounts: [1, 2, ...Array(10).fill(0)] }), line({ coaId: "b", amounts: [0.1, 0.2, ...Array(10).fill(0)] })];
  assert.deepEqual(monthTotals(rows).slice(0, 3), [1.1, 2.2, 0]);
  assert.equal(rowTotal(monthTotals(rows)), 3.3);
  assert.deepEqual(diffVsLastYear(110, 100), { amount: 10, percent: 10 });
  assert.deepEqual(diffVsLastYear(50, 0), { amount: 50, percent: null });
});

test("cutError: only lower, at least one month", () => {
  const before = Array(12).fill(100);
  assert.equal(cutError(before, before), "nothingCut");
  assert.equal(cutError(before, [101, ...Array(11).fill(100)]), "cutIncrease");
  assert.equal(cutError(before, [-1, ...Array(11).fill(100)]), "negative");
  assert.equal(cutError(before, [90, ...Array(11).fill(100)]), null);
});

test("linesForSave skips empty rows; linesForCut keeps only lowered rows", () => {
  const a = line({ amounts: [5, ...Array(11).fill(0)], comment: " Rent " });
  const b = line({ coaId: "b" });
  const c = line({ coaId: "c", comment: "note only" });
  assert.deepEqual(linesForSave([a, b, c]), [
    { coa_id: "a", amounts: [5, ...Array(11).fill(0)], comment: "Rent" },
    { coa_id: "c", amounts: zeros(), comment: "note only" },
  ]);
  const cut = { ...a, amounts: [4, ...Array(11).fill(0)] };
  assert.deepEqual(linesForCut([a, b], [cut, b]), [{ coa_id: "a", amounts: [4, ...Array(11).fill(0)] }]);
});

test("groupBySection orders like the P&L and by account code", () => {
  const g = groupBySection([line({ code: "731" }), line({ code: "601", section: "revenue" }), line({ code: "721" }), line({ code: "701", section: "cogs" })]);
  assert.deepEqual(g.map((x) => x.section), ["revenue", "cogs", "expense"]);
  assert.deepEqual(g[2].lines.map((l) => l.code), ["721", "731"]);
});

test("mappers: access, detail with twelve months", () => {
  assert.deepEqual(mapBudgetAccess({ can_manage: true, can_approve: false, head_units: ["x", 1] }), { canManage: true, canApprove: false, headUnits: ["x"] });
  assert.deepEqual(mapBudgetAccess(null), { canManage: false, canApprove: false, headUnits: [] });
  const d = mapBudgetDetail({
    request: { id: "r", status: "submitted", cycle_status: "review", fiscal_year: 2027, can_decide: true },
    rows: [{ coa_id: "a", code: "721", name: "Rent", section: "expense", amounts: null, original: [1, 2], actual: [5] }],
    history: [{ id: 1, action: "returned", reason: "x", old_total: "10", new_total: null, at: "2026-12-01" }],
  });
  assert.equal(d.status, "submitted");
  assert.equal(d.canDecide, true);
  assert.deepEqual(d.lines[0].amounts, zeros());
  assert.equal(d.lines[0].original.length, 12);
  assert.equal(d.lines[0].actual[0], 5);
  assert.equal(d.history[0].oldTotal, 10);
  assert.equal(toMonths("bad").length, 12);
});

test("board totals and server error keys", () => {
  const t = boardTotals([
    { status: "approved", expenseTotal: 10, lastYearExpense: 8, revenueTotal: 0 },
    { status: "draft", expenseTotal: 0, lastYearExpense: 2, revenueTotal: 0 },
  ]);
  assert.deepEqual(t, { requested: 10, lastYear: 10, revenue: 0, approved: 1, withLines: 1 });
  assert.equal(budgetErrorKey("ERROR: budget.errors.reasonRequired"), "budget.errors.reasonRequired");
  assert.equal(budgetErrorKey("boom"), null);
});

test("cycle moves match the migration and the flag is off by default", () => {
  assert.deepEqual(CYCLE_TRANSITIONS.draft, ["collecting"]);
  assert.deepEqual(CYCLE_TRANSITIONS.locked, []);
  const sql = readFileSync(new URL("../supabase/migrations/20270114100000_budget_cycle.sql", import.meta.url), "utf8");
  for (const [from, tos] of Object.entries(CYCLE_TRANSITIONS)) for (const to of tos) assert.ok(sql.includes(`('${from}', '${to}')`), `${from} → ${to}`);
  assert.equal(isBudgetEnabled({}), false);
  assert.equal(isBudgetEnabled({ BUDGET: "true" }), true);
});

test("migration: definer functions pin search_path, no anon execute, return needs a reason", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20270114100000_budget_cycle.sql", import.meta.url), "utf8");
  const definers = sql.match(/LANGUAGE \w+ \w+ SECURITY DEFINER[^\n]*/g) ?? [];
  assert.ok(definers.length > 20);
  for (const d of definers) assert.match(d, /SET search_path TO 'public'/);
  assert.match(sql, /REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon'/);
  assert.match(sql, /budget\.errors\.reasonRequired/);
  assert.doesNotMatch(sql, /GRANT [^;]*(INSERT|UPDATE|DELETE)[^;]*TO authenticated/);
});
