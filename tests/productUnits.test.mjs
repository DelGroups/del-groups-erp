// PRODUCT-UNITS: which units a product is bought and sold in, and how much of its own unit each one is.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { allowedUnits, hasUnitRules, productUnitRows, productUnitsIssue, unitFactor, unitFactorValue, unitsOf, unitStockQuantity } from "../src/lib/products/productUnits.ts";
import { defaultInvoiceUnitForProduct, getProductSaleUnitOptions, resolveInvoiceLineUnitPrice } from "../src/modules/sales/lib/resolveInvoiceLinePrice.ts";
import { addScannedLine } from "../src/modules/sales/lib/saleLineEdits.ts";
import { saleLineLots } from "../src/modules/sales/lib/submitSale.ts";
import { lineUnitChoices, lineUnitRefused, setLineQtyPurchase, setLineUnit } from "../src/modules/imports/lib/shipment.ts";
import { formatRpcError } from "../src/lib/forms/rpcErrors.ts";
import { splitStockQuantities } from "../src/modules/imports/lib/lineWarehouses.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const chair = { id: "c", unit: "Ədəd", sell_price: 10 };
const UNITS = [
  { unit: "Paket", factor: 50, forPurchase: true, forSale: true },
  { unit: "Dəst", factor: 4, forPurchase: true, forSale: false },
  { unit: "Kq", factor: 0.02, forPurchase: false, forSale: true },
];

test("only the product's own unit and the ones it has for that side", () => {
  assert.deepEqual(allowedUnits(chair, [], "purchase"), ["Ədəd"]);
  assert.deepEqual(allowedUnits(chair, UNITS, "purchase"), ["Ədəd", "Paket", "Dəst"]);
  assert.deepEqual(allowedUnits(chair, UNITS, "sale"), ["Ədəd", "Paket", "Kq"]);
  assert.equal(unitFactor(chair, UNITS, "Metr", "sale"), null);
  assert.equal(unitFactor(chair, UNITS, "Dəst", "sale"), null, "bought, not sold");
  assert.equal(unitFactor(chair, [], "Şət", "sale"), 1, "the old sales label of a piece");
});

test("stock quantity = quantity × factor; none in the product's own unit", () => {
  const q = (unit, quantity) => unitStockQuantity(chair, UNITS, { unit, quantity }, "purchase");
  assert.equal(q("Paket", 10), 500);
  assert.equal(q("Ədəd", 10), null);
  assert.equal(q(" ədəd", 10), null);
  assert.equal(q("Metr", 10), 0, "not allowed");
  assert.equal(unitStockQuantity(chair, [{ ...UNITS[0], factor: 0.333333 }], { unit: "Paket", quantity: 10 }, "sale"), 3.33);
});

test("metre and sheet products and services keep their own rules", () => {
  for (const p of [{ unit: "Metr" }, { unit: "Ədəd", is_dimensional: true }, { unit: "Ədəd", inventory_mode: "polywood" }, { unit: "Xidmət", is_service: true }]) {
    assert.equal(hasUnitRules(p), false);
  }
  assert.equal(unitsOf(chair, null), undefined, "the table is not there yet");
  assert.deepEqual(unitsOf(chair, new Map()), []);
});

test("sales: a chair is never offered in metres; a pack costs its pieces", () => {
  const priced = { ...chair, extra_info: undefined, units: UNITS };
  assert.deepEqual(getProductSaleUnitOptions({ ...chair, units: [] }), ["Ədəd"]);
  assert.deepEqual(getProductSaleUnitOptions(priced), ["Ədəd", "Paket", "Kq"]);
  assert.equal(defaultInvoiceUnitForProduct({ ...priced, unit: "Dəst" }), "Dəst");
  assert.equal(resolveInvoiceLineUnitPrice(priced, { unit: "Paket" }), 500);
  assert.equal(resolveInvoiceLineUnitPrice({ ...priced, price_wholesale: 8 }, { unit: "Paket", priceTier: "wholesale" }), 400);
  assert.equal(resolveInvoiceLineUnitPrice(priced, { unit: "Ədəd" }), 10);
});

