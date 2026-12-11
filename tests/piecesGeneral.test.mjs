import test from "node:test";
import assert from "node:assert/strict";

const { parsePieces, formatPieces, totalMeasure, fullMeasure, measureUnit, cutModeOf, pieceLabel } = await import("../src/lib/pieces/cutProduct.ts");
const { planCuts, fittingPieces } = await import("../src/lib/pieces/planCuts.ts");
const { bestPieceWarehouse } = await import("../src/lib/pieces/pieceWarehouse.ts");
const { cutBuyPrice } = await import("../src/lib/pieces/buyPrice.ts");
const { approxQuantity, unitFactorValue, unitPrice, unitStockQuantity, weightFarOff } = await import("../src/lib/products/productUnits.ts");
const { planSaleCuts, pieceSizes, offStep } = await import("../src/modules/sales/lib/saleCuts.ts");
const { resolveInvoiceLineUnitPrice, getProductSaleUnitOptions } = await import("../src/modules/sales/lib/resolveInvoiceLinePrice.ts");
const { pieceRows, pieceSizeRows } = await import("../src/modules/polywood/lib/pieceInventory.ts");
const { mapSaleItemToRpcPayload } = await import("../src/modules/sales/lib/submitSale.ts");
const { storedPieces, readStoredPieces } = await import("../src/modules/inventory/lib/initialBalanceHelpers.ts");
const { isPiecesGeneralEnabled } = await import("../src/lib/features/piecesGeneral.ts");

const fmt = (n) => String(n);
const LEN = { mode: "length", fullMeasure: 4, fullWidth: null, minRemnant: 0 };
const p = (id, length_m, piece_type = "full", extra = {}) => ({ id, length_m, piece_type, created_at: "2026-01-01", ...extra });
const PLY = { id: "ply", name: "Ply", code: "1", unit: "Metr", inventory_mode: "polywood", is_dimensional: true, base_length: 4, full_sheet_length_m: 4, sell_price: 60 };
const GLASS = { ...PLY, id: "g", name: "Glass", code: "2", unit: "m²", cut_mode: "area", base_length: 2, base_width: 1, full_sheet_length_m: 2 };

test("the flag is off unless it is true", () => {
  assert.equal(isPiecesGeneralEnabled({}), false);
  assert.equal(isPiecesGeneralEnabled({ PIECES_GENERAL: "true" }), true);
});

test("piece lists: lengths, rolls and sides", () => {
  assert.deepEqual(parsePieces("4, 4,2.5", "length").pieces.map((x) => x.length_m), [4, 4, 2.5]);
  assert.equal(parsePieces("3x100", "length").pieces.length, 3);
  const area = parsePieces("2.44x1.22, 2*2x1", "area");
  assert.deepEqual(area.pieces.map((x) => [x.side_l, x.side_w]), [[2.44, 1.22], [2, 1], [2, 1]]);
  assert.equal(totalMeasure(area.pieces), 6.977);
  assert.deepEqual(parsePieces("abc, 2", "length").bad, ["abc"]);
  assert.deepEqual(parsePieces("4", "area").bad, ["4"]);
  assert.equal(formatPieces(area.pieces), "2.44x1.22, 2x1, 2x1");
});

test("the opening balance keeps the sides", () => {
  assert.deepEqual(storedPieces({ unit: "m²", piece_lengths_input: "2x1" }), ["2x1"]);
  assert.deepEqual(readStoredPieces([4, "2x1"]).map((x) => x.length_m), [4, 2]);
});

test("measures", () => {
  assert.equal(cutModeOf({ unit: "Metr" }), null);
  assert.equal(measureUnit(GLASS), "m²");
  assert.equal(fullMeasure(GLASS), 2);
  assert.equal(pieceLabel(p("a", 2, "cut", { side_l: 2, side_w: 1 }), "area", fmt), "2 × 1 m");
});

test("the suggested piece leaves the least and lines do not share one", () => {
  const stock = [p("a", 4), p("b", 4), p("c", 2.5, "cut"), p("d", 2, "cut")];
  const plan = planCuts([{ id: "1", kind: "cut", count: 1, length: 2 }, { id: "2", kind: "cut", count: 1, length: 2 }, { id: "3", kind: "full", count: 1 }, { id: "4", kind: "full", count: 2 }], stock, LEN);
  assert.equal(plan.get("1").steps[0].piece.id, "d");
  assert.equal(plan.get("2").steps[0].piece.id, "c");
  assert.equal(plan.get("2").steps[0].rests[0].length_m, 0.5);
  assert.equal(plan.get("3").short, false);
  assert.equal(plan.get("4").short, true);
});

test("a picked piece wins and a small remnant is scrap", () => {
  const plan = planCuts([{ id: "1", kind: "cut", count: 1, length: 3.8, pieceId: "a" }], [p("a", 4), p("b", 3.8, "cut")], { ...LEN, minRemnant: 0.5 });
  const [step] = plan.get("1").steps;
  assert.equal(step.piece.id, "a");
  assert.equal(step.scrap, 0.2);
  assert.equal(step.rests.length, 0);
  assert.deepEqual(fittingPieces({ id: "1", kind: "cut", count: 1, length: 3 }, [p("a", 4), p("x", 4), p("s", 1, "cut")], LEN).map((x) => x.length_m), [4]);
});

