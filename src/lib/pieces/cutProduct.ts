/**
 * PIECES-GENERAL: a product sold with cutting. "length": its pieces are counted in metres (cable, pipe, plywood);
 * "area": in m², each piece with its two sides (glass, sheet metal). A piece's length_m is its measure in that unit.
 */
export type CutMode = "length" | "area";

export interface CutProduct {
  unit?: string | null;
  inventory_mode?: string | null;
  is_dimensional?: boolean | null;
  base_length?: number | null;
  base_width?: number | null;
  full_sheet_length_m?: number | null;
  cut_mode?: string | null;
  cut_unit_name?: string | null;
  cut_min_remnant?: number | null;
  cut_step?: number | null;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

export function cutModeOf(product: CutProduct | null | undefined): CutMode | null {
  if (!product || (!product.is_dimensional && product.inventory_mode !== "polywood")) return null;
  return product.cut_mode === "area" ? "area" : "length";
}

/** The name of a whole one: Vərəq, Rulon, Boru… */
export function fullUnitName(product: CutProduct | null | undefined): string {
  return product?.cut_unit_name?.trim() || "Vərəq";
}

/** The unit its stock is counted in. */
export function measureUnit(product: CutProduct | null | undefined): "Metr" | "m²" {
  return cutModeOf(product) === "area" ? "m²" : "Metr";
}

/** A whole one, in that unit. */
export function fullMeasure(product: CutProduct | null | undefined): number {
  const full = Number(product?.full_sheet_length_m) || 0;
  if (cutModeOf(product) === "area") return full || round3((Number(product?.base_length) || 0) * (Number(product?.base_width) || 0));
  return Number(product?.base_length) || full || 4;
}

export interface PieceSize {
  length_m: number;
  side_l?: number;
  side_w?: number;
}

const number = (text: string) => {
  const value = Number(text.trim().replace(",", "."));
  return Number.isFinite(value) && value > 0 ? round3(value) : 0;
};

/**
 * The pieces typed in a list. Length: "4, 4, 2.5" (also "3x100": three of 100). Area: "2.44x1.22, 2x1";
 * "5*2.44x1.22" is five of them. What cannot be read is returned in `bad`.
 */
export function parsePieces(text: string, mode: CutMode): { pieces: PieceSize[]; bad: string[] } {
  const pieces: PieceSize[] = [];
  const bad: string[] = [];
  for (const raw of text.split(/[,;\n]+/)) {
    const part = raw.trim();
    if (!part) continue;
    const star = part.split("*");
    const sides = star[star.length - 1].split(/[x×х]/i);
    let count = star.length === 2 ? number(star[0]) : 1;
    let piece: PieceSize | null = null;
    if (mode === "area") {
      const [l, w] = sides.map(number);
      if (sides.length === 2 && l > 0 && w > 0) piece = { length_m: round3(l * w), side_l: l, side_w: w };
    } else if (sides.length <= 2) {
      const values = sides.map(number);
      if (values.length === 2) count = star.length === 1 ? values[0] : 0;
      const length = values[values.length - 1];
      if (length > 0) piece = { length_m: length };
    }
    if (!piece || star.length > 2 || !Number.isInteger(count) || count < 1 || count > 1000) {
      bad.push(part);
      continue;
    }
    for (let i = 0; i < count; i += 1) pieces.push({ ...piece });
  }
  return { pieces, bad };
}

/** The list as it is stored with a document line. */
export function formatPieces(pieces: readonly PieceSize[]): string {
  return pieces.map((p) => (p.side_l && p.side_w ? `${p.side_l}x${p.side_w}` : String(p.length_m))).join(", ");
}

export const totalMeasure = (pieces: readonly { length_m: number }[]): number => round3(pieces.reduce((sum, p) => sum + Number(p.length_m), 0));

/** One piece, for people: "2.5 m", "2.44 × 1.22 m". */
export function pieceLabel(piece: { length_m: number | string; side_l?: number | string | null; side_w?: number | string | null }, mode: CutMode, format: (value: number) => string): string {
  if (mode === "area" && Number(piece.side_l) > 0 && Number(piece.side_w) > 0) return `${format(Number(piece.side_l))} × ${format(Number(piece.side_w))} m`;
  return `${format(Number(piece.length_m))} ${mode === "area" ? "m²" : "m"}`;
}
