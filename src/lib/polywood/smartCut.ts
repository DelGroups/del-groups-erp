import { DEFAULT_FULL_SHEET_LENGTH_M, LENGTH_EPSILON } from "@/lib/polywood/constants";
import { planLinearMeterCut, sortPiecesForCutting } from "@/lib/polywood/cutting";
import type { PolywoodCutPieceSummary, PolywoodPiece } from "@/lib/polywood/types";

export type SmartCutEvaluation =
  | { kind: "exact" }
  | { kind: "cut"; sourceLengthM: number; requestedM: number; remainderM: number }
  | { kind: "insufficient"; error: string };

function roundLength(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function evaluateSmartCut(
  requestedM: number,
  pieces: PolywoodPiece[],
  fullSheetLengthM = DEFAULT_FULL_SHEET_LENGTH_M
): SmartCutEvaluation {
  if (requestedM <= LENGTH_EPSILON) {
    return { kind: "insufficient", error: "Requested length must be greater than zero" };
  }

  const sorted = sortPiecesForCutting(pieces);
  const exact = sorted.find((piece) => Math.abs(piece.length_m - requestedM) <= LENGTH_EPSILON);
  if (exact) {
    return { kind: "exact" };
  }

  try {
    const plan = planLinearMeterCut(requestedM, pieces, fullSheetLengthM);
    // A whole sheet that is cut (planLinearMeterCut calls it "partial" when one sheet covers the length).
    const pieceOf = (id: string) => pieces.find((piece) => piece.id === id);
    const splitStep = plan.steps.find(
      (step) => step.action === "split_full" || (step.action === "partial" && pieceOf(step.pieceId)?.piece_type === "full")
    );
    if (!splitStep) {
      return { kind: "exact" };
    }

    const sourceLengthM = Number(pieceOf(splitStep.pieceId)?.length_m) || fullSheetLengthM;
    const remainderM = roundLength(splitStep.scrapLength ?? splitStep.remainingOnPiece ?? sourceLengthM - requestedM);
    return {
      kind: "cut",
      sourceLengthM,
      requestedM: roundLength(requestedM),
      remainderM,
    };
  } catch (error) {
    return {
      kind: "insufficient",
      error: error instanceof Error ? error.message : "Insufficient Polywood stock",
    };
  }
}

export type CutSource =
  /** A piece of exactly this length is in the warehouse. */
  | { kind: "ready"; lengthM: number }
  /** It is cut from an off-cut, or from a whole sheet; the rest goes back as a piece. */
  | { kind: "offcut" | "sheet"; sourceM: number; lengthM: number; restM: number }
  /** Several whole sheets, nothing to cut. */
  | { kind: "sheets" }
  | { kind: "short" };

/** Where the metres of a sale line come from: what the invoice shows under the line. */
export function cutSource(requestedM: number, pieces: PolywoodPiece[], fullSheetLengthM = DEFAULT_FULL_SHEET_LENGTH_M): CutSource {
  try {
    const { steps } = planLinearMeterCut(requestedM, pieces, fullSheetLengthM);
    const last = steps[steps.length - 1];
    const piece = pieces.find((p) => p.id === last.pieceId);
    const restM = roundLength(last.scrapLength ?? last.remainingOnPiece ?? 0);
    if (restM > LENGTH_EPSILON) {
      return {
        kind: piece?.piece_type === "cut" ? "offcut" : "sheet",
        sourceM: Number(piece?.length_m) || fullSheetLengthM,
        lengthM: roundLength(last.usedLength),
        restM,
      };
    }
    return steps.length === 1 ? { kind: "ready", lengthM: roundLength(requestedM) } : { kind: "sheets" };
  } catch {
    return { kind: "short" };
  }
}

export function formatPieceBreakdown(
  fullSheets: number,
  fullSheetLengthM: number,
  cutPieces: PolywoodCutPieceSummary[]
): string {
  const parts: string[] = [];
  if (fullSheets > 0) {
    parts.push(`${fullSheets}× ${fullSheetLengthM}m`);
  }
  for (const piece of cutPieces) {
    parts.push(`${piece.count}× ${piece.length_m}m`);
  }
  return parts.length > 0 ? parts.join(", ") : "—";
}
