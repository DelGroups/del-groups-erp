/**
 * PIECES-GENERAL: which pieces the lines of one product are cut from, before the invoice is posted. The same order
 * as public.process_mixed_dimensional_sale: the piece picked on the line, else the one that leaves least (the exact
 * length, then off-cuts, then whole ones; the shortest, the oldest of equals). Lines are planned one after another,
 * so two lines never count on the same piece. Pure.
 */
import type { CutMode } from "./cutProduct";

export interface StockPiece {
  id: string;
  length_m: number;
  side_l?: number | null;
  side_w?: number | null;
  piece_type: string;
  created_at?: string | null;
}

export interface CutLine {
  id: string;
  kind: "full" | "cut";
  /** Whole ones, or equal cut pieces. */
  count: number;
  /** A cut piece's length (metres). */
  length?: number;
  /** A cut piece's width: area products. */
  width?: number | null;
  /** The piece picked on the line. */
  pieceId?: string | null;
}

export interface CutStep {
  piece: StockPiece;
  /** What goes back to stock: a length, or rectangles. */
  rests: { length_m: number; side_l?: number; side_w?: number }[];
  /** What is too small to keep (metres or m²). */
  scrap: number;
  whole: boolean;
}

export interface LinePlan {
  steps: CutStep[];
  /** There is not enough. */
  short: boolean;
}

export interface CutRules {
  mode: CutMode;
  fullMeasure: number;
  fullWidth?: number | null;
  minRemnant?: number | null;
}

const EPS = 0.001;
const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** The straight-cut rectangles left of a piece; null when the cut does not fit. As public._cut_rectangles. */
export function cutRectangles(sideL: number, sideW: number, l: number, w: number): [number, number][] | null {
  let best: [number, number][] | null = null;
  let big = -1;
  for (const [a, b] of [[l, w], [w, l]]) {
    if (a > sideL + EPS / 2 || b > sideW + EPS / 2) continue;
    const layouts: [number, number][][] = [
      [[sideL - a, sideW], [a, sideW - b]],
      [[sideL, sideW - b], [sideL - a, b]],
    ];
    for (const layout of layouts) {
      const max = Math.max(...layout.map(([x, y]) => x * y));
      if (max > big + 1e-7) {
        big = max;
        best = layout;
      }
    }
  }
  return best && best.filter(([x, y]) => x > EPS / 2 && y > EPS / 2);
}

const age = (piece: StockPiece) => piece.created_at ?? "";

