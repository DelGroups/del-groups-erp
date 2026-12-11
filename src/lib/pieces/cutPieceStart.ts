/** DRAFT-CUTS: the cut window of a sales line that already has a cut (a reopened draft) opens with it. Pure. */

export type CutPieceTab = "stock" | "custom";
export type CutPieceMode = "linear" | "area";

const round3 = (value: number) => Math.round(value * 1000) / 1000;

export interface CutPieceInitial {
  /** One piece's length (m). */
  lengthM: number;
  widthM?: number | null;
  pieces?: number | null;
  /** The stock piece it was taken from. */
  pieceId?: string | null;
  /** Sold by m². */
  area?: boolean;
}

/** DRAFT-CUTS: the stock tab only when the line took that whole piece (same length); else its measures. Pure. */
export function cutPieceTabFor(start: { tab: CutPieceTab; pieceId: string | null; lengthM: string }, pieces: readonly { id: string; length_m: number }[]): CutPieceTab {
  if (start.tab !== "stock") return start.tab;
  const piece = pieces.find((p) => p.id === start.pieceId);
  return piece && Math.abs(Number(piece.length_m) - Number(start.lengthM)) < 0.0005 ? "stock" : "custom";
}

/** DRAFT-CUTS: where the window opens for a line that already has a cut. Pure. */
export function cutPieceStart(
  initial: CutPieceInitial | null | undefined,
  initialMode: CutPieceMode | undefined
): { tab: CutPieceTab; calcMode: CutPieceMode; pieceId: string | null; lengthM: string; widthM: string | null; pieceCount: string } | null {
  if (!initial || !(initial.lengthM > 0)) return null;
  const width = Number(initial.widthM) > 0 ? Number(initial.widthM) : null;
  const pieces = Math.max(1, Math.round(Number(initial.pieces) || 1));
  const calcMode: CutPieceMode = initialMode ?? (initial.area && width ? "area" : "linear");
  return {
    tab: initial.pieceId && !initialMode ? "stock" : "custom",
    calcMode,
    pieceId: initial.pieceId ?? null,
    lengthM: String(round3(initial.lengthM)),
    widthM: width ? String(width) : null,
    pieceCount: String(pieces),
  };
}

