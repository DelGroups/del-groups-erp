// DRAFT-CUTS (Q5): a reopened sales draft keeps its cuts: the cut window of a line opens with its lengths, how
// many equal pieces and the piece picked, instead of empty; the same cut applied again keeps the picked piece.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cutPieceStart, cutPieceTabFor } from "../src/lib/pieces/cutPieceStart.ts";

test("three equal pieces of 2.5 m open as 3 × 2.5 m", () => {
  assert.deepEqual(cutPieceStart({ lengthM: 2.5, pieces: 3 }, undefined), { tab: "custom", calcMode: "linear", pieceId: null, lengthM: "2.5", widthM: null, pieceCount: "3" });
  assert.equal(cutPieceStart(null, undefined), null);
  assert.equal(cutPieceStart({ lengthM: 0 }, undefined), null);
});

test("a line sold by m² opens on its measures", () => {
  assert.deepEqual(cutPieceStart({ lengthM: 2, widthM: 1.22, pieces: 2, area: true }, undefined), { tab: "custom", calcMode: "area", pieceId: null, lengthM: "2", widthM: "1.22", pieceCount: "2" });
  // An area-only product always opens on length × width.
  assert.equal(cutPieceStart({ lengthM: 2, widthM: 1, pieceId: "x" }, "area").tab, "custom");
});

test("the picked piece: the stock tab when the line took that whole piece, else its measures", () => {
  const start = cutPieceStart({ lengthM: 1.75, pieces: 1, pieceId: "p1" }, undefined);
  assert.equal(start.tab, "stock");
  assert.equal(start.pieceId, "p1");
  assert.equal(cutPieceTabFor(start, [{ id: "p1", length_m: 1.75 }]), "stock");
  // Cut from a longer piece, or the piece is gone: the measures.
  assert.equal(cutPieceTabFor(start, [{ id: "p1", length_m: 3 }]), "custom");
  assert.equal(cutPieceTabFor(start, []), "custom");
});

test("the form passes the line's cut and the draft reads it back", () => {
  const form = readFileSync("src/modules/sales/components/InvoiceForm.tsx", "utf8");
  assert.match(form, /initial=\{cutPieceInitial\(/);
  assert.match(form, /result\.pieceId \?\? \(sameCut\(row, result\)/);
  const fetch = readFileSync("src/modules/sales/lib/fetchSales.ts", "utf8");
  assert.match(fetch, /polywood_pieces: Number\(row\.polywood_pieces\)/);
  assert.match(fetch, /cut_piece_id: row\.cut_piece_id/);
});
