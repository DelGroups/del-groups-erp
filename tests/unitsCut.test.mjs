// UNITS-CUT: a product cut by length (cable, hose, pipe) may also be sold in units of its own on top of metres, its
// whole one and m²: 1 Rulon = 100 m. A line in it is a metre line of quantity × factor metres for stock, cuts, cost
// and the assistant; its price is its own or the metre price times the factor. Stock counts take any unit of a product.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cutExtraUnit, cutOwnUnits, cutUnitMetres, cutUnitsAllowed, cutUnitsOf } from "../src/lib/pieces/cutUnits.ts";
import { getProductSaleUnitOptions, resolveInvoiceLineUnitPrice } from "../src/modules/sales/lib/resolveInvoiceLinePrice.ts";
import { saleLineBaseQuantity, saleLineMetres, saleQuantityPatch, saleSheetAvailable, saleSheetUnitPatch } from "../src/modules/sales/lib/saleLineEdits.ts";
import { resolveMixedDimensionalCall } from "../src/modules/sales/lib/submitSale.ts";
import { productUnitsIssue } from "../src/lib/products/productUnits.ts";

const P = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const rulon = { unit: "Rulon", factor: 100, forSale: true, forPurchase: true };
// A hose: 2.50 a metre cut, 2 a metre for whole 25 m coils (Bağlama, its whole one).
const hose = {
  id: P,
  name: "Şlanq 1/2",
  unit: "Metr",
  is_dimensional: true,
  cut_mode: "length",
  cut_unit_name: "Bağlama",
  base_length: 25,
  full_sheet_length_m: 25,
  sell_price: 2,
  sell_price_cut: 2.5,
};
const withUnits = { ...hose, cut_units: [rulon] };
const line = (patch) => ({ id: "l1", product_id: P, quantity: 1, unit: "Metr", unit_price: 0, total: 0, discount_percent: 0, polywood_sale_mode: "linear_m", polywood_length_m: 1, ...patch });

test("only products cut by length get extra units; their own units are left out", () => {
  assert.equal(cutUnitsAllowed(hose), true);
  assert.equal(cutUnitsAllowed({ ...hose, cut_mode: "area" }), false);
  assert.equal(cutUnitsAllowed({ unit: "Ədəd" }), false);
  assert.deepEqual(cutOwnUnits(hose), ["Metr", "Bağlama", "m²"]);
  const map = new Map([[P, [rulon, { unit: "Bağlama", factor: 25, forSale: true, forPurchase: true }]]]);
  assert.deepEqual(cutUnitsOf(hose, map), [rulon]);
  assert.equal(cutUnitsOf({ ...hose, cut_mode: "area" }, map), undefined);
  assert.equal(cutUnitsOf(hose, null), undefined);
  assert.equal(cutExtraUnit(hose, [rulon], "Metr"), undefined);
  assert.equal(cutExtraUnit(hose, [rulon], "rulon"), rulon);
  assert.equal(cutUnitMetres(rulon, 2.5), 250);
});

test("the sales unit list and price of a coil", () => {
  assert.deepEqual(getProductSaleUnitOptions(withUnits), ["Metr", "Bağlama", "m²", "Rulon"]);
  assert.deepEqual(getProductSaleUnitOptions(hose), ["Metr", "Bağlama", "m²"]);
  // 100 m are whole coils: 100 × the whole-coil metre price; its own price when it has one.
  assert.equal(resolveInvoiceLineUnitPrice(withUnits, { unit: "Rulon", quantity: 1 }), 200);
  assert.equal(resolveInvoiceLineUnitPrice({ ...hose, cut_units: [{ ...rulon, salePrice: 220 }] }, { unit: "Rulon", quantity: 1 }), 220);
  // Other units keep their prices.
  assert.equal(resolveInvoiceLineUnitPrice(withUnits, { unit: "Metr", quantity: 3, polywood_sale_mode: "linear_m", polywood_length_m: 3 }), 2.5);
});

test("a line in coils is a metre line of quantity × 100 m", () => {
  const patch = saleSheetUnitPatch(line({ quantity: 2 }), withUnits, "Rulon");
  assert.equal(patch.polywood_sale_mode, "linear_m");
  assert.equal(patch.polywood_length_m, 200);
  const row = line({ ...patch, quantity: 2 });
  assert.equal(saleLineMetres(row), 200);
  assert.equal(saleQuantityPatch(row, withUnits, 3).polywood_length_m, 300);
  assert.equal(saleLineBaseQuantity(row, withUnits), 200);
  // 450 m in stock is 4.5 coils.
  assert.equal(saleSheetAvailable(row, withUnits, 450, 18), 4.5);
  // Out of stock: 200 m, cut like any 200 m line.
  const call = resolveMixedDimensionalCall({ ...row, sale_item_type: undefined, polywood_sale_mode: "linear_m" });
  assert.equal(call?.amount, 200);
  // Metre lines are as before.
  assert.equal(saleLineMetres(line({ quantity: 7, polywood_length_m: 7 })), 7);
  assert.equal(saleLineBaseQuantity(line({ quantity: 7 }), withUnits), 7);
  // A unit the product does not have: not counted.
  assert.equal(saleLineBaseQuantity(line({ unit: "Paket", polywood_length_m: null }), withUnits), null);
});

test("the product card refuses the units a cut product has anyway", () => {
  const row = (unit) => ({ key: unit, unit, factor: "25", forPurchase: true, forSale: true });
  assert.equal(productUnitsIssue([row("Bağlama")], "Metr", ["Bağlama", "m²"]), "unitBase");
  assert.equal(productUnitsIssue([row("Rulon")], "Metr", ["Bağlama", "m²"]), null);
  assert.equal(productUnitsIssue([row("Metr")], "Metr"), "unitBase");
});
