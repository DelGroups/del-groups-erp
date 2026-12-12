// ORG-1: organisation chart logic (src/modules/hr/lib/orgChart.ts), mirrors org_unit_head / org_apply_change.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildOrgTree,
  describeOrgChange,
  descendants,
  EMPTY_ORG_CHANGE,
  orgChangePayload,
  positionsAsOf,
  staffing,
  unitHeadAt,
  unitsAsOf,
  validateOrgChange,
} from "../src/modules/hr/lib/orgChart.ts";

const unit = (id, name, parent_id = null, extra = {}) => ({ id, code: id, name, parent_id, default_warehouse_id: null, closed_on: null, is_active: true, sort_order: 0, ...extra });
const pos = (id, department_id, extra = {}) => ({ id, department_id, title: id, is_head: false, headcount: 1, sort_order: 0, is_active: true, ...extra });
const asg = (id, position_id, employee_id, start_date, end_date = null, is_acting = false) => ({ id, position_id, employee_id, start_date, end_date, is_acting });
const change = (id, change_type, effective_date, department_id, payload = {}) => ({ id, change_type, effective_date, department_id, payload, basis: null, created_by: null, created_at: `${effective_date}T00:00:00Z` });

test("the head on a date: the acting deputy first, else the holder; a new head from his start date", () => {
  const positions = [pos("h", "sales", { is_head: true })];
  const assignments = [asg("a1", "h", "aysel", "2026-12-01", "2026-12-31"), asg("a2", "h", "murad", "2027-01-01"), asg("a3", "h", "leyla", "2026-12-10", "2026-12-15", true)];
  assert.equal(unitHeadAt("sales", positions, assignments, "2026-12-05").employeeId, "aysel");
  assert.deepEqual(unitHeadAt("sales", positions, assignments, "2026-12-12"), { employeeId: "leyla", acting: true });
  assert.equal(unitHeadAt("sales", positions, assignments, "2027-01-01").employeeId, "murad");
  assert.equal(unitHeadAt("sales", positions, assignments, "2026-11-30"), null);
});

test("the chart as of a date undoes later changes: a future unit is hidden, a rename and a merge are undone", () => {
  const units = [unit("sales", "Satış"), unit("ads", "Reklam", null, { closed_on: "2027-02-01", is_active: true }), unit("shop", "Sex", "sales"), unit("design", "Dizayn yeni")];
  const changes = [
    change("c1", "new_unit", "2027-01-01", "shop", { name: "Sex", result: {} }),
    change("c2", "rename_move", "2027-01-15", "design", { result: { before: { name: "Dizayn", parent_id: "ads", default_warehouse_id: null } } }),
    change("c3", "merge", "2027-02-01", "ads", { target_id: "sales", result: { units_moved: [], positions_moved: ["p1"] } }),
  ];
  const today = unitsAsOf(units, changes, "2026-12-12");
  assert.deepEqual(today.map((u) => u.id).sort(), ["ads", "design", "sales"]);
  assert.equal(today.find((u) => u.id === "design").name, "Dizayn");
  assert.equal(today.find((u) => u.id === "design").parent_id, "ads");
  const later = unitsAsOf(units, changes, "2027-03-01");
  assert.deepEqual(later.map((u) => u.id).sort(), ["design", "sales", "shop"]);
  // The position moved by the merge was in Reklam before it.
  const p = positionsAsOf([pos("p1", "sales")], changes, "2026-12-12", today);
  assert.equal(p[0].department_id, "ads");
});

test("tree, sub-units and ştat with vacancies", () => {
  const units = [unit("top", "Baş"), unit("a", "A", "top"), unit("b", "B", "a")];
  const tree = buildOrgTree(units);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].children[0].children[0].unit.id, "b");
  assert.deepEqual([...descendants("top", units)].sort(), ["a", "b"]);
  const rows = staffing("a", [pos("m", "a", { headcount: 3, title: "Menecer" }), pos("h", "a", { is_head: true })], [asg("x", "m", "e1", "2026-01-01"), asg("y", "m", "e2", "2026-01-01", "2026-06-30")], "2026-12-12");
  assert.equal(rows[0].position.id, "h");
  assert.deepEqual({ filled: rows[1].filled, vacant: rows[1].vacant }, { filled: 1, vacant: 2 });
});

test("the change form: required fields per type, no cycles, and the payload sent to the database", () => {
  const units = [unit("top", "Baş"), unit("a", "A", "top")];
  assert.deepEqual(Object.keys(validateOrgChange(EMPTY_ORG_CHANGE)).sort(), ["date", "type"]);
  const move = { ...EMPTY_ORG_CHANGE, type: "rename_move", date: "2027-01-01", departmentId: "top", name: "Baş", parentId: "a" };
  assert.equal(validateOrgChange(move, units).parent, "cycle");
  const acting = { ...EMPTY_ORG_CHANGE, type: "acting_assign", date: "2027-01-10", departmentId: "a", employeeId: "e", endDate: "2027-01-05" };
  assert.equal(validateOrgChange(acting).endDate, "endDateRequired");
  const staff = { ...EMPTY_ORG_CHANGE, type: "position_change", date: "2027-01-01", departmentId: "a", title: "Anbardar", headcount: "-1" };
  assert.equal(validateOrgChange(staff).headcount, "headcountInvalid");
  const head = { ...EMPTY_ORG_CHANGE, type: "head_assign", date: "2027-01-01", departmentId: "a", employeeId: "e" };
  assert.deepEqual(validateOrgChange(head), {});
  assert.deepEqual(orgChangePayload(head), { department_id: "a", employee_id: "e" });
  assert.deepEqual(orgChangePayload({ ...EMPTY_ORG_CHANGE, type: "new_unit", name: " Sex ", parentId: "a" }, "sex"), { name: "Sex", code: "sex", parent_id: "a", default_warehouse_id: null });
});

