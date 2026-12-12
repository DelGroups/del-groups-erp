// CC-2: Şöbə / Layihə on documents (src/lib/accounting/costCenters.ts) and the posting migration
// 20270111100000_cost_centers_posting.sql (its behaviour is checked by supabase/tests/cost_centers_posting.sql).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_CC_REQUIRED,
  ccRequiredError,
  costCentersErrorKey,
  decodeDepartmentChoice,
  encodeDepartmentChoice,
  quickProjectCode,
  splitRuleSummary,
} from "../src/lib/accounting/costCenters.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const migration = read("supabase/migrations/20270111100000_cost_centers_posting.sql");

test("Şöbə field: a unit or a split rule in one value, both ways", () => {
  assert.equal(encodeDepartmentChoice({ departmentId: "d1", splitRuleId: null }), "d1");
  assert.equal(encodeDepartmentChoice({ departmentId: "d1", splitRuleId: "r1" }), "rule:r1");
  assert.equal(encodeDepartmentChoice({ departmentId: null, splitRuleId: null }), null);
  assert.deepEqual(decodeDepartmentChoice("rule:r1"), { departmentId: null, splitRuleId: "r1" });
  assert.deepEqual(decodeDepartmentChoice("d1"), { departmentId: "d1", splitRuleId: null });
  assert.deepEqual(decodeDepartmentChoice(null), { departmentId: null, splitRuleId: null });
});

test("required rule: only when posting, only where the settings say, a rule counts as a Şöbə", () => {
  const none = { departmentId: null, splitRuleId: null };
  assert.equal(ccRequiredError("expense", DEFAULT_CC_REQUIRED, none, true), "costCenters.errors.departmentRequired");
  assert.equal(ccRequiredError("expense", DEFAULT_CC_REQUIRED, none, false), null, "drafts are saved without");
  assert.equal(ccRequiredError("cash", DEFAULT_CC_REQUIRED, none, true), null);
  assert.equal(ccRequiredError("sale", { ...DEFAULT_CC_REQUIRED, sale: false }, none, true), null);
  assert.equal(ccRequiredError("expense", DEFAULT_CC_REQUIRED, { departmentId: null, splitRuleId: "r" }, true), null);
  assert.equal(ccRequiredError("purchase", DEFAULT_CC_REQUIRED, { departmentId: "d", splitRuleId: null }, true), null);
});

test("split rule sub-line: largest share first, unknown units left out", () => {
  const names = { a: "Mebel", b: "Interyer", c: "Satış" };
  const s = splitRuleSummary(
    [{ departmentId: "b", percent: 30 }, { departmentId: "a", percent: 40 }, { departmentId: "c", percent: 30 }, { departmentId: "x", percent: 0 }],
    (id) => names[id],
    (n) => String(n)
  );
  assert.equal(s, "Mebel 40% · Interyer 30% · Satış 30%");
});

test("quick project code: from the name, unique", () => {
  assert.equal(quickProjectCode("Nərimanov ofisi", []), "PRJ-NƏRIMA");
  assert.equal(quickProjectCode("Villa", ["PRJ-VILLA"]), "PRJ-VILLA-2");
  assert.equal(quickProjectCode("Villa", ["prj-villa", "PRJ-VILLA-2"]), "PRJ-VILLA-3");
  assert.equal(quickProjectCode("!!!", []), "PRJ-X");
});

test("database refusals of cc_set_document_dims map to messages", () => {
  assert.equal(costCentersErrorKey("costCenters.errors.posted"), "costCenters.errors.posted");
  assert.equal(costCentersErrorKey("x costCenters.errors.documentForbidden"), "costCenters.errors.documentForbidden");
});

test("migration: P&L lines found by the chart's statement and type, never by account code", () => {
  assert.match(migration, /c\.statement = 'pnl' AND c\.account_type IN \('revenue', 'expense', 'contra'\)/);
  assert.doesNotMatch(migration, /account_code', '\d/);
  assert.doesNotMatch(migration, /\bc\.code\b|\bcode (=|IN) '\d/);
});

test("migration: one shared stamping helper, called by create_journal_entry; storno copies the dimensions", () => {
  assert.equal((migration.match(/CREATE OR REPLACE FUNCTION public\._cc_stamp_entry\(/g) || []).length, 1);
  assert.match(migration, /PERFORM public\._cc_stamp_new_entry\(v_entry_id, p_payload, v_document_type, v_document_id\);/);
  assert.match(migration, /PERFORM public\._cc_stamp_entry\(p_entry, v_department, v_rule, v_project\);/);
  assert.match(migration, /l\.department_id, l\.project_id/);
  // The last part takes the rounding: amounts never change in total.
  assert.match(migration, /IF v_i = v_parts THEN\s+v_debit := v_left_debit;/);
});

test("migration: internal helpers revoked from users; module tables guarded", () => {
  for (const fn of ["_cc_stamp_entry(UUID, UUID, UUID, UUID)", "_cc_stamp_new_entry(UUID, JSONB, TEXT, UUID)", "_cc_document_dims(TEXT, UUID)", "_cc_is_pnl_account(UUID)", "_cc_employee_department(UUID, DATE)"]) {
    assert.ok(migration.includes(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`), fn);
  }
  assert.ok(migration.includes("to_regclass('public.expenses')"));
  assert.ok(migration.includes("to_regclass('public.payrolls')"));
});

test("forms: the fields render nothing with the flag off; sales/purchase write the header before posting", () => {
  const fields = read("src/modules/accounting/components/costCenters/DocumentCostCenterFields.tsx");
  assert.match(fields, /if \(!enabled\) return null;/);
  for (const path of ["src/modules/sales/lib/submitSale.ts", "src/modules/purchases/lib/submitPurchase.ts"]) {
    const src = read(path);
    assert.ok((src.match(/setDocumentCostCenter\(/g) || []).length >= 3, `${path}: draft, saved-draft post and new post`);
  }
  const expenses = read("src/modules/expenses/actions/expenses.ts");
  assert.match(expenses, /costCenterPostingError\("expense"/);
  assert.match(expenses, /\.\.\.\(costCenters \? \{ split_rule_id: splitRuleId, project_id: optionalUuid\(input\.projectId\) \} : \{\}\)/);
});
