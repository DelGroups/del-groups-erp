/** PIECES-GENERAL: the cuts of a sales invoice, planned over all its lines before it is posted. Pure. */
import { cutModeOf, fullMeasure, pieceLabel, type CutProduct } from "@/lib/pieces/cutProduct";
import { fittingPieces, planCuts, type CutLine, type CutRules, type LinePlan, type StockPiece } from "@/lib/pieces/planCuts";
import type { SaleItem } from "@/types/database.types";
import { saleLineMetres, saleLineWidthM } from "./saleLineEdits";

const round3 = (value: number) => Math.round(value * 1000) / 1000;

export function cutRules(product: CutProduct): CutRules {
  return { mode: cutModeOf(product) ?? "length", fullMeasure: fullMeasure(product), fullWidth: Number(product.base_width) || null, minRemnant: Number(product.cut_min_remnant) || 0 };
}

export function saleCutLine(row: SaleItem, product: CutProduct): CutLine {
  if (row.polywood_sale_mode === "full_sheet") return { id: row.id, kind: "full", count: Number(row.quantity) || 0 };
  const count = Math.max(1, Math.round(Number(row.polywood_pieces) || 1));
  return {
    id: row.id,
    kind: "cut",
    count,
    length: round3(saleLineMetres(row) / count),
    width: cutModeOf(product) === "area" ? saleLineWidthM(row, product) : null,
    pieceId: row.cut_piece_id,
  };
}

export type ProductOf = (row: SaleItem) => CutProduct | undefined;
export type PiecesOf = (row: SaleItem) => readonly StockPiece[] | undefined;

/** The plan of every line whose pieces are known; lines of one product in one warehouse share its pieces. */
export function planSaleCuts(rows: readonly SaleItem[], productOf: ProductOf, piecesOf: PiecesOf): Map<string, LinePlan> {
  const groups = new Map<string, SaleItem[]>();
  for (const row of rows) {
    const product = productOf(row);
    if (!product || !cutModeOf(product) || !row.polywood_sale_mode || !piecesOf(row) || !(Number(row.quantity) > 0)) continue;
    const key = `${row.product_id}:${row.warehouse_id}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const plans = new Map<string, LinePlan>();
  for (const group of groups.values()) {
    const product = productOf(group[0])!;
    for (const [id, plan] of planCuts(group.map((row) => saleCutLine(row, product)), piecesOf(group[0])!, cutRules(product))) plans.set(id, plan);
  }
  return plans;
}

/** What the plan of a line does, in words: where it is cut from, what goes back to stock, what is lost. */
export function cutPlanText(plan: LinePlan, product: CutProduct, t: (key: string, params?: Record<string, string | number>) => string, format: (value: number) => string): string {
  if (plan.short) return t("invoice.pieces.short");
  const mode = cutModeOf(product) ?? "length";
  const parts = new Map<string, number>();
  for (const step of plan.steps) {
    const piece = pieceLabel(step.piece, mode, format);
    const text = step.whole
      ? t("invoice.pieces.taken", { piece })
      : [
          t("invoice.pieces.cutFrom", { piece }),
          step.rests.length ? t("invoice.pieces.back", { pieces: step.rests.map((rest) => pieceLabel(rest, mode, format)).join(", ") }) : "",
          step.scrap > 0 ? t("invoice.pieces.scrap", { amount: `${format(step.scrap)} ${mode === "area" ? "m²" : "m"}` }) : "",
        ].filter(Boolean).join(", ");
    parts.set(text, (parts.get(text) ?? 0) + 1);
  }
  return [...parts].map(([text, count]) => (count > 1 ? `${count} × ${text}` : text)).join("; ");
}

/** The sizes in stock: "3 × 4 m, 1 × 2.5 m". */
export function pieceSizes(pieces: readonly StockPiece[], product: CutProduct, format: (value: number) => string): string {
  const mode = cutModeOf(product) ?? "length";
  const sizes = new Map<string, number>();
  for (const piece of [...pieces].sort((a, b) => Number(b.length_m) - Number(a.length_m))) {
    const label = pieceLabel(piece, mode, format);
    sizes.set(label, (sizes.get(label) ?? 0) + 1);
  }
  return [...sizes].map(([label, count]) => `${count} × ${label}`).join(", ") || "—";
}

/** The pieces the line may be cut from (one of each size), for the line's choice. Needs a single cut. */
export function cutChoices(row: SaleItem, product: CutProduct, pieces: readonly StockPiece[], format: (value: number) => string): { id: string; label: string }[] {
  const line = saleCutLine(row, product);
  if (line.kind === "full") return [];
  const mode = cutModeOf(product) ?? "length";
  return fittingPieces(line, pieces, cutRules(product)).map((piece) => ({ id: piece.id, label: pieceLabel(piece, mode, format) }));
}

/** A length that is not a whole number of cut steps. */
export function offStep(row: SaleItem, product: CutProduct): boolean {
  const step = Number(product.cut_step) || 0;
  if (step <= 0 || row.polywood_sale_mode !== "linear_m") return false;
  const length = saleCutLine(row, product).length ?? 0;
  return Math.abs(length / step - Math.round(length / step)) > 1e-6;
}
