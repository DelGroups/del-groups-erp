// UI-UNIFY-FINANCE: accounts, payments, cash transfers, ledger and expenses on the approved look, only while UI_UNIFIED is on.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relabelKeys } from "../src/lib/ui/relabelKeys.ts";
import { arrangeDocumentActions } from "../src/lib/documents/arrangeActions.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const A = "src/modules/accounting/components/";
const E = "src/modules/expenses/components/";

test("expense record: the main steps stay buttons, the rest go in the menu, cancelling last and red", () => {
  const all = ["edit", "submit", "post", "approve", "reject", "reimburse", "attachments", "cancel", "dateChange"].map((key) => ({ key }));
  const out = arrangeDocumentActions(all, { show: ["edit", "submit", "post", "approve", "reimburse"], last: ["cancel"] });
  assert.equal(out.length, all.length);
  assert.equal(out.at(-1).key, "cancel");
  assert.equal(out.at(-1).destructive, true);
  assert.deepEqual(out.filter((a) => a.menu).map((a) => a.key), ["reject", "attachments", "dateChange", "cancel"]);
  assert.match(read(`${E}ExpensesScreen.tsx`), /actions=\{unified \? arrangeDocumentActions\(actions, \{ show: \["edit", "submit", "post", "approve", "reimburse"\], last: \["cancel"\] \}\) : actions\}/);
});

test("expense form: every refusal names its field and is shown there; all buttons stay", () => {
  const s = read(`${E}ExpenseFormModal.tsx`);
  for (const field of ["date", "category", "employee", "account", "amount", "vatAccount"]) {
    assert.ok(s.includes(`fail("${field}"`), field);
    assert.ok(s.includes(`errorUnder("${field}")`), field);
  }
  assert.match(s, /error && !\(unified && errorField\)/);
  for (const key of ["common.cancel", "expenses.doc.saveDraft", "expenses.doc.sendForApproval", "expenses.doc.saveAndPost"]) assert.ok(s.includes(`"${key}"`), key);
});

test("lists: figures collapse only with the flag", () => {
  assert.equal(read(`${A}AccountingScreens.tsx`).match(/figuresKey=\{unified \? "[a-z-]+" : undefined\}/g).length, 3);
  assert.match(read(`${E}ExpensesScreen.tsx`), /figuresKey=\{unified \? "expenses-figures-open" : undefined\}/);
});

test("cash transfer document: cancel keeps its rule and moves into the menu", () => {
  const s = read(`${A}cashTransfers/CashTransferDetailPage.tsx`);
  assert.match(s, /tr\.status !== "posted" \|\| !can\("can_manage_finance"\) \? null : unified \? \(/);
  assert.match(s, /key: "cancel"[^\n]*destructive: true, onSelect: \(\) => setAsking\(true\)/);
});

test("sentence-case labels: only the named keys change, functions and the rest stay", () => {
  const fetchAll = () => [];
  const def = { model: { fetchAll }, fields: [{ name: "code", labelKey: "a.b" }, { name: "x", labelKey: "c.d", options: [{ value: "a.b", labelKey: "a.b" }] }] };
  const out = relabelKeys(def, { "a.b": "new" });
  assert.equal(out.model.fetchAll, fetchAll);
  assert.deepEqual(out.fields, [{ name: "code", labelKey: "new" }, { name: "x", labelKey: "c.d", options: [{ value: "a.b", labelKey: "new" }] }]);
  assert.equal(def.fields[0].labelKey, "a.b");
});
