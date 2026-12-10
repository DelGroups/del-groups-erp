// UI-UNIFY-TRADE: the approved look changes of the sales screens, only while UI_UNIFIED is on.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { plainPlaceholder } from "../src/lib/ui/plainPlaceholder.ts";
import { nextTrail, trailCrumbs, withoutNewForm } from "../src/lib/shell/shell.ts";
import { arrangeDocumentActions } from "../src/lib/documents/arrangeActions.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("placeholders lose their dashes", () => {
  assert.equal(plainPlaceholder("-- Müştərini seçin --"), "Müştərini seçin");
  assert.equal(plainPlaceholder("— seçin —"), "seçin");
  assert.equal(plainPlaceholder("Ödəniş hesabı seçin"), "Ödəniş hesabı seçin");
  assert.equal(plainPlaceholder("Ad - soyad"), "Ad - soyad");
});

test("back from editing an invoice: its crumbs do not go through the new-invoice form", () => {
  const stored = [{ path: "/sales/new", label: "Yeni satış fakturası" }];
  const trail = nextTrail(withoutNewForm(stored, "/sales/1"), { path: "/sales/1", label: "SS-1" }, false);
  assert.deepEqual(trail, [{ path: "/sales/1", label: "SS-1" }]);
  const base = [{ label: "Ticarət", href: "/sales" }, { label: "Satış", href: "/sales" }, { label: "SS-1" }];
  assert.deepEqual(trailCrumbs(trail, base).map((c) => c.label), ["Ticarət", "Satış", "SS-1"]);
  // Already stored that way, and other trails are left alone.
  assert.deepEqual(withoutNewForm([...stored, { path: "/sales/1", label: "SS-1" }], "/sales/1").map((e) => e.path), ["/sales/1"]);
  assert.deepEqual(withoutNewForm([{ path: "/customers/7", label: "A" }], "/sales/1").map((e) => e.path), ["/customers/7"]);
  assert.deepEqual(withoutNewForm(stored, "/sales/new"), stored);
});

test("invoice actions: at most three buttons, everything else in the menu, void last", () => {
  const all = ["amend", "pay", "print", "export_xlsx", "export_pdf", "delivery_act", "change_date", "xml", "json", "send", "void"].map((key) => ({ key, label: key, onClick() {}, primary: key === "pay" }));
  const out = arrangeDocumentActions(all);
  assert.deepEqual(out.map((a) => a.key).sort(), all.map((a) => a.key).sort(), "nothing removed");
  assert.deepEqual(out.filter((a) => !a.menu).map((a) => a.key), ["amend", "print", "pay"]);
  assert.equal(out.at(-1).key, "void");
  assert.equal(out.at(-1).destructive, true);
  const draft = arrangeDocumentActions([{ key: "edit", primary: true }, { key: "pay" }, { key: "print" }, { key: "void" }]);
  assert.deepEqual(draft.filter((a) => !a.menu).map((a) => a.key), ["print", "pay", "edit"]);
});

test("the changes depend on UI_UNIFIED", () => {
  for (const f of ["SalesScreen", "SalesDashboard", "SaleFormScreen", "SaleNewPage", "InvoiceForm"]) assert.match(read(`src/modules/sales/components/${f}.tsx`), /const unified = useUiUnified\(\)/, f);
  assert.match(read("src/modules/sales/components/SaleFormScreen.tsx"), /actions=\{unified \? arrangeDocumentActions\(actions\) : actions\}/);
});
