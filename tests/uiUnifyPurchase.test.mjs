// UI-UNIFY-PURCHASE: the approved look changes of the purchase screens, only while UI_UNIFIED is on.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { arrangeDocumentActions } from "../src/lib/documents/arrangeActions.ts";
import { nextTrail, withoutNewForm } from "../src/lib/shell/shell.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const screen = read("src/modules/purchases/components/PurchasesScreen.tsx");
const form = read("src/modules/purchases/components/PurchaseForm.tsx");
const page = read("src/modules/purchases/components/PurchaseNewPage.tsx");

test("purchase invoice: edit, print and pay stay buttons, everything else is in the menu, void last", () => {
  const all = ["edit", "pay", "print", "export_xlsx", "export_pdf", "change_date", "xml", "json", "send", "void"].map((key) => ({ key, primary: key === "pay" }));
  const out = arrangeDocumentActions(all);
  assert.deepEqual(out.map((a) => a.key).sort(), all.map((a) => a.key).sort(), "nothing removed");
  assert.deepEqual(out.filter((a) => !a.menu).map((a) => a.key), ["edit", "print", "pay"]);
  assert.deepEqual(out.filter((a) => a.destructive).map((a) => a.key), ["void"]);
  assert.equal(out.at(-1).key, "void");
  const draft = arrangeDocumentActions([{ key: "edit", primary: true }, { key: "pay" }, { key: "print" }, { key: "void" }]);
  assert.deepEqual(draft.filter((a) => !a.menu).map((a) => a.key), ["print", "pay", "edit"]);
});

test("the old screens stay while UI_UNIFIED is off", () => {
  for (const [name, source] of Object.entries({ screen, form, page })) assert.match(source, /const unified = useUiUnified\(\)/, name);
  assert.match(screen, /figuresKey=\{unified \? "purchases-figures-open" : undefined\}/);
  assert.match(screen, /actions=\{unified \? arrangeDocumentActions\(actions\) : actions\}/);
  assert.match(screen, /t\(unified \? "tradeUi\.purchasesTitle" : "purchases\.title"\)/);
  assert.match(page, /if \(unified && !loading\)/);
  assert.match(form, /const supplierMissing = unified && /);
});

test("the form keeps every action of the old header: cancel, draft, post, amend, date-only amend", () => {
  const start = form.indexOf("const actionButtons = unified ? (");
  const unified = form.slice(start, form.indexOf(") : (\n    <div className", start));
  for (const part of ["onClick={onCancel}", 'persistDocument("draft")', 'persistDocument("post")', 'persistDocument("amend")', "dateChange.open(", "setAmendDialogOpen(true)"]) assert.ok(unified.includes(part), part);
  // One primary at a time: posting, or saving the amendment.
  assert.equal(unified.match(/variant="primary"/g).length, 2);
});

test("crumbs do not go back through the new-purchase form", () => {
  const trail = withoutNewForm([{ path: "/purchases/new", label: "Yeni alış fakturası" }], "/purchases/1");
  assert.deepEqual(nextTrail(trail, { path: "/purchases/1", label: "AS-1" }, false).map((e) => e.path), ["/purchases/1"]);
});
