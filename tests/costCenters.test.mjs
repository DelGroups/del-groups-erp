// CC-1: cost centre helpers (src/lib/accounting/costCenters.ts), mirror 20270110100000_cost_centers.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CC_REQUIRED,
  ccGroupOn,
  ccSetGroup,
  costCentersErrorKey,
  parseCcSettings,
  parsePercent,
  validateProject,
  validateSplitRule,
} from "../src/lib/accounting/costCenters.ts";
import { isCostCentersEnabled } from "../src/lib/features/costCenters.ts";

test("settings: defaults are Del's decision; stored values win; junk ignored", () => {
  assert.deepEqual(parseCcSettings(null), { expense: true, purchase: true, sale: true, cash: false, bank: false });
  assert.deepEqual(parseCcSettings({ required: { sale: false, cash: true, bank: "yes", other: true } }), { ...DEFAULT_CC_REQUIRED, sale: false, cash: true });
});

test("settings: the three switches set their document groups", () => {
  assert.equal(ccGroupOn(DEFAULT_CC_REQUIRED, "expensePurchase"), true);
  assert.equal(ccGroupOn(DEFAULT_CC_REQUIRED, "cashBank"), false);
  assert.equal(ccGroupOn({ ...DEFAULT_CC_REQUIRED, purchase: false }, "expensePurchase"), false);
  const on = ccSetGroup(DEFAULT_CC_REQUIRED, "cashBank", true);
  assert.deepEqual(on, { expense: true, purchase: true, sale: true, cash: true, bank: true });
  assert.deepEqual(ccSetGroup(on, "expensePurchase", false), { expense: false, purchase: false, sale: true, cash: true, bank: true });
});

test("percent: comma or dot, > 0, <= 100, two decimals", () => {
  assert.equal(parsePercent("33,33"), 33.33);
  assert.equal(parsePercent(" 40 "), 40);
  assert.equal(parsePercent("100"), 100);
  for (const bad of ["0", "100.01", "-5", "12.345", "abc", ""]) assert.equal(parsePercent(bad), null, bad);
});

test("split rule: must add up to exactly 100, each Şöbə once", () => {
  const ok = validateSplitRule("Ofis", [
    { departmentId: "a", percent: "33,33" },
    { departmentId: "b", percent: "33.33" },
    { departmentId: "c", percent: "33.34" },
  ]);
  assert.equal(ok.ok, true);
  assert.equal(ok.total, 100);
  const short = validateSplitRule("Ofis", [{ departmentId: "a", percent: "60" }, { departmentId: "b", percent: "30" }]);
  assert.equal(short.ok, false);
  assert.equal(short.form, "total");
  assert.equal(short.total, 90);
  const dup = validateSplitRule("Ofis", [{ departmentId: "a", percent: "50" }, { departmentId: "a", percent: "50" }]);
  assert.deepEqual(dup.lines, [null, "duplicate"]);
  assert.equal(validateSplitRule(" ", [{ departmentId: "a", percent: 100 }]).form, "name");
  assert.equal(validateSplitRule("x", []).form, "empty");
  assert.deepEqual(validateSplitRule("x", [{ departmentId: null, percent: "100" }]).lines, ["department"]);
});

test("project: code and name required, code unique ignoring case, dates in order", () => {
  const p = { code: "OBJ-1", name: "Obyekt", startDate: "2027-01-01", endDate: "2027-02-01" };
  assert.equal(validateProject(p, []), null);
  assert.equal(validateProject({ ...p, code: " " }, []), "codeRequired");
  assert.equal(validateProject({ ...p, name: "" }, []), "nameRequired");
  assert.equal(validateProject(p, [" obj-1 "]), "codeTaken");
  assert.equal(validateProject({ ...p, endDate: "2026-12-31" }, []), "dates");
});

test("database refusals map to page messages", () => {
  assert.equal(costCentersErrorKey("costCenters.errors.splitTotal"), "costCenters.errors.splitTotal");
  assert.equal(costCentersErrorKey('duplicate key value violates unique constraint "projects_code_key"'), "costCenters.errors.codeTaken");
  assert.equal(costCentersErrorKey('duplicate key value violates unique constraint "cost_split_rules_name_key"'), "costCenters.errors.nameTaken");
  assert.equal(costCentersErrorKey("something else"), null);
});

test("COST_CENTERS is off unless exactly true", () => {
  assert.equal(isCostCentersEnabled({}), false);
  assert.equal(isCostCentersEnabled({ COST_CENTERS: "1" }), false);
  assert.equal(isCostCentersEnabled({ COST_CENTERS: " TRUE " }), true);
});