export function planCuts(lines: readonly CutLine[], stock: readonly StockPiece[], rules: CutRules): Map<string, LinePlan> {
  let pieces = stock.map((p) => ({ ...p, length_m: Number(p.length_m) }));
  const min = Number(rules.minRemnant) || 0;
  let seq = 0;
  const take = (piece: StockPiece, back: StockPiece[] = []) => {
    pieces = [...pieces.filter((p) => p.id !== piece.id), ...back];
  };
  const offcut = (from: StockPiece, size: { length_m: number; side_l?: number; side_w?: number }, id?: string): StockPiece => {
    seq += 1;
    return { ...from, ...size, id: id ?? `cut-${seq}`, piece_type: "cut" };
  };
  const first = (fit: StockPiece[], line: CutLine, order: (a: StockPiece, b: StockPiece) => number) =>
    [...fit].sort((a, b) => Number(b.id === line.pieceId) - Number(a.id === line.pieceId) || order(a, b))[0];
  const isFull = (p: StockPiece) => p.piece_type === "full" && Math.abs(p.length_m - rules.fullMeasure) < EPS;

  const planOne = (line: CutLine, steps: CutStep[]): boolean => {
    if (line.kind === "full") {
      const piece = first(pieces.filter(isFull), line, (a, b) => age(a).localeCompare(age(b)));
      if (!piece) return false;
      take(piece);
      steps.push({ piece, rests: [], scrap: 0, whole: true });
      return true;
    }
    if (rules.mode === "area") {
      const l = Number(line.length) || 0;
      const w = Number(line.width) || Number(rules.fullWidth) || 0;
      if (!(l > 0 && w > 0)) return false;
      const fits = pieces.filter((p) => {
        const [sl, sw] = [Number(p.side_l) || 0, Number(p.side_w) || 0];
        return (sl >= l - EPS / 2 && sw >= w - EPS / 2) || (sl >= w - EPS / 2 && sw >= l - EPS / 2);
      });
      const piece = first(fits, line, (a, b) => a.length_m - b.length_m || age(a).localeCompare(age(b)) || Number(b.piece_type === "cut") - Number(a.piece_type === "cut"));
      if (!piece) return false;
      const rests: CutStep["rests"] = [];
      let left = round3(piece.length_m - round3(l * w));
      let lost = false;
      for (const [x, y] of (cutRectangles(Number(piece.side_l), Number(piece.side_w), l, w) ?? []).map((sides) => sides.map(round3))) {
        const measure = Math.min(round3(x * y), left);
        if (Math.min(x, y) < min || measure <= 0) {
          lost = true;
          continue;
        }
        left = round3(left - measure);
        rests.push({ length_m: measure, side_l: round3(Math.max(x, y)), side_w: round3(Math.min(x, y)) });
      }
      take(piece, rests.map((r) => offcut(piece, r)));
      steps.push({ piece, rests, scrap: lost ? Math.max(left, 0) : 0, whole: rests.length === 0 && !lost });
      return true;
    }
    let need = round3(Number(line.length) || 0);
    if (need <= 0) return false;
    // Longer than every piece there is: whole ones first, the rest is cut.
    while (need > EPS && !pieces.some((p) => p.length_m > need - EPS)) {
      const whole = pieces
        .filter((p) => p.piece_type === "full" && p.length_m > rules.fullMeasure - EPS)
        .sort((a, b) => b.length_m - a.length_m || age(a).localeCompare(age(b)))[0];
      if (!whole) return false;
      take(whole);
      steps.push({ piece: whole, rests: [], scrap: 0, whole: true });
      need = round3(need - whole.length_m);
    }
    if (need <= EPS) return true;
    const exact = (p: StockPiece) => Math.abs(p.length_m - need) < EPS;
    const piece = first(pieces.filter((p) => p.length_m > need - EPS), line, (a, b) =>
      Number(exact(b)) - Number(exact(a)) || Number(b.piece_type === "cut") - Number(a.piece_type === "cut") || a.length_m - b.length_m || age(a).localeCompare(age(b)));
    const left = round3(piece.length_m - need);
    if (left <= EPS) {
      take(piece);
      steps.push({ piece, rests: [], scrap: 0, whole: true });
    } else if (left < min - EPS / 2) {
      take(piece);
      steps.push({ piece, rests: [], scrap: left, whole: false });
    } else {
      // An off-cut is shortened in place, a whole one leaves a new off-cut.
      take(piece, [offcut(piece, { length_m: left }, piece.piece_type === "cut" ? piece.id : undefined)]);
      steps.push({ piece, rests: [{ length_m: left }], scrap: 0, whole: false });
    }
    return true;
  };

  const out = new Map<string, LinePlan>();
  for (const line of lines) {
    const steps: CutStep[] = [];
    let short = false;
    for (let i = 0; i < Math.max(1, Math.round(line.count) || 1) && !short; i += 1) short = !planOne(line, steps);
    out.set(line.id, { steps, short });
  }
  return out;
}

/** The pieces a line may be cut from, the suggested one first: the choice of the line. */
export function fittingPieces(line: CutLine, stock: readonly StockPiece[], rules: CutRules): StockPiece[] {
  if (line.kind === "full") return [];
  const seen: StockPiece[] = [];
  let rest = [...stock];
  for (;;) {
    const step = planCuts([{ ...line, count: 1, pieceId: null }], rest, rules).get(line.id);
    const piece = step && !step.short ? step.steps[0]?.piece : undefined;
    if (!piece || step!.steps.length > 1) return seen;
    seen.push(piece);
    // Equal pieces are one choice: the oldest.
    const same = (p: StockPiece) => p.id === piece.id || Number(p.length_m) === Number(piece.length_m) && Number(p.side_l ?? 0) === Number(piece.side_l ?? 0) && Number(p.side_w ?? 0) === Number(piece.side_w ?? 0) && p.piece_type === piece.piece_type;
    rest = rest.filter((p) => !same(p));
  }
}
