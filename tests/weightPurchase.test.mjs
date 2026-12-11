// WEIGHT-PURCHASE (Q3): a purchase line in an approximate unit (3000 nails, 1 nail about 0.0083 kg) takes what the
// goods weighed; the stock gets the weight, the line keeps both, and a weight far off the expected one is flagged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { unitStockQuantity, weighedLine } from "../src/lib/products/productUnits.ts";

const nails = { unit: "kq", weight_tolerance_pct: 5 };
const units = [{ unit: "Ədəd", factor: 0.0083, forPurchase: true, forSale: true, approx: true }, { unit: "Qutu", factor: 25, forPurchase: true, forSale: false }];

test("a line in an approximate unit: expected weight until weighed, then the weighed one", () => {
  const line = { unit: "Ədəd", quantity: 3000 };
  assert.deepEqual(weighedLine(nails, units, line, "purchase"), { unit: "kq", value: 24.9, expected: 24.9, weighed: false, far: false, tolerance: 5 });
  const weighed = weighedLine(nails, units, { ...line, actual_quantity: 25.6 }, "purchase");
  assert.equal(weighed.value, 25.6);
  assert.equal(weighed.weighed, true);
  assert.equal(weighed.far, false);
  // Into stock goes the weight.
  assert.equal(unitStockQuantity(nails, units, { ...line, actual_quantity: 25.6 }, "purchase"), 25.6);
  // 28 kg is more than 5% off 24.9 kg.
  assert.equal(weighedLine(nails, units, { ...line, actual_quantity: 28 }, "purchase").far, true);
  // The default tolerance is 10%.
  assert.equal(weighedLine({ unit: "kq" }, units, { ...line, actual_quantity: 26.5 }, "purchase").far, false);
});

test("any other line has no weight to type", () => {
  assert.equal(weighedLine(nails, units, { unit: "Qutu", quantity: 2, actual_quantity: 51 }, "purchase"), null);
  assert.equal(weighedLine(nails, units, { unit: "kq", quantity: 2 }, "purchase"), null);
  // ...and a weight left on it does not change its stock.
  assert.equal(unitStockQuantity(nails, units, { unit: "Qutu", quantity: 2, actual_quantity: 51 }, "purchase"), 50);
});

test("the purchase sends the weight and reads it back", () => {
  assert.match(readFileSync("src/modules/purchases/lib/submitPurchase.ts", "utf8"), /actual_quantity: Number\(item\.actual_quantity\)/);
  assert.match(readFileSync("src/modules/purchases/lib/fetchPurchases.ts", "utf8"), /actual_quantity: Number\(row\.stock_quantity\)/);
});
