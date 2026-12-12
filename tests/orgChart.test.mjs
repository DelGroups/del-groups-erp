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
