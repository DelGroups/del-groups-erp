// CC-3: the P&L by Şöbə / Layihə (src/lib/accounting/costCentersPl.ts) and its migration
// 20270112100000_cost_centers_pl.sql (its behaviour is checked by supabase/tests/cost_centers_pl.sql).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TOTAL,
  UNASSIGNED,
  buildPlMatrix,
  buildPlSheet,
  cellRpcArgs,
  columnsAddUp,
  mapPlRows,
  parsePlQuery,
  plErrorKey,
  plFileName,
  plQueryString,
  unitTree,
  unitWithDescendants,
} from "../src/lib/accounting/costCentersPl.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const migration = read("supabase/migrations/20270112100000_cost_centers_pl.sql");

const row = (section, coa, dim, amount, name) => ({
  section,
  coaId: coa,
  coaCode: coa.toUpperCase(),
  coaName: `Account ${coa}`,
  dimensionId: dim,
  dimensionName: dim ? name ?? `Unit ${dim}` : null,
  amount,
});

// Revenue 150 (100 Mebel, 40 Interyer, 10 unassigned), cost of sales 20 (Mebel), expenses 35 (30 Interyer, 5 unassigned).
const rows = [
  row("revenue", "601", "m", 100, "Mebel"),
  row("revenue", "601", "i", 40, "Interyer"),
  row("revenue", "601", null, 10),
  row("cogs", "701", "m", 20, "Mebel"),
  row("expense", "721", "i", 30, "Interyer"),
  row("expense", "721", null, 5),
];

test("the total column equals the P&L totals and every row adds up across its columns", () => {
  const m = buildPlMatrix(rows, "Not assigned");
  const rev = m.sections.find((s) => s.section === "revenue");
  const cogs = m.sections.find((s) => s.section === "cogs");
  const exp = m.sections.find((s) => s.section === "expense");
  assert.equal(rev.totals[TOTAL], 150);
  assert.equal(cogs.totals[TOTAL], 20);
  assert.equal(exp.totals[TOTAL], 35);
  assert.equal(m.grossProfit[TOTAL], 130);
  assert.equal(m.netProfit[TOTAL], 95);
  assert.ok(columnsAddUp(m));
  // Per column: Mebel 100 − 20 = 80, Interyer 40 − 30 = 10, not assigned 10 − 5 = 5; 80 + 10 + 5 = 95.
  assert.equal(m.netProfit.m, 80);
  assert.equal(m.netProfit.i, 10);
  assert.equal(m.netProfit[UNASSIGNED], 5);
});

test("lines with no Şöbə are counted in the not-assigned column, which is always last and always there", () => {
  const m = buildPlMatrix(rows, "Not assigned");
  assert.deepEqual(m.columns.map((c) => c.key), ["i", "m", UNASSIGNED]);
  assert.equal(m.columns.at(-1).name, "Not assigned");
  assert.equal(m.sections[0].totals[UNASSIGNED], 10);
  const allAssigned = buildPlMatrix([row("revenue", "601", "m", 5, "Mebel")], "Not assigned");
  assert.equal(allAssigned.columns.at(-1).key, UNASSIGNED);
  assert.equal(allAssigned.netProfit[UNASSIGNED], 0);
});

test("cents never drift on long columns", () => {
  const many = Array.from({ length: 1000 }, (_, i) => row("expense", `7${i % 7}`, i % 2 ? "a" : null, 0.1));
  const m = buildPlMatrix(many, "-");
  assert.equal(m.sections.find((s) => s.section === "expense").totals[TOTAL], 100);
  assert.ok(columnsAddUp(m));
});

test("rows from the RPC: typed, unknown sections dropped", () => {
  const mapped = mapPlRows([
    { section: "revenue", coa_id: "c", coa_code: "601", coa_name: "Sales", dimension_id: null, dimension_name: null, amount: "12.50" },
    { section: "balance", coa_id: "x", amount: 1 },
  ]);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].amount, 12.5);
  assert.equal(mapped[0].dimensionId, null);
  assert.deepEqual(mapPlRows(null), []);
});

test("child units: the tree is indented and a unit takes every unit under it", () => {
  const units = [
    { id: "p", name: "Production", parentId: null },
    { id: "c", name: "Cutting", parentId: "p" },
    { id: "g", name: "CNC", parentId: "c" },
    { id: "o", name: "Office", parentId: null },
    { id: "x", name: "Orphan", parentId: "missing" },
  ];
  assert.deepEqual(unitTree(units).map((u) => [u.id, u.depth]), [["o", 0], ["x", 0], ["p", 0], ["c", 1], ["g", 2]]);
  assert.deepEqual([...unitWithDescendants(units, "p")].sort(), ["c", "g", "p"]);
  assert.deepEqual([...unitWithDescendants(units, "c")].sort(), ["c", "g"]);
  assert.deepEqual([...unitWithDescendants(units, "o")], ["o"]);
  // A loop in the data never hangs.
  assert.deepEqual([...unitWithDescendants([{ id: "a", name: "A", parentId: "b" }, { id: "b", name: "B", parentId: "a" }], "a")].sort(), ["a", "b"]);
});

