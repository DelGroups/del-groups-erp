import { DEFAULT_FULL_SHEET_LENGTH_M, isFullSheetLength } from "@/lib/polywood/constants";
import type { PolywoodCutPieceSummary, PolywoodInventorySummary, PolywoodPiece } from "@/lib/polywood/types";

function summarizeCutPieces(pieces: PolywoodPiece[]): PolywoodCutPieceSummary[] {
  const map = new Map<number, number>();
  for (const piece of pieces) {
    if (piece.piece_type !== "cut") continue;
    const key = Math.round(piece.length_m * 1000) / 1000;
    map.set(key, (map.get(key) || 0) + 1);
  }
  return [...map.entries()]
    .map(([length_m, count]) => ({ length_m, count }))
    .sort((a, b) => a.length_m - b.length_m);
}

export function buildInventorySummary(
  productId: string,
  warehouseId: string,
  pieces: PolywoodPiece[],
  fullSheetLengthM: number
): PolywoodInventorySummary {
  const fullSheets = pieces.filter(
    (piece) => piece.piece_type === "full" && isFullSheetLength(piece.length_m, fullSheetLengthM)
  );
  const cutPieces = pieces.filter((piece) => piece.piece_type === "cut");
  const totalLength = pieces.reduce((sum, piece) => sum + piece.length_m, 0);

  return {
    product_id: productId,
    warehouse_id: warehouseId,
    total_length_m: Math.round(totalLength * 1000) / 1000,
    full_sheet_count: fullSheets.length,
    full_sheet_length_m: fullSheetLengthM,
    cut_pieces: summarizeCutPieces(cutPieces),
    available_piece_count: pieces.length,
  };
}

/** Pieces grouped into one summary per product (over every warehouse in the list; warehouseId is only a label). */
export function summariesByProduct(
  pieces: Pick<PolywoodPiece, "product_id" | "piece_type" | "length_m">[],
  warehouseId: string
): Map<string, PolywoodInventorySummary> {
  const byProduct = new Map<string, PolywoodPiece[]>();
  for (const piece of pieces as PolywoodPiece[]) {
    const list = byProduct.get(piece.product_id) || [];
    list.push(piece);
    byProduct.set(piece.product_id, list);
  }
  const summaries = new Map<string, PolywoodInventorySummary>();
  for (const [productId, productPieces] of byProduct) {
    const fullSheetLengthM =
      Number(productPieces.find((p) => p.piece_type === "full")?.length_m) || DEFAULT_FULL_SHEET_LENGTH_M;
    summaries.set(productId, buildInventorySummary(productId, warehouseId, productPieces, fullSheetLengthM));
  }
  return summaries;
}
