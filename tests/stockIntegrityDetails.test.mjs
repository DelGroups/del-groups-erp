// Stock check rows and the plywood import crumb in the user's language.
import test from "node:test";
import assert from "node:assert/strict";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";
import { stockIssueDetails, STOCK_ISSUE_KINDS } from "../src/modules/inventory/lib/stockIntegrity.ts";
import { appCrumbs } from "../src/lib/shell/shell.ts";

const tOf = (messages) => (key, params = {}) => {
  const text = key.split(".").reduce((o, k) => o?.[k], messages);
  assert.equal(typeof text, "string", key);
  return text.replace(/\{(\w+)\}/g, (_, k) => String(params[k]));
};
const SAMPLES = {
  total_mismatch: "products.stock = 1.00, warehouses sum = 4.00",
  stock_only_in_list: "products.stock = 3, every warehouse row = 0",
  no_stock_row: "products.stock = 0",
  null_warehouse_row: "stock without warehouse = 2",
  null_row_no_default: "stock without warehouse = 2",
  polywood_mismatch: "products.stock = 10 m, available pieces = 8.5 m",
  polywood_no_pieces: "products.stock = 10 m",
  fifo_mismatch: "warehouses sum = -5, FIFO layers = 0.0000",
  subcategory_lost: "sub_categories.name = A, B = C",
  category_text_differs: "category_id → Stol, text = ∅",
  duplicate_code: "code = X1",
  duplicate_barcode: "barcode = 200",
  duplicate_name: "name = stol",
  service_or_composite: "composite",
};

test("every detail the report writes has a text in the three languages", () => {
  for (const messages of [azMessages, enMessages, ruMessages]) {
    for (const issue of STOCK_ISSUE_KINDS) {
      const details = SAMPLES[issue];
      if (details === undefined) continue; // no_category: no details
      const text = stockIssueDetails({ issue, details }, tOf(messages), String);
      assert.notEqual(text, details, issue);
      assert.doesNotMatch(text, /products\.|warehouses sum|undefined|\{/, issue);
    }
  }
  assert.equal(stockIssueDetails({ issue: "fifo_mismatch", details: SAMPLES.fifo_mismatch }, tOf(enMessages), String), "In warehouses: -5, in FIFO batches: 0");
});

test("a detail in an unknown form stays as it is", () => {
  assert.equal(stockIssueDetails({ issue: "total_mismatch", details: "something new" }, tOf(azMessages), String), "something new");
  assert.equal(stockIssueDetails({ issue: "no_category", details: "" }, tOf(azMessages), String), "");
});

test("the plywood import is one crumb under the plywood page, with its name", () => {
  const crumbs = appCrumbs({ app: { title: "Stock", href: "/products" }, item: { path: "/polywood", title: "Plywood" }, pathname: "/dashboard/inventory/polywood/import", t: tOf(azMessages) });
  assert.deepEqual(crumbs, [{ label: "Stock", href: "/products" }, { label: "Plywood", href: "/polywood" }, { label: "Polywood idxal" }]);
});
