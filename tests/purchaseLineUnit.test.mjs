// PURCHASE-UNIT: the unit of a purchase line can be changed; what goes into stock is counted in the product's unit.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fromStockUnit, inStockUnit, lineUnitPatch, stockQuantityMissing, stockUnit } from "../src/lib/purchases/lineUnit.ts";
import { unitChoices } from "../src/lib/products/unitChoices.ts";
import { unitChoices as importUnitChoices } from "../src/modules/imports/lib/shipment.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const piece = { unit: "Ədəd" };
const line = (extra = {}) => ({ product_id: "p1", quantity: 10, unit: "Ədəd", unit_price: 50, stock_quantity: null, ...extra });

test("the same unit list as the import form", () => {
  assert.equal(importUnitChoices, unitChoices);
  assert.deepEqual(unitChoices("Ədəd", "Paket").slice(0, 2), ["Paket", "Ədəd"]);
});

test("another unit asks for the stock quantity, the product's own unit does not", () => {
  assert.deepEqual(lineUnitPatch(line(), "Paket", piece), { unit: "Paket", stock_quantity: 0 });
  assert.deepEqual(lineUnitPatch(line({ unit: "Paket", stock_quantity: 500 }), "Dəst", piece), { unit: "Dəst", stock_quantity: 500 });
  assert.deepEqual(lineUnitPatch(line({ unit: "Paket", stock_quantity: 500 }), "Ədəd", piece), { unit: "Ədəd", stock_quantity: null });
  assert.equal(lineUnitPatch(line(), "Kvadrat Metr", { unit: "m²" }).stock_quantity, null, "the same unit under another name");
  assert.equal(stockUnit({ unit: " " }), "Ədəd");
});

test("a purchase is not saved while a line's stock quantity is missing", () => {
  assert.equal(stockQuantityMissing(line()), false, "the product's own unit");
  assert.equal(stockQuantityMissing(line({ stock_quantity: 0 })), true);
  assert.equal(stockQuantityMissing(line({ stock_quantity: 0.004 })), true, "the database would keep 0.00");
  assert.equal(stockQuantityMissing(line({ stock_quantity: 500 })), false);
  assert.equal(stockQuantityMissing(line({ product_id: "", stock_quantity: 0 })), false, "an empty line");
  const form = read("src/modules/purchases/components/PurchaseForm.tsx");
  assert.match(form.slice(form.indexOf("const persistDocument"), form.indexOf("setSaving(true)")), /items\.find\(stockQuantityMissing\)/);
});

test("the assistant compares the line in the product's unit, and its fix comes back in the line's", () => {
  const packs = line({ unit: "Paket", stock_quantity: 500 });
  assert.deepEqual(inStockUnit(packs, piece), { ...packs, quantity: 500, unit: "Ədəd", unit_price: 1 });
  assert.equal(inStockUnit(line(), piece).quantity, 10);
  assert.deepEqual(fromStockUnit(packs, { unit_price: 1.2 }), { unit_price: 60 });
  assert.deepEqual(fromStockUnit(packs, { quantity: 400 }), { stock_quantity: 400 });
  assert.deepEqual(fromStockUnit(line(), { unit_price: 1.2 }), { unit_price: 1.2 });
});

test("saved, loaded and reset with the product", () => {
  assert.match(read("src/modules/purchases/lib/submitPurchase.ts"), /item\.stock_quantity \? \{ stock_quantity: item\.stock_quantity \}/);
  assert.match(read("src/modules/purchases/lib/fetchPurchases.ts"), /stock_quantity: row\.stock_quantity != null/);
  const form = read("src/modules/purchases/components/PurchaseForm.tsx");
  assert.equal(form.match(/stock_quantity: null,/g).length, 3, "no product, another product, a scanned product");
});

test("posting and reversing move the stock quantity", () => {
  const sql = read("supabase/migrations/20261231230000_purchase_line_unit.sql");
  assert.match(sql, /SELECT product_id, COALESCE\(stock_quantity, quantity\) AS quantity/);
  assert.match(sql, /SUM\(COALESCE\(pi\.stock_quantity, pi\.quantity\)\) AS qty/);
});
