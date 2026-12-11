// UNIFIED-LOOK-4: products, plywood import, stock check and the stock turnover report in the unified look.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bestItem } from "../src/lib/shell/shell.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("the plywood import belongs to the plywood page's app", () => {
  const item = (p) => ({ path: p });
  const sections = [{ id: "dashboard", items: [item("/")] }, { id: "inventory", items: [item("/products"), item("/polywood")] }];
  assert.equal(bestItem(sections, "/dashboard/inventory/polywood/import")?.item.path, "/polywood");
  assert.equal(bestItem(sections, "/products/new")?.item.path, "/products");
});

test("the new product page keeps all its buttons, in the header, tied to the form", () => {
  const form = read("src/components/products/ProductForm.tsx");
  assert.match(form, /type="submit" form=\{formId\}/);
  assert.match(form, /saveAndDuplicate/);
  const page = read("src/app/products/new/page.client.tsx");
  assert.match(page, /formId="product-new"/);
  assert.match(page, /renderPage=/);
});

test("the turnover report still has a refresh button: the one of its filter bar", () => {
  const page = read("src/modules/inventory/components/InventoryTurnoverPage.tsx");
  assert.match(page, /<ReportFiltersPanel[\s\S]*onApply=\{\(\) => void loadReport\(\)\}/);
});
