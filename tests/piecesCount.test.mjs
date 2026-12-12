// PIECES-COUNT (Q2): a stock count of a product sold with cutting takes its pieces as they are typed ("4, 4, 2.5",
// "3x100", "2.44x1.22, 5*2x1"), shows where the count and the book differ per size, and can be filled from a file.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countImport,
  countImportTemplate,
  countPieceMode,
  countPieces,
  countPiecesInput,
  countPiecesText,
  parseCountPieces,
  pieceSizeDifferences,
} from "../src/modules/inventory/lib/countPieces.ts";
import { readFileSync } from "node:fs";

const line = (patch) => ({
  id: "l1", line_no: 1, product_id: "p1", product_code: "PW-1", product_name: "1414 MATT", unit: "Metr", barcode: null,
  is_metric: true, full_sheet_length_m: 4, expected_qty: 10, expected_full_sheets: 2, expected_cut_pieces: [2],
  actual_qty: null, actual_full_sheets: null, actual_cut_pieces: null, unit_cost: 28.75, difference: null,
  variance_value: null, drift_qty: 0, applied_qty: null, applied_value: null, ...patch,
});

test("pieces typed for a length product: commas, spaces, three of 100", () => {
  assert.deepEqual(parseCountPieces("4, 4 2.5", "length").pieces.map((p) => p.length_m), [4, 4, 2.5]);
  assert.deepEqual(parseCountPieces("3x100", "length").pieces.map((p) => p.length_m), [100, 100, 100]);
  assert.deepEqual(parseCountPieces("4, abc", "length").bad, ["abc"]);
  assert.deepEqual(countPiecesInput(1, parseCountPieces("2.5", "length").pieces, "length"), { kind: "pieces", full_sheets: 1, cut_pieces: [2.5] });
});

test("pieces typed for an area product keep their sides; a bare number is its m²", () => {
  const read = parseCountPieces("2.44 x 1.22, 2*2x0.5, 0.75", "area");
  assert.deepEqual(read.bad, []);
  assert.deepEqual(read.pieces, [
    { length_m: 2.977, side_l: 2.44, side_w: 1.22 },
    { length_m: 1, side_l: 2, side_w: 0.5 },
    { length_m: 1, side_l: 2, side_w: 0.5 },
    { length_m: 0.75 },
  ]);
  const input = countPiecesInput(0, read.pieces, "area");
  assert.deepEqual(input.cut_pieces, [2.977, 1, 1, 0.75]);
  assert.deepEqual(input.cut_sides, [[2.44, 1.22], [2, 0.5], [2, 0.5], null]);
  // Shown again the way it was typed.
  assert.equal(countPiecesText(countPieces(input.cut_pieces, input.cut_sides)), "2.44x1.22, 2x0.5, 2x0.5, 0.75");
  assert.equal(countPieceMode({ unit: "m²" }), "area");
  assert.equal(countPieceMode({ unit: "Metr" }), "length");
});

test("the count and the book per size: only the sizes that differ", () => {
  // Book: 2 whole (4 m) + one 2 m. Counted: 1 whole + 2 m + 1.5 m.
  const l = line({ actual_full_sheets: 1, actual_cut_pieces: [2, 1.5], actual_qty: 7.5 });
  assert.deepEqual(pieceSizeDifferences(l), [
    { size: "4 m", expected: 2, counted: 1 },
    { size: "1.5 m", expected: 0, counted: 1 },
  ]);
  // Area: 2×0.5 and 0.5×2 are the same size.
  const glass = line({
    unit: "m²", full_sheet_length_m: 3, expected_full_sheets: 0, expected_cut_pieces: [1], expected_cut_sides: [[2, 0.5]],
    actual_full_sheets: 0, actual_cut_pieces: [1], actual_cut_sides: [[0.5, 2]],
  });
  assert.deepEqual(pieceSizeDifferences(glass), []);
  // Not counted yet: nothing to compare.
  assert.deepEqual(pieceSizeDifferences(line({})), []);
});

test("a file fills the count by code or barcode", () => {
  const lines = [
    line({}),
    line({ id: "l2", product_code: "VT-8", product_name: "Vint", unit: "Ədəd", barcode: "4760001", is_metric: false, full_sheet_length_m: null }),
    line({ id: "l3", product_code: "GL-4", unit: "m²", full_sheet_length_m: 3 }),
  ];
  const rows = [
    ["Kod", "Barkod", "Məhsul", "Say", "Tam", "Hissələr"],
    ["pw-1", "", "", "", "2", "2, 1.5"],
    ["", "4760001", "", "120", "", ""],
    ["GL-4", "", "", "", "1", "2x0.5"],
    ["XX-9", "", "", "3", "", ""],
    ["VT-8", "", "", "abc", "", ""],
    ["", "", "", "", "", ""],
  ];
  // The page adds the headers of its language (its template's).
  const r = countImport(rows, lines, { pieces: "Hissələr" });
  assert.deepEqual(r.inputs.map((i) => [i.line.id, i.input]), [
    ["l1", { kind: "pieces", full_sheets: 2, cut_pieces: [2, 1.5] }],
    ["l2", { kind: "qty", actual_qty: 120 }],
    ["l3", { kind: "pieces", full_sheets: 1, cut_pieces: [1], cut_sides: [[2, 0.5]] }],
  ]);
  assert.deepEqual(r.unknown, ["XX-9"]);
  assert.deepEqual(r.bad, [{ row: 6, text: "abc" }]);
  // English and Russian headers too; no code column: nothing is done.
  assert.equal(countImport([["Code", "Quantity"], ["VT-8", "5"]], lines).inputs.length, 1);
  assert.equal(countImport([["Код", "Количество"], ["VT-8", "5"]], lines).inputs.length, 1);
  assert.equal(countImport([["Name", "Quantity"], ["Vint", "5"]], lines).noColumns, true);
  // Without its name the pieces column is not read.
  assert.equal(countImport(rows, lines).inputs.find((i) => i.line.id === "l1").input.cut_pieces.length, 0);
  // The template has a row per line with what is counted now.
  const template = countImportTemplate([line({ actual_full_sheets: 1, actual_cut_pieces: [2.5] })], { code: "Kod", barcode: "Barkod", name: "Məhsul", quantity: "Say", full: "Tam", pieces: "Hissələr" });
  assert.deepEqual(template[1], ["PW-1", "", "1414 MATT", "", "1", "2.5"]);
});

test("the SQL file saves and posts the sides, and is in the preflight", () => {
  const sql = readFileSync("supabase/migrations/20270107100000_pieces_count.sql", "utf8");
  assert.match(sql, /actual_cut_sides/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.save_count_progress/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.inventory_count_post/);
  assert.match(readFileSync("supabase/scripts/tenant1_preflight.sql", "utf8"), /20270107100000_pieces_count/);
});
