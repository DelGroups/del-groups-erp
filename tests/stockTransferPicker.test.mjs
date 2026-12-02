// STK-2: the stock transfer form can pick a product on a line and find products by name or code.
// Pure line rules (pick, merge, missing product, search outcome) and the form wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyPickedProduct, isLineMissingProduct, pickedFromRecord, searchOutcome, TRANSFERABLE_PRODUCT_WHERE } from "../src/modules/inventory/lib/stockTransferLines.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const empty = (id) => ({ id, product_id: "", product_code: "", product_name: "", unit: "Ədəd", barcode: "", offcut_id: null, quantity: 1, available_stock: 0 });
const filled = (id, pid, qty, stock, offcut = null) => ({ id, product_id: pid, product_code: "C-" + pid, product_name: "N-" + pid, unit: "Ədəd", barcode: null, offcut_id: offcut, quantity: qty, available_stock: stock });

test("a product picked on an empty line fills it with the source stock", () => {
  const picked = pickedFromRecord({ id: "p1", code: "MDF-1", name: "MDF 18", unit: "Ədəd", barcode: "123" }, 70);
  assert.deepEqual(picked, { product_id: "p1", product_code: "MDF-1", product_name: "MDF 18", unit: "Ədəd", barcode: "123", available_stock: 70 });
  const out = applyPickedProduct([empty("a")], "a", picked);
  assert.equal(out.length, 1);
  assert.equal(out[0].product_id, "p1");
  assert.equal(out[0].quantity, 1);
  assert.equal(out[0].available_stock, 70);
  assert.equal(out[0].offcut_id, null);
  assert.equal(pickedFromRecord({ name: "no id" }, 1), null);
  assert.equal(pickedFromRecord({ id: "p2", name: "X" }, NaN).available_stock, 0);
  assert.equal(pickedFromRecord({ id: "p2", name: "X" }, 1).unit, "Ədəd", "a missing unit becomes Ədəd");
});

test("the same product on another line takes the quantity (capped by stock) and the picked line goes away", () => {
  const lines = [filled("a", "p1", 3, 4), empty("b")];
  const picked = pickedFromRecord({ id: "p1", name: "N" }, 4);
  const out = applyPickedProduct(lines, "b", picked);
  assert.deepEqual(out.map((l) => [l.id, l.quantity]), [["a", 4]]);
  const out2 = applyPickedProduct([filled("a", "p1", 1, 10), empty("b")], "b", picked);
  assert.deepEqual(out2.map((l) => [l.id, l.quantity]), [["a", 2]]);
  // A Polywood offcut line of the same product is not merged into.
  const out3 = applyPickedProduct([filled("a", "p1", 1, 2, "piece-1"), empty("b")], "b", picked);
  assert.equal(out3.length, 2);
  // Changing the product of a filled line drops its chosen lots.
  const withLots = [{ ...filled("a", "p9", 1, 5), lots: [{ lot_id: "L", qty: 1 }] }];
  assert.equal(applyPickedProduct(withLots, "a", picked)[0].lots, undefined);
  // An unknown line changes nothing.
  assert.deepEqual(applyPickedProduct(lines, "zzz", picked), lines);
});

test("lines without a product are marked; the search box outcome; services and kits are not offered", () => {
  assert.equal(isLineMissingProduct(empty("a")), true);
  assert.equal(isLineMissingProduct(filled("a", "p1", 1, 1)), false);
  assert.deepEqual(searchOutcome([]), { kind: "none" });
  assert.deepEqual(searchOutcome(["x"]), { kind: "one", match: "x" });
  assert.equal(searchOutcome(["x", "y"]).kind, "many");
  assert.deepEqual(TRANSFERABLE_PRODUCT_WHERE, { is_service: false, is_composite: false });
});

test("the form: product cell on lines, name / code search after an exact barcode miss, a visible message", () => {
  const page = read("src/modules/inventory/components/StockTransferNewPage.tsx");
  assert.match(page, /<LineProductCell/);
  assert.match(page, /where=\{TRANSFERABLE_PRODUCT_WHERE\}/);
  assert.match(page, /isLineMissingProduct\(line\) \? t\("stockTransfer\.lineNeedsProduct"\)/);
  assert.match(page, /searchProductsInWarehouse\(fromWarehouseId, text\)/);
  assert.match(page, /role="alert"[\s\S]*\{searchMessage\}/);
  assert.match(page, /<EntityLookup\s+entity="product"/, "the old table gets a product lookup on empty rows too");
  for (const m of [azMessages, enMessages, ruMessages]) {
    for (const k of ["pickProduct", "lineNeedsProduct", "searchNotFound", "searchChoose"]) assert.ok(m.stockTransfer[k], k);
  }
});