test("an area cut leaves at most two rectangles", () => {
  const plan = planCuts([{ id: "1", kind: "cut", count: 1, length: 1, width: 0.5 }], [p("g", 2, "full", { side_l: 2, side_w: 1 })], { mode: "area", fullMeasure: 2, fullWidth: 1, minRemnant: 0 });
  const rests = plan.get("1").steps[0].rests;
  assert.ok(rests.length <= 2);
  assert.equal(Math.round(rests.reduce((s, r) => s + r.length_m, 0) * 1000) / 1000, 1.5);
});

test("a whole sheet and two metres are two lines of one invoice", () => {
  const rows = [
    { id: "1", product_id: "ply", warehouse_id: "w", unit: "Vərəq", quantity: 1, polywood_sale_mode: "full_sheet" },
    { id: "2", product_id: "ply", warehouse_id: "w", unit: "Metr", quantity: 2, polywood_length_m: 2, polywood_sale_mode: "linear_m" },
  ];
  const plans = planSaleCuts(rows, () => PLY, () => [p("a", 4), p("b", 4)]);
  assert.equal(plans.get("1").steps[0].whole, true);
  assert.equal(plans.get("2").steps[0].rests[0].length_m, 2);
  assert.notEqual(plans.get("1").steps[0].piece.id, plans.get("2").steps[0].piece.id);
  assert.equal(pieceSizes([p("a", 4), p("b", 4), p("c", 2, "cut")], PLY, fmt), "2 × 4 m, 1 × 2 m");
  assert.equal(offStep({ ...rows[1], quantity: 2.3, polywood_length_m: 2.3 }, { ...PLY, cut_step: 0.5 }), true);
});

test("the warehouse of the pieces", () => {
  const rows = [{ warehouse_id: "a", length_m: 4 }, { warehouse_id: "b", length_m: 100 }];
  assert.equal(bestPieceWarehouse(rows, "a"), "a");
  assert.equal(bestPieceWarehouse(rows, "c"), "b");
  assert.equal(bestPieceWarehouse([], "c"), null);
});

test("each unit has its own price, else base price × factor", () => {
  const nail = { unit: "kg", sell_price: 10 };
  const units = [{ unit: "Ədəd", factor: 1 / 120, forSale: true, forPurchase: true, approx: true, salePrice: 0.1, purchasePrice: null }, { unit: "Qutu", factor: 5, forSale: true, forPurchase: true, approx: false, salePrice: null, purchasePrice: 40 }];
  assert.equal(unitPrice(nail, units, "Ədəd", "sale", 10), 0.1);
  assert.equal(unitPrice(nail, units, "Qutu", "sale", 10), 50);
  assert.equal(unitPrice(nail, units, "Qutu", "purchase", 7), 40);
  assert.equal(unitFactorValue("1/120"), 0.008333);
  assert.deepEqual(approxQuantity(nail, units, "kg", 25), { quantity: 3000, unit: "Ədəd", approx: true });
  assert.equal(unitStockQuantity(nail, units, { unit: "Ədəd", quantity: 500, actual_quantity: 4.1 }, "sale"), 4.1);
  assert.equal(unitStockQuantity(nail, units, { unit: "Qutu", quantity: 2, actual_quantity: 4.1 }, "sale"), 10);
  assert.equal(weightFarOff(4.1, 4.17, null), false);
  assert.equal(weightFarOff(3, 4.17, null), true);
});

test("a cut product is sold by its own units", () => {
  assert.ok(getProductSaleUnitOptions({ ...PLY, cut_unit_name: "Rulon" }).includes("Rulon"));
  assert.deepEqual(getProductSaleUnitOptions(GLASS), ["m²", "Vərəq"]);
  assert.equal(resolveInvoiceLineUnitPrice({ ...GLASS, sell_price: 20 }, { unit: "m²", quantity: 1 }), 20);
  assert.equal(cutBuyPrice({ ...PLY, buy_price: 12 }, true), 12);
});

test("the sale payload has the new keys only when they are set", () => {
  const base = { product_id: "x", product_name: "x", quantity: 2, unit: "Metr", unit_price: 1, total: 2 };
  const plain = mapSaleItemToRpcPayload(base);
  for (const key of ["cut_piece_id", "polywood_pieces", "polywood_width_m", "actual_quantity"]) assert.equal(key in plain, false);
  assert.equal(mapSaleItemToRpcPayload({ ...base, actual_quantity: 4.1 }).actual_quantity, 4.1);
});

test("the piece inventory goes down to each size", () => {
  const names = { warehouses: new Map([["w", "Anbar 1"], ["v", "Anbar 2"]]), lots: new Map([["l", "L-1"]]) };
  const pieces = [p("a", 4), p("b", 4), p("c", 2, "cut", { lot_id: "l" }), p("d", 2, "cut")].map((x, i) => ({ ...x, product_id: "ply", warehouse_id: i === 3 ? "v" : "w" }));
  const rows = pieceRows([PLY, GLASS], pieces, names);
  assert.deepEqual(rows.map((r) => [r.name, r.warehouse, r.measure, r.asFull, r.full, r.cut]), [["Ply", "Anbar 1", 10, 2.5, 2, 1], ["Ply", "Anbar 2", 2, 0.5, 0, 1], ["Glass", "—", 0, 0, 0, 0]]);
  assert.equal(rows[0].lots, "L-1");
  assert.deepEqual(pieceSizeRows(rows[0], PLY, names, fmt).map((r) => [r.size, r.pieces.length]), [["4 m", 2], ["2 m", 1]]);
  assert.equal(pieceRows([PLY, GLASS], pieces, names, { kind: "cut" }).length, 2);
  assert.equal(pieceRows([PLY, GLASS], pieces, names, { product: "g" }).length, 1);
});