test("query in the URL: defaults left out, bad values ignored, reversed period fixed", () => {
  const today = "2026-12-12";
  const q = parsePlQuery(new URLSearchParams(""), today);
  assert.deepEqual(q, { from: "2026-12-01", to: today, dimension: "department", unitId: "", projectId: "" });
  assert.equal(plQueryString(q, today), "");
  const id = "00000000-0000-0000-0cc3-0000000000d1";
  const q2 = parsePlQuery(new URLSearchParams(`from=2026-12-20&to=2026-12-10&by=project&unit=${id}&project=nope`), today);
  assert.equal(q2.from, "2026-12-10");
  assert.equal(q2.dimension, "project");
  assert.equal(q2.unitId, id);
  assert.equal(q2.projectId, "");
  assert.equal(plQueryString(q2, today), `from=2026-12-10&to=2026-12-10&by=project&unit=${id}`);
  assert.equal(plFileName(q2), "pl-by-project-2026-12-10-2026-12-10.xlsx");
});

test("drill-down arguments: a column, the not-assigned column, the total column", () => {
  const q = { from: "2026-12-01", to: "2026-12-31", dimension: "department", unitId: "", projectId: "" };
  assert.equal(cellRpcArgs(q, { column: "m", section: "revenue", coaId: "c" }).p_dimension_id, "m");
  const none = cellRpcArgs(q, { column: UNASSIGNED, section: "expense", coaId: null });
  assert.equal(none.p_dimension_id, null);
  assert.equal(none.p_unassigned, true);
  const total = cellRpcArgs(q, { column: TOTAL, section: null, coaId: null });
  assert.equal(total.p_unassigned, false);
  assert.equal(total.p_unit, null);
});

test("Excel sheet: header, sections, totals and profits, all money cells", () => {
  const m = buildPlMatrix(rows, "Not assigned");
  const labels = {
    title: "P&L",
    account: "Account",
    total: "Total",
    sections: { revenue: "Revenue", cogs: "Cost of sales", expense: "Expenses" },
    sectionTotals: { revenue: "Total revenue", cogs: "Total cost of sales", expense: "Total expenses" },
    grossProfit: "Gross profit",
    netProfit: "Net profit",
  };
  const sheet = buildPlSheet(m, labels, [["Period", "01.12.2026 — 31.12.2026"]]);
  const header = sheet.rows[3].map((c) => c.v);
  assert.deepEqual(header, ["Account", "Unit i", "Unit m", "Not assigned", "Total"].map((v, i) => (i === 1 ? "Interyer" : i === 2 ? "Mebel" : v)));
  const last = sheet.rows.at(-1);
  assert.equal(last[0].v, "Net profit");
  assert.equal(last.at(-1).v, 95);
  assert.equal(last.at(-1).z, "#,##0.00");
  assert.ok(sheet.rows.some((r) => r[0]?.v === "Gross profit" && r.at(-1).v === 130));
  assert.ok(sheet.boldRows.includes(sheet.rows.length - 1));
  assert.equal(sheet.widths.length, header.length);
});

test("errors: a report key passes through, anything else is the generic one", () => {
  assert.equal(plErrorKey("costCenters.errors.reportForbidden"), "costCenters.errors.reportForbidden");
  assert.equal(plErrorKey("boom"), "costCenters.errors.reportLoad");
});

test("migration: the existing P&L's account rule, no account codes of its own, scope by head units, grants", () => {
  assert.match(migration, /coa_statement_class\(p_code, p_account_type\)/);
  assert.match(migration, /gl_account_code_for_role\('cogs'\)/);
  // The only literal code is the cost-of-sales group the existing P&L uses too.
  assert.deepEqual(migration.replace(/ERRCODE = '\w+'/g, "").match(/= '\d+'/g), ["= '70'"]);
  assert.match(read("supabase/migrations/20261211100000_coa_national_chart.sql"), /coa_group_code\(coa\.code\) = '70'/);
  assert.match(migration, /org_user_head_units\(auth\.uid\(\)/);
  assert.match(migration, /parent_id = t\.id/);
  for (const fn of ["_cc_pl_section", "_cc_pl_scope", "_cc_pl_lines"]) {
    assert.match(migration, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`));
  }
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.cc_pl_by_dimension\([^)]*\) TO authenticated, service_role;/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.cc_pl_cell_lines\([^)]*\) TO authenticated, service_role;/);
});

test("the page is a 404 while COST_CENTERS is off and its strings exist in az, en and ru", () => {
  assert.match(read("src/app/dashboard/reports/cost-centers/page.tsx"), /if \(!isCostCentersEnabled\(\)\) notFound\(\);/);
  for (const lang of ["az", "en", "ru"]) {
    const msgs = read(`src/i18n/messages/${lang}.ts`);
    for (const key of ["title:", "unassigned:", "grossProfit:", "netProfit:", "linesTitle:", "reportForbidden:"]) assert.ok(msgs.includes(key), `${lang} ${key}`);
  }
});
