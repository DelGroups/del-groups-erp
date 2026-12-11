// DELI-PRICE: the assistant's price checks compare per the product's stock unit (a metre, an m², a kg, a piece),
// with the same unit helpers the sales form, stock and cuts use. A metre price is never compared with a sheet's cost.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDraft, lineBaseQuantity } from "../src/lib/assistant/watch/rules.ts";
import { draftFromForm } from "../src/lib/assistant/watch/formDraft.ts";
import { summarizeDraft, unusualSignals } from "../src/lib/assistant/watch/unusual.ts";
import { saleLineBaseQuantity, saleLineBaseUnit } from "../src/modules/sales/lib/saleLineEdits.ts";
import { saleCutLine } from "../src/modules/sales/lib/saleCuts.ts";
import { fullMeasure } from "../src/lib/pieces/cutProduct.ts";
import { stockUnitBuyPrice } from "../src/lib/pieces/buyPrice.ts";
import { unitStockQuantity } from "../src/lib/products/productUnits.ts";

const P = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const TODAY = "2026-12-11";

// 1414 MATT as it is on the product card: bought 115 a 4 m sheet, sold 190 a sheet or 60 a metre.
const sheet = {
  id: P,
  name: "1414 MATT",
  unit: "Metr",
  inventory_mode: "polywood",
  is_dimensional: true,
  cut_mode: "length",
  base_length: 4,
  full_sheet_length_m: 4,
  base_width: 1.22,
  buy_price: 115,
  sell_price: 190,
  sell_price_cut: 60,
  extra_info: '@@PRICE_ROWS@@{"buy":[{"price":115,"unit":"piece"}],"sell":[{"price":190,"unit":"piece"},{"price":60,"unit":"meter"}]}',
};
// Nails kept in kg, sold by the piece (about 0.0083 kg each); screws in pieces, also sold by the box of 50.
const nails = { id: P, name: "Mismar 50", unit: "kq", buy_price: 5 };
const nailUnits = [{ unit: "Ədəd", factor: 0.0083, forSale: true, forPurchase: false, approx: true }];
const screws = { id: P, name: "Vint M8", unit: "Ədəd", buy_price: 2 };
const screwUnits = [{ unit: "Qutu", factor: 50, forSale: true, forPurchase: true }];

const ctx = (facts) => ({
  today: TODAY,
  rules: { B6: { enabled: true, params: { tolerance: 0.01, max_discount_pct: 30 } } },
  closedMonths: [],
  products: { [P]: { unit: facts.unit, sell_price: facts.sell_price ?? null, cost: facts.buy_price, usual_price: 190, usual_qty: 1, times: 5 } },
  partner: null,
});

/** The sales form's own path: its line → draftFromForm with the form's base() (as InvoiceForm passes it). */
function saleDraft(product, units, row) {
  const line = { product_id: P, product_name: product.name, quantity: 1, unit: product.unit, unit_price: 0, discount_percent: 0, vat_rate: 18, ...row };
  return draftFromForm({
    docType: "sale",
    date: TODAY,
    partnerId: null,
    lines: [line],
    total: 0,
    paid: 0,
    payments: [],
    base: () => ({
      baseQuantity: saleLineBaseQuantity(line, product, units),
      baseUnit: saleLineBaseUnit(product),
      listPrice: row.listPrice ?? null,
      costProduct: product.cut_mode ? product : null,
    }),
  });
}
const belowCost = (product, units, row) => checkDraft(saleDraft(product, units, row), ctx(product)).find((i) => i.code === "below_cost");

test("a sheet product bought per sheet costs per metre: 115 / 4 m = 28.75", () => {
  assert.equal(stockUnitBuyPrice(sheet, 115), 28.75);
  assert.equal(stockUnitBuyPrice(screws, 2), 2, "a product without cutting is bought per its own unit");
});

test("metre line: 60 AZN a metre is above 28.75 a metre (the false warning Del saw); 20 a metre is below", () => {
  assert.equal(belowCost(sheet, undefined, { unit: "Metr", quantity: 1, unit_price: 60, polywood_sale_mode: "linear_m", polywood_length_m: 1 }), undefined);
  const i = belowCost(sheet, undefined, { unit: "Metr", quantity: 2, unit_price: 20, polywood_sale_mode: "linear_m", polywood_length_m: 2 });
  assert.deepEqual(i.params, { product: "1414 MATT", price: 20, cost: 28.75, unit: "Metr" });
});

test("sheet line: 190 a sheet is fine; 100 a sheet is 25 a metre, below cost; the fix is the form's sheet price", () => {
  assert.equal(belowCost(sheet, undefined, { unit: "Vərəq", quantity: 1, unit_price: 190, polywood_sale_mode: "full_sheet" }), undefined);
  const i = belowCost(sheet, undefined, { unit: "Vərəq", quantity: 1, unit_price: 100, polywood_sale_mode: "full_sheet", listPrice: 190 });
  assert.deepEqual([i.params.price, i.params.cost, i.params.unit, i.fix.value], [25, 28.75, "Metr", 190]);
});

test("m² line of a sheet sold by length: 2.44 m² of a 1.22 m wide sheet is 2 m", () => {
  const row = { unit: "m²", quantity: 2.44, unit_price: 30, polywood_sale_mode: "linear_m", polywood_length_m: 2, polywood_width_m: 1.22 };
  assert.equal(saleLineBaseQuantity(row, sheet), 2);
  // 2.44 × 30 = 73.2 for 2 m = 36.6 a metre: above cost.
  assert.equal(belowCost(sheet, undefined, row), undefined);
  assert.equal(belowCost(sheet, undefined, { ...row, unit_price: 20 }).params.price, 24.4);
});

