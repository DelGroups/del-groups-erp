// "+ New unit" on document lines: the shared list of units, conversion in the forms that keep the product's unit.
import assert from "node:assert/strict";
import test from "node:test";
import { anyUnits, quantityInBase, quantityInUnit } from "../src/lib/products/productUnits.ts";
import { addProductUnitToStore, productUnitsSnapshot, subscribeProductUnits, withProductUnit } from "../src/lib/products/productUnitsStore.ts";

const box = { unit: "Qutu", factor: 12, forPurchase: true, forSale: true };
const roll = { unit: "Top", factor: 100, forPurchase: true, forSale: false };

test("a stock form offers the units of both sides, the product's own first", () => {
  assert.deepEqual(anyUnits({ unit: "Ədəd" }, [roll, box]), ["Ədəd", "Qutu", "Top"]);
  assert.deepEqual(anyUnits({ unit: null }, []), ["Ədəd"]);
});

test("a quantity typed in another unit is kept in the product's, and shows as typed", () => {
  for (const [typed, factor] of [[3, 12], [0.25, 50], [1.5, 0.333333], [7, 1]]) {
    assert.equal(quantityInUnit(quantityInBase(typed, factor), factor), typed);
  }
  assert.equal(quantityInBase(3, 12), 36);
});

test("a unit added from a line is in the list of every open form", () => {
  const before = withProductUnit(null, "p1", roll);
  assert.deepEqual(withProductUnit(before, "p1", box).get("p1"), [roll, box]);
  assert.deepEqual(withProductUnit(before, "p1", { ...roll, factor: 90 }).get("p1"), [{ ...roll, factor: 90 }]);
  assert.equal(before.get("p1").length, 1);
});

test("the list is read once for all the forms; a failed read leaves the old unit choices", async () => {
  let reads = 0;
  let heard = 0;
  const off = subscribeProductUnits(() => heard++, async () => (reads++, null));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(productUnitsSnapshot(), null);
  const read = async () => (reads++, new Map([["p1", [roll]]]));
  const off2 = subscribeProductUnits(() => heard++, read);
  subscribeProductUnits(() => {}, read);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(reads, 2);
  assert.equal(heard, 2);
  addProductUnitToStore("p1", box);
  assert.deepEqual(productUnitsSnapshot().get("p1"), [roll, box]);
  off();
  off2();
});
