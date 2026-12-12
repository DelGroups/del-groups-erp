import test from "node:test";
import assert from "node:assert/strict";
import { summariesByProduct } from "../src/lib/polywood/pieceSummaries.ts";

test("stock column: pieces of one product in several warehouses are summed into one total", () => {
  const pieces = [
    { product_id: "p1", warehouse_id: "w-plywood", piece_type: "full", length_m: 3.66 },
    { product_id: "p1", warehouse_id: "w-shop", piece_type: "full", length_m: 3.66 },
    { product_id: "p1", warehouse_id: "w-shop", piece_type: "cut", length_m: 1.2 },
    { product_id: "p2", warehouse_id: "w-shop", piece_type: "cut", length_m: 0.5 },
  ];
  const map = summariesByProduct(pieces, "");
  assert.equal(map.size, 2);
  const p1 = map.get("p1");
  assert.equal(p1.total_length_m, 8.52);
  assert.equal(p1.full_sheet_count, 2);
  assert.deepEqual(p1.cut_pieces, [{ length_m: 1.2, count: 1 }]);
  assert.equal(p1.available_piece_count, 3);
  assert.equal(map.get("p2").total_length_m, 0.5);
});

test("stock column: an m² product's total is the sum of its pieces' areas", () => {
  const map = summariesByProduct(
    [
      { product_id: "g", piece_type: "full", length_m: 6 },
      { product_id: "g", piece_type: "cut", length_m: 1.25 },
    ],
    ""
  );
  assert.equal(map.get("g").total_length_m, 7.25);
});