test("sales: a scan does not raise a line in packs, and a single lot gives the pieces", () => {
  const lines = [{ id: "1", product_id: "c", product_name: "x", unit: "Paket", quantity: 2 }];
  const apply = (row, quantity) => ({ ...row, product_id: "c", unit: "Ədəd", quantity });
  const out = addScannedLine(lines, "c", apply, () => ({ id: "2", product_id: "", product_name: "" }), undefined, (row) => row.unit === "Ədəd");
  assert.deepEqual(out.map((r) => `${r.quantity} ${r.unit}`), ["2 Paket", "1 Ədəd"]);
  assert.deepEqual(saleLineLots({ quantity: 2, stock_quantity: 100, lots: [{ lot_id: "l", qty: 1 }] }), [{ lot_id: "l", qty: 100 }]);
});

test("imports: the stock quantity follows the unit and the quantity, its split too", () => {
  const p = { id: "c", code: "", name: "x", unit: "Ədəd", sheetLengthM: null, units: UNITS };
  let line = { key: "k", productId: "c", qtyPurchase: 3, purchaseUnit: "Ədəd", qtyStock: 3, warehouses: [] };
  line = setLineUnit(line, "Paket", p);
  assert.equal(line.qtyStock, 150);
  line = setLineQtyPurchase(line, 5, p);
  assert.equal(line.qtyStock, 250);
  assert.deepEqual(splitStockQuantities(line, [{ qtyPurchase: 2 }, { qtyPurchase: 3 }], null), [100, 150]);
  assert.deepEqual(lineUnitChoices(line, p), ["Ədəd", "Paket", "Dəst"]);
  assert.equal(lineUnitRefused({ purchaseUnit: "Metr" }, p), true);
  assert.equal(lineUnitRefused({ purchaseUnit: "Metr" }, { ...p, units: undefined }), false, "before the SQL");
  assert.equal(setLineUnit({ ...line, qtyStock: 7 }, "Vərəq", { ...p, sheetLengthM: 4 }).qtyStock, 7, "sheets: by their length");
});

test("the product form's rows", () => {
  const row = (extra) => ({ key: "1", unit: "Paket", factor: "50", forPurchase: true, forSale: true, ...extra });
  assert.equal(productUnitsIssue([], "Ədəd"), null);
  assert.equal(productUnitsIssue([row({ unit: "", factor: "" })], "Ədəd"), null, "an empty row is left out");
  assert.equal(productUnitsIssue([row({ unit: "" })], "Ədəd"), "unitMissing");
  assert.equal(productUnitsIssue([row({ unit: "ədəd" })], "Ədəd"), "unitBase");
  assert.equal(productUnitsIssue([row(), row({ key: "2" })], "Ədəd"), "unitTwice");
  assert.equal(productUnitsIssue([row({ factor: "0" })], "Ədəd"), "factorMissing");
  assert.equal(productUnitsIssue([row({ forPurchase: false, forSale: false })], "Ədəd"), "sideMissing");
  assert.equal(unitFactorValue("0,25"), 0.25);
  assert.equal(unitFactorValue("-1"), 0);
  assert.deepEqual(productUnitRows([row(), row({ unit: "", factor: "" })]), [{ unit: "Paket", factor: 50, forPurchase: true, forSale: true }]);
});

test("the database's refusal reads as a sentence", () => {
  const t = (key, params) => `${key} ${params?.product}|${params?.unit}`;
  assert.equal(formatRpcError("unit_not_allowed: Eiffel: ağ: Metr", t), "rpcErrors.unitNotAllowed Eiffel: ağ|Metr");
});

test("migration: helpers closed, both sides checked, stock moves by the product's unit", () => {
  const sql = read("supabase/migrations/20270103100000_product_units.sql");
  for (const fn of ["_unit_key(text)", "_line_unit_factor(uuid, text, text)", "_line_stock_quantity(uuid, text, numeric, text)"]) {
    assert.ok(sql.includes(`revoke all on function public.${fn} from public, anon, authenticated;`), fn);
  }
  assert.match(sql, /_line_stock_quantity\([\s\S]{0,140}'purchase'\)/);
  assert.equal(sql.match(/_line_stock_quantity\(NULLIF[^\n]*'sale'\)/g).length, 2);
  assert.match(sql, /enable row level security/);
});
