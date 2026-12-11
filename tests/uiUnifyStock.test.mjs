// UI-UNIFY-STOCK: products, warehouses, transfers and counts on the approved look, only while UI_UNIFIED is on.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sentenceCase } from "../src/lib/ui/sentenceCase.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const I = "src/modules/inventory/components/";

test("sentence case: Azerbaijani letters, abbreviations, placeholders already filled in", () => {
  assert.equal(sentenceCase("Anbarlar və Stok İdarəetməsi", "az"), "Anbarlar və stok idarəetməsi");
  assert.equal(sentenceCase("Yeni Anbar Əlavə Et", "az-AZ"), "Yeni anbar əlavə et");
  assert.equal(sentenceCase("3 Anbar", "az"), "3 anbar");
  assert.equal(sentenceCase("Məbləğ Fərqi (AZN)", "az"), "Məbləğ fərqi (AZN)");
  assert.equal(sentenceCase("Toplu əlavə et (Excel/CSV)", "az"), "Toplu əlavə et (Excel/CSV)");
  assert.equal(sentenceCase("Ünvan / Qeyd", "az"), "Ünvan / qeyd");
  assert.equal(sentenceCase("Save & Duplicate", "en"), "Save & duplicate");
});

test("texts and labels stay as written while UI_UNIFIED is off", () => {
  const s = read("src/components/ui/UnifiedText.tsx");
  assert.match(s, /unified \? sentenceCase\(t\(key, params\), locale\) : t\(key, params\)/);
  assert.match(s, /: <>\{children\}<\/>/);
});

test("count page: every action is a button or in the menu, the old row stays with the flag off", () => {
  const s = read(`${I}InventoryCountDetailPage.tsx`);
  const menu = s.slice(s.indexOf("const menuActions"), s.indexOf("const badges"));
  for (const key of ["date", "zero", "reopen", "unpost", "delete"]) assert.ok(menu.includes(`key: "${key}"`), key);
  for (const key of ["unpost", "delete"]) assert.match(menu, new RegExp(`key: "${key}"[^}]*destructive: true`), key);
  for (const label of ["markUncountedZero", "reopen", "unpost", "editHeader", "saveProgress", "submitForReview", "validateApply", "startCounting"]) {
    assert.ok(s.slice(s.indexOf("const headerActions")).includes(`"inventoryCount.${label}"`), label);
  }
  // Same conditions as the buttons they replace.
  assert.match(menu, /isPosted && isAdmin \? \[\{ key: "unpost"/);
  assert.match(menu, /status !== "posted" \? \[\{ key: "delete"/);
});

test("stock lists and records: figures collapse, nothing is dropped, the flag decides", () => {
  const s = read(`${I}InventoryScreens.tsx`);
  assert.equal(s.match(/figuresKey=\{unified \? "[a-z-]+" : undefined\}/g).length, 5);
  assert.equal(s.match(/actions=\{unified \? arrangeDocumentActions\(actions.*\) : actions\}/g).length, 4);
});

test("transfer: cancel moves into the menu; warehouse errors are said under the field", () => {
  const doc = read(`${I}stockTransfers/StockTransferDocPage.tsx`);
  assert.match(doc, /RowActionsMenu[^\n]*key: "cancel"[^\n]*destructive: true, onSelect: \(\) => setAsking\(true\)/);
  assert.match(doc, /tr\.status !== "completed" \|\| !can\("can_manage_warehouses"\) \? null/);
  const form = read(`${I}StockTransferNewPage.tsx`);
  assert.equal(form.match(/if \(!unified\) showError/g).length, 2);
  assert.match(form, /\{warehouseError\}/);
});

test("warehouses, lots and the stock forms look like the sales and purchase screens", () => {
  const w = read(`${I}WarehousesPage.tsx`);
  // The view engine brings its own page frame; the product figures and both actions stay.
  const unified = w.slice(w.indexOf("if (unified) {"), w.indexOf("const figures = ("));
  assert.match(unified, /<EngineScreen<WarehouseRecord>/);
  assert.doesNotMatch(unified, /<PageLayout>/);
  assert.match(unified, /onClick=\{openCreateModal\}/);
  assert.match(unified, /openEditModal\(r\)/);
  assert.match(read(`${I}LotsScreen.tsx`), /figuresKey=\{unified \? "lots-figures-open" : undefined\}/);
  // The header buttons of the two new-document pages: Cancel plus what the form had.
  assert.match(read(`${I}StockTransferNewPage.tsx`), /unified \? null : <div className="flex justify-end">\{confirmButton\}<\/div>/);
  const intake = read(`${I}InitialBalanceForm.tsx`);
  assert.equal(intake.match(/void handleSaveDraft\(\)/g).length, 2);
  assert.equal(intake.match(/void handlePost\(\)/g).length, 2);
});
