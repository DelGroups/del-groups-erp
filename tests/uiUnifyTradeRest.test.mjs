// UI-UNIFY-TRADE-REST: contracts, quotations and imports on the approved look, only while UI_UNIFIED is on.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h, Fragment } from "react";
import { arrangeDocumentActions } from "../src/lib/documents/arrangeActions.ts";
import { readNativeOptions } from "../src/lib/ui/nativeOptions.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const form = read("src/modules/imports/components/ImportFormScreen.tsx");
const posting = read("src/modules/imports/components/PostingPanel.tsx");
const contracts = read("src/modules/contracts/components/ContractsScreen.tsx");
const quote = read("src/modules/crm/components/QuotationBuilderModal.tsx");
const control = read("src/components/ui/UnifiedControl.tsx");

test("a page names its own buttons and dangerous actions; nothing is dropped", () => {
  const deal = ["won", "lost", "quote", "print"].map((key) => ({ key, primary: key === "won" }));
  const out = arrangeDocumentActions(deal, { show: ["quote", "print", "won", "convert"], last: ["lost"] });
  assert.deepEqual(out.filter((a) => !a.menu).map((a) => a.key), ["quote", "print", "won"]);
  assert.deepEqual(out.filter((a) => a.menu).map((a) => [a.key, a.destructive]), [["lost", true]]);
  const contract = arrangeDocumentActions([{ key: "print" }, { key: "status" }, { key: "delete" }], { last: ["status", "delete"] });
  assert.deepEqual(contract.map((a) => [a.key, !!a.menu, !!a.destructive]), [["print", false, false], ["status", true, true], ["delete", true, true]]);
  // Reactivating a cancelled contract is not a dangerous action.
  const cancelled = arrangeDocumentActions([{ key: "print" }, { key: "status" }, { key: "delete" }], { last: ["delete"] });
  assert.deepEqual(cancelled.map((a) => [a.key, !!a.destructive]), [["print", false], ["status", false], ["delete", true]]);
});

test("a native list's options become the Combobox's: placeholder without dashes, groups, joined texts", () => {
  const read1 = readNativeOptions([
    h("option", { key: "e", value: "" }, "-- Hesab seçin --"),
    h(Fragment, { key: "f" }, [h("option", { key: 1, value: 1 }, "ACC", " · ", "Kassa")]),
    h("optgroup", { key: "g", label: "Bank" }, h("option", { value: "b", disabled: true }, "Bank")),
    null,
    false,
  ]);
  assert.deepEqual(read1, { options: [{ value: "1", label: "ACC · Kassa", disabled: false }, { value: "b", label: "Bank", disabled: true }], placeholder: "Hesab seçin", canBeEmpty: true });
  assert.equal(readNativeOptions([h("option", { key: 1, value: "", disabled: true }, "Seçin"), h("option", { key: 2 }, "AZN")]).canBeEmpty, false);
  assert.deepEqual(readNativeOptions(h("option", null, "AZN")).options, [{ value: "AZN", label: "AZN", disabled: false }]);
});

test("the native field stays while UI_UNIFIED is off", () => {
  assert.match(control, /if \(!unified\) return children;/);
});

test("imports: one primary button and one menu that keeps the page's links", () => {
  assert.match(form, /const savePrimary = !unified \|\| !stageMode \|\| dirty;/);
  assert.match(form, /unified && stageMode \? null : <RowActionsMenu/);
  assert.match(form, /menuLinks: unified \? linkItems : undefined/);
  assert.match(posting, /\.\.\.\(stage\?\.menuLinks \?\? \[\]\)/);
  assert.match(posting, /nextPrimary=\{!unified \|\| !dirty\}/);
  for (const href of ["/imports/reports", "/settings/imports"]) assert.ok(form.includes(`href: "${href}"`), href);
});

test("contracts and quotations keep the old look while UI_UNIFIED is off", () => {
  assert.match(contracts, /figuresKey=\{unified \? "contracts-figures-open" : undefined\}/);
  assert.match(contracts, /actions=\{unified \? arrangeDocumentActions\(actions, .*\) : actions\}/);
  for (const status of ["DRAFT", "SENT", "WON"]) assert.equal(quote.split(`submit("${status}")`).length, 3, `${status} in both button rows`);
  assert.equal(quote.match(/variant="primary"/g).length, 1);
});

test("quotation form: standard dialog, product search with quick-create, VAT % in the totals box under the lines", () => {
  const form = quote.slice(quote.indexOf("if (unified) {"), quote.indexOf('<div className="fixed inset-0'));
  assert.match(form, /<Dialog[\s\S]*size="xl"[\s\S]*dismissOutside=\{false\}/);
  assert.match(quote, /unified \? \(\s*<LineProductCell[\s\S]*?clearable/);
  // Every field of the old form is in the new one.
  for (const part of ["setValidUntil", "setNotes", "setDiscount", "setTaxRate", "DocumentCurrencyFields", "AznEquivalent", "{linesGrid}"]) assert.ok(form.includes(part), part);
  assert.ok(form.indexOf("{linesGrid}") < form.indexOf('t("crm.quote.taxRate")'));
});
