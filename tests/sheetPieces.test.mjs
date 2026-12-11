// Sheet products (polywood pieces): cutting, whole-sheet price, piece lengths, the pieces list. The database side
// is checked by supabase/tests/sheet_pieces.sql.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cutSource, evaluateSmartCut } from "../src/lib/polywood/smartCut.ts";
import { lengthsFromMetres } from "../src/lib/polywood/metricReceive.ts";
import { groupSheetPieces, sheetPieceLines } from "../src/modules/polywood/lib/sheetPieces.ts";
import { getProductSaleUnitOptions, resolveInvoiceLineUnitPrice } from "../src/modules/sales/lib/resolveInvoiceLinePrice.ts";

const piece = (id, length_m, piece_type) => ({ id, product_id: "p", warehouse_id: "w", length_m, piece_type, status: "available" });
const SHEETS = [piece("a", 4, "full"), piece("b", 4, "full")];
const PRODUCT = {
  id: "p",
  name: "1414 MATT",
  unit: "Metr",
  is_dimensional: true,
  inventory_mode: "polywood",
  full_sheet_length_m: 4,
  sell_price: 190,
  sell_price_cut: 60,
  extra_info: '@@PRICE_ROWS@@{"buy":[{"price":115,"unit":"piece"}],"sell":[{"price":190,"unit":"piece"},{"price":60,"unit":"square_meter"}]}',
};

test("2 m of a whole 4 m sheet asks for a cut and says what is left", () => {
  const result = evaluateSmartCut(2, SHEETS, 4);
  assert.equal(result.kind, "cut");
  assert.equal(result.remainderM, 2);
  assert.deepEqual(cutSource(2, SHEETS, 4), { kind: "sheet", sourceM: 4, lengthM: 2, restM: 2 });
});

test("a 2 m off-cut is used before a sheet is cut", () => {
  const pieces = [...SHEETS, piece("c", 2, "cut")];
  assert.equal(evaluateSmartCut(2, pieces, 4).kind, "exact");
  assert.deepEqual(cutSource(2, pieces, 4), { kind: "ready", lengthM: 2 });
});

test("too many metres is short; whole sheets need no cut", () => {
  assert.equal(cutSource(9, SHEETS, 4).kind, "short");
  assert.equal(cutSource(8, SHEETS, 4).kind, "sheets");
  assert.equal(cutSource(6, SHEETS, 4).restM, 2);
});

test("a sheet product is sold by metre, sheet or m², a sheet at its own price", () => {
  const options = getProductSaleUnitOptions(PRODUCT);
  assert.deepEqual(options, ["Metr", "Vərəq", "m²"]);
  assert.equal(resolveInvoiceLineUnitPrice(PRODUCT, { unit: "Vərəq", quantity: 1 }), 190);
  assert.equal(resolveInvoiceLineUnitPrice(PRODUCT, { unit: "Metr", quantity: 2, polywood_length_m: 2 }), 60);
  assert.equal(resolveInvoiceLineUnitPrice(PRODUCT, { unit: "m²", quantity: 1 }), 60);
});

test("metres without lengths become whole sheets and the rest", () => {
  assert.deepEqual(lengthsFromMetres(16, 4), [4, 4, 4, 4]);
  assert.deepEqual(lengthsFromMetres(10.5, 4), [4, 4, 2.5]);
  assert.deepEqual(lengthsFromMetres(0, 4), []);
});

test("the pieces list groups by product and warehouse", () => {
  const rows = groupSheetPieces(
    [{ id: "p", name: "1414", code: "1", full_sheet_length_m: 4 }, { id: "q", name: "x", code: "2" }],
    [...SHEETS, piece("c", 2, "cut"), piece("d", "1.5", "cut"), piece("e", 2, "cut")],
    new Map([["w", "Polywood"]])
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].metres, 13.5);
  assert.equal(rows[0].sheets, 2);
  assert.equal(rows[0].cutText, "2× 2 m, 1× 1.5 m");
  assert.deepEqual(sheetPieceLines(rows[0]).map((r) => [r.lengths[0], r.pieces]), [[4, 2], [2, 2], [1.5, 1]]);
  assert.equal(rows[1].pieces, 0);
});

test("a purchase draft keeps the piece lengths", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20270104100000_sheet_pieces.sql", import.meta.url), "utf8");
  assert.match(sql, /NULLIF\(left\(btrim\(v_item->>'piece_lengths'\)/);
  assert.match(readFileSync(new URL("../src/modules/purchases/lib/submitPurchase.ts", import.meta.url), "utf8"), /piece_lengths: item\.piece_lengths/);
});