test("history lines name the unit and the people", () => {
  const names = (kind, id) => ({ unit: { a: "Satış" }, employee: { e: "Aysel" }, position: {} })[kind][id] ?? "—";
  assert.deepEqual(describeOrgChange(change("1", "head_assign", "2027-01-01", "a", { employee_id: "e" }), names), { key: "headTakesOver", params: { unit: "Satış", who: "Aysel" } });
  assert.deepEqual(describeOrgChange(change("2", "position_change", "2027-01-01", "a", { result: { before: { headcount: 2 }, after: { title: "Menecer", headcount: 3 } } }), names).params, { unit: "Satış", title: "Menecer", from: 2, n: 3 });
});

// ORG-2: pending changes wait for their date and are played forward by the chart; cancelled ones are left out.
test("pending changes: hidden before their date, shown from it, cancelled ones never", async () => {
  const { pendingChanges, cancelledIds } = await import("../src/modules/hr/lib/orgChart.ts");
  const units = [unit("top", "Baş"), unit("sales", "Satış", "top"), unit("shop", "Mağaza", "sales"), unit("ads", "Reklam", "top")];
  const pending = (id, type, date, dept, payload) => ({ ...change(id, type, date, dept, payload), applied_at: null });
  const changes = [
    change("c0", "initial", "2026-12-01", null, { units: 4 }),
    pending("p1", "rename_move", "2027-01-10", "ads", { department_id: "ads", name: "Marketinq", parent_id: "sales" }),
    pending("p2", "merge", "2027-02-01", "shop", { department_id: "shop", target_id: "sales" }),
    pending("p3", "close", "2027-03-01", "ads", { department_id: "ads" }),
    { ...change("x1", "cancel", "2026-12-12", "ads", { change_id: "p3" }), applied_at: "2026-12-12T10:00:00Z" },
    pending("p4", "position_change", "2027-01-10", "sales", { department_id: "sales", position_id: null, title: "Kassir", headcount: 2 }),
    pending("p5", "position_change", "2027-01-10", "shop", { department_id: "shop", position_id: "s1", headcount: 5 }),
  ];
  assert.deepEqual(pendingChanges(changes).map((c) => c.id), ["p1", "p4", "p5", "p2"]);
  assert.deepEqual([...cancelledIds(changes)], ["p3"]);
  const today = unitsAsOf(units, changes, "2026-12-12");
  assert.equal(today.find((u) => u.id === "ads").name, "Reklam");
  const jan = unitsAsOf(units, changes, "2027-01-10");
  assert.deepEqual({ name: jan.find((u) => u.id === "ads").name, parent: jan.find((u) => u.id === "ads").parent_id }, { name: "Marketinq", parent: "sales" });
  const later = unitsAsOf(units, changes, "2027-03-05");
  assert.deepEqual(later.map((u) => u.id).sort(), ["ads", "sales", "top"], "the merged unit goes, the cancelled close does not");
  const positions = [pos("s1", "shop", { headcount: 2 }), pos("sh", "shop", { is_head: true })];
  const janPos = positionsAsOf(positions, changes, "2027-01-10", jan);
  assert.equal(janPos.find((p) => p.id === "s1").headcount, 5);
  assert.equal(janPos.find((p) => p.id === "pending:p4").title, "Kassir");
  const febPos = positionsAsOf(positions, changes, "2027-02-01", unitsAsOf(units, changes, "2027-02-01"));
  assert.equal(febPos.find((p) => p.id === "s1").department_id, "sales");
  assert.equal(febPos.find((p) => p.id === "sh"), undefined, "the merged unit's head position closes");
  assert.equal(positionsAsOf(positions, changes, "2026-12-12", today).find((p) => p.id === "s1").headcount, 2);
});

test("employee list: the position column only with the chart on", async () => {
  const { employeesDefinition, employeeToRecord } = await import("../src/modules/hr/views/hr.ts");
  const off = employeesDefinition({ fetchAll: async () => [] });
  const on = employeesDefinition({ fetchAll: async () => [] }, [], { orgChart: true });
  assert.ok(!off.list.columns.includes("position"));
  assert.deepEqual(on.list.columns.slice(3, 5), ["department", "position"]);
  assert.equal(employeeToRecord({ id: "e", position: "Kassir" }).position, "Kassir");
});
