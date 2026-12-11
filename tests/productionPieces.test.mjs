// PRODUCTION-PIECES (Q4): production takes the pieces of a product sold with cutting from any warehouse; the
// warehouse's type ("polywood") is no longer looked at.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mergeWarehouseCatalogs } from "../src/modules/production/lib/warehouseProductCatalog.ts";
import { mostPiecesWarehouse } from "../src/modules/production/lib/warehouseStock.ts";

const item = (id, name, mode, stock) => ({ id, product_id: id, name, inventory_mode: mode, realStock: stock, stock, stock_quantity: stock, code: null, unit: "m", buy_price: 0, cost_price: 0, unitCost: 0, barcode: null, qr_code: null });

test("a warehouse lists both kinds: cut products with their pieces' metres", () => {
  const standard = [item("v", "Vint", "standard", 120), item("p", "Plywood", "polywood", 0)];
  const cut = [item("p", "Plywood", "polywood", 37.5), item("v", "Vint", "standard", 0)];
  assert.deepEqual(mergeWarehouseCatalogs(standard, cut).map((r) => [r.id, r.stock]), [["p", 37.5], ["v", 120]]);
});

test("no warehouse on the line: the one with the most of the product's pieces", () => {
  assert.equal(mostPiecesWarehouse([{ warehouse_id: "a", length_m: 4 }, { warehouse_id: "b", length_m: 3 }, { warehouse_id: "b", length_m: "2.5" }]), "b");
  assert.equal(mostPiecesWarehouse([]), null);
});

test("the production code does not look for a warehouse of type polywood", () => {
  const action = readFileSync("src/modules/production/actions/production.ts", "utf8");
  assert.doesNotMatch(action, /POLYWOOD_WAREHOUSE_TYPE|warehouse_type === "polywood"/);
  assert.match(action, /fetchWarehouseCatalog\(admin, warehouseId\)/);
  const stock = readFileSync("src/modules/production/lib/warehouseStock.ts", "utf8");
  assert.match(stock, /input\.inventoryMode == null && input\.warehouseType === POLYWOOD_WAREHOUSE_TYPE/);
});