test("kg / piece: nails kept in kg and sold by the piece are compared per kg", () => {
  // 1000 nails ≈ 8.3 kg; at 0.05 a nail that is 6.02 a kg, above 5.
  assert.equal(belowCost(nails, nailUnits, { unit: "Ədəd", quantity: 1000, unit_price: 0.05 }), undefined);
  const i = belowCost(nails, nailUnits, { unit: "Ədəd", quantity: 1000, unit_price: 0.03 });
  assert.deepEqual([i.params.price, i.params.cost, i.params.unit], [3.61, 5, "kq"]);
  // What it weighed wins over the approximate factor (the form's weighed line).
  assert.equal(saleLineBaseQuantity({ unit: "Ədəd", quantity: 1000, actual_quantity: 9 }, nails, nailUnits), 9);
});

test("box (qutu): 1 box of 50 at 120 is 2.40 a piece, above 2; at 80 it is 1.60, below; no unit warning", () => {
  const ok = checkDraft(saleDraft(screws, screwUnits, { unit: "Qutu", quantity: 1, unit_price: 120 }), ctx(screws));
  assert.deepEqual(ok.map((i) => i.code), []);
  const i = belowCost(screws, screwUnits, { unit: "Qutu", quantity: 1, unit_price: 80 });
  assert.deepEqual([i.params.price, i.params.cost, i.params.unit], [1.6, 2, "Ədəd"]);
});

test("a unit the product is not sold in: unit warning only, no price guess", () => {
  const issues = checkDraft(saleDraft(screws, screwUnits, { unit: "Paket", quantity: 1, unit_price: 1 }), ctx(screws));
  assert.deepEqual(issues.map((i) => i.code), ["unit_mismatch"]);
});

test("discounts count: 60 a metre less 60% is 24 a metre, below 28.75", () => {
  const i = belowCost(sheet, undefined, { unit: "Metr", quantity: 1, unit_price: 60, discount_percent: 60, polywood_sale_mode: "linear_m", polywood_length_m: 1 });
  assert.equal(i.params.price, 24);
});

test("the history of a sheet product mixes metres and sheets: no 'far from the usual price' on it", () => {
  const issues = checkDraft(saleDraft(sheet, undefined, { unit: "Metr", quantity: 1, unit_price: 60, polywood_sale_mode: "linear_m", polywood_length_m: 1 }), ctx(sheet));
  assert.deepEqual(issues.map((i) => i.code), []);
});

test("the assistant and the form agree on every conversion (stock units, lots and cuts use the same numbers)", () => {
  const rows = [
    { unit: "Metr", quantity: 3, polywood_sale_mode: "linear_m", polywood_length_m: 3 },
    { unit: "Vərəq", quantity: 2, polywood_sale_mode: "full_sheet" },
    { unit: "m²", quantity: 2.44, polywood_sale_mode: "linear_m", polywood_length_m: 2, polywood_width_m: 1.22 },
  ];
  for (const row of rows) {
    // The cut plan's demand: a whole sheet is fullMeasure metres, a cut its length.
    const cut = saleCutLine({ id: "r", ...row }, sheet);
    const formMetres = cut.kind === "full" ? cut.count * fullMeasure(sheet) : cut.count * cut.length;
    const draft = saleDraft(sheet, undefined, row);
    assert.equal(lineBaseQuantity(draft.lines[0]), formMetres, `${row.unit}: the watch and the cut plan`);
  }
  for (const [product, units, row] of [
    [screws, screwUnits, { unit: "Qutu", quantity: 3 }],
    [nails, nailUnits, { unit: "Ədəd", quantity: 600 }],
    [screws, screwUnits, { unit: "Ədəd", quantity: 7 }],
  ]) {
    // The stock quantity the form saves (lineStockQuantity → unitStockQuantity; null = already in the product's unit).
    const formStock = unitStockQuantity(product, units, row, "sale") ?? row.quantity;
    assert.equal(lineBaseQuantity(saleDraft(product, units, row).lines[0]), formStock, `${row.unit}: the watch and stock`);
  }
});

test("what Claude is sent: per stock unit, and no usual price that mixes units", () => {
  const draft = saleDraft(sheet, undefined, { unit: "Vərəq", quantity: 1, unit_price: 190, polywood_sale_mode: "full_sheet" });
  const c = ctx(sheet);
  const [line] = summarizeDraft(draft, c, unusualSignals(draft, c)).lines;
  assert.deepEqual(
    [line.quantity, line.unit, line.baseQuantity, line.baseUnit, line.pricePerBase, line.costPerBase, line.usualPrice],
    [1, "Vərəq", 4, "Metr", 47.5, 28.75, null]
  );
});

test("the chat's product line gives the sale price per unit, from the sales form's own price rules", async () => {
  const { productPrices } = await import("../src/lib/assistant/context.ts");
  const text = productPrices({ ...sheet, extra_info: '@@PRICE_ROWS@@{"buy":[{"price":115,"unit":"piece"}],"sell":[{"price":190,"unit":"piece"},{"price":60,"unit":"square_meter"}]}' });
  assert.equal(text, "sale price 60 per Metr, 190 per Vərəq, 60 per m²");
  assert.equal(productPrices({ unit: "Ədəd", sell_price: 2.5 }), "sale price 2.5 per Ədəd");
});
