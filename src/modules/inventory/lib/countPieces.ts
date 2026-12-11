/**
 * PIECES-COUNT (Q2): a stock count of a product sold with cutting is a list of pieces. Length products: "4, 4, 2.5"
 * or "3x100" (three of 100 m); area products (counted in m²): "2.44x1.22, 5*2x1" — a piece with its sides. The count
 * is compared with the book per size, and a file (Excel / CSV) can fill a count: code or barcode, quantity, whole
 * ones, pieces.
 */
import { parsePieces, type CutMode, type PieceSize } from "@/lib/pieces/cutProduct";
import type { InventoryCountLine } from "./inventoryCountTypes";

export type PieceSides = readonly [number, number] | null;

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** How the line's pieces are measured: an area product's count is in m². */
export function countPieceMode(line: Pick<InventoryCountLine, "unit">): CutMode {
  return line.unit === "m²" ? "area" : "length";
}

/** The pieces of a count line, with their sides where known. */
export function countPieces(cuts: readonly number[] | null | undefined, sides: readonly PieceSides[] | null | undefined): PieceSize[] {
  return (cuts ?? []).map((length, i) => {
    const s = sides?.[i];
    return s && s[0] > 0 && s[1] > 0 ? { length_m: length, side_l: s[0], side_w: s[1] } : { length_m: length };
  });
}

/** The list as it is typed: "4, 2.5" or "2x0.5, 1.2x0.5" (an area piece of unknown sides: its m²). */
export function countPiecesText(pieces: readonly PieceSize[]): string {
  return pieces.map((p) => (p.side_l && p.side_w ? `${p.side_l}x${p.side_w}` : String(p.length_m))).join(", ");
}

/**
 * The pieces typed. Commas, semicolons or spaces between them ("4 4 2.5" is still three). An area piece is "LxW"
 * ("5*LxW": five); a bare number there is that many m² of sides not known.
 */
export function parseCountPieces(text: string, mode: CutMode): { pieces: PieceSize[]; bad: string[] } {
  const pieces: PieceSize[] = [];
  const bad: string[] = [];
  const tokens = text.replace(/\s*([x×х*])\s*/gi, "$1").split(/[,;\s]+/).filter(Boolean);
  for (const token of tokens) {
    // An area piece needs its sides; a bare number there is read as a measure (m²).
    const read = parsePieces(token, mode === "area" && /[x×х]/i.test(token) ? "area" : "length");
    if (read.bad.length || !read.pieces.length) bad.push(token);
    else pieces.push(...read.pieces);
  }
  return { pieces, bad };
}

/** What the save sends: the measures, and for an area line the sides in the same order. */
export function countPiecesInput(full: number | null, pieces: readonly PieceSize[], mode: CutMode) {
  return {
    kind: "pieces" as const,
    full_sheets: full,
    cut_pieces: pieces.map((p) => round3(p.length_m)),
    ...(mode === "area" ? { cut_sides: pieces.map((p): PieceSides => (p.side_l && p.side_w ? [p.side_l, p.side_w] : null)) } : {}),
  };
}

/** The label of a size: "2.5 m", "2×0.5" (the longer side first, so 0.5×2 is the same size). */
export function pieceSizeKey(piece: PieceSize, mode: CutMode): string {
  if (mode === "area" && piece.side_l && piece.side_w) {
    const [a, b] = piece.side_l >= piece.side_w ? [piece.side_l, piece.side_w] : [piece.side_w, piece.side_l];
    return `${round3(a)}×${round3(b)}`;
  }
  return `${round3(piece.length_m)} ${mode === "area" ? "m²" : "m"}`;
}

export interface SizeDifference {
  size: string;
  expected: number;
  counted: number;
}

/** Per size, how many pieces the book has and how many were counted: only the sizes that differ, largest first. */
export function pieceSizeDifferences(line: InventoryCountLine, mode = countPieceMode(line)): SizeDifference[] {
  if (!line.is_metric || line.actual_full_sheets === null) return [];
  const sizes = new Map<string, { measure: number; expected: number; counted: number }>();
  const add = (piece: PieceSize, field: "expected" | "counted", n = 1) => {
    if (n <= 0) return;
    const key = pieceSizeKey(piece, mode);
    const row = sizes.get(key) ?? { measure: piece.length_m, expected: 0, counted: 0 };
    row[field] += n;
    sizes.set(key, row);
  };
  const full = { length_m: Number(line.full_sheet_length_m) || 0 };
  add(full, "expected", line.expected_full_sheets ?? 0);
  add(full, "counted", line.actual_full_sheets ?? 0);
  for (const p of countPieces(line.expected_cut_pieces, line.expected_cut_sides)) add(p, "expected");
  for (const p of countPieces(line.actual_cut_pieces, line.actual_cut_sides)) add(p, "counted");
  return [...sizes]
    .filter(([, row]) => row.expected !== row.counted)
    .sort((a, b) => b[1].measure - a[1].measure)
    .map(([size, row]) => ({ size, expected: row.expected, counted: row.counted }));
}

// ── Filling a count from a file ──────────────────────────────────────────────

export type CountImportColumn = "code" | "barcode" | "quantity" | "full" | "pieces";

/**
 * Header names a column is known by (any case). The page adds the names of its own language (the template's), so a
 * file made from the template is always read; these cover the usual others.
 */
export const COUNT_IMPORT_HEADERS: Record<CountImportColumn, readonly string[]> = {
  code: ["kod", "code", "код", "artikul", "артикул"],
  barcode: ["barkod", "barcode", "штрихкод", "штрих-код"],
  quantity: ["say", "miqdar", "quantity", "qty", "количество", "кол-во"],
  full: ["tam", "full", "whole", "целые", "целых"],
  pieces: ["pieces", "куски", "отрезки"],
};

export interface CountImportResult {
  inputs: { line: InventoryCountLine; input: ReturnType<typeof countPiecesInput> | { kind: "qty"; actual_qty: number } }[];
  /** Rows whose code / barcode is not in the count. */
  unknown: string[];
  /** Rows that could not be read ("row 4: 2,x"). */
  bad: { row: number; text: string }[];
  /** No code / barcode column or nothing to count. */
  noColumns: boolean;
}

const clean = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

function numberCell(text: string): number | null | undefined {
  const t = text.trim().replace(",", ".");
  if (!t) return null;
  const value = Number(t);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** The lines a file fills. The first row is the header; a row is matched by code, else by barcode. */
export function countImport(
  rows: readonly (readonly string[])[],
  lines: readonly InventoryCountLine[],
  /** More names per column: the page's own (its template's headers). */
  names: Partial<Record<CountImportColumn, string>> = {}
): CountImportResult {
  const result: CountImportResult = { inputs: [], unknown: [], bad: [], noColumns: false };
  const header = (rows[0] ?? []).map(clean);
  const col = (name: CountImportColumn) => header.findIndex((h) => COUNT_IMPORT_HEADERS[name].includes(h) || (names[name] !== undefined && clean(names[name] as string) === h));
  const at = { code: col("code"), barcode: col("barcode"), quantity: col("quantity"), full: col("full"), pieces: col("pieces") };
  if ((at.code < 0 && at.barcode < 0) || (at.quantity < 0 && at.full < 0 && at.pieces < 0)) {
    result.noColumns = true;
    return result;
  }
  const byCode = new Map(lines.filter((l) => l.product_code).map((l) => [clean(l.product_code as string), l]));
  const byBarcode = new Map(lines.filter((l) => l.barcode).map((l) => [clean(l.barcode as string), l]));
  const cell = (row: readonly string[], i: number) => (i >= 0 ? String(row[i] ?? "") : "");
  rows.slice(1).forEach((row, index) => {
    const rowNo = index + 2;
    const code = clean(cell(row, at.code));
    const barcode = clean(cell(row, at.barcode));
    if (!code && !barcode) return;
    const line = (code && byCode.get(code)) || (barcode && byBarcode.get(barcode)) || null;
    if (!line) {
      result.unknown.push(cell(row, at.code).trim() || cell(row, at.barcode).trim());
      return;
    }
    if (line.is_metric) {
      const mode = countPieceMode(line);
      const full = numberCell(cell(row, at.full));
      const read = parseCountPieces(cell(row, at.pieces), mode);
      if (full === undefined || (full !== null && !Number.isInteger(full)) || read.bad.length) {
        result.bad.push({ row: rowNo, text: [cell(row, at.full), cell(row, at.pieces)].filter((t) => t.trim()).join(" / ") });
        return;
      }
      if (full === null && !read.pieces.length) return;
      result.inputs.push({ line, input: countPiecesInput(full ?? 0, read.pieces, mode) });
      return;
    }
    const qty = numberCell(cell(row, at.quantity));
    if (qty === undefined) {
      result.bad.push({ row: rowNo, text: cell(row, at.quantity) });
      return;
    }
    if (qty !== null) result.inputs.push({ line, input: { kind: "qty", actual_qty: qty } });
  });
  return result;
}

/** A file to fill in: the header and one row per line of the count, as it is now. */
export function countImportTemplate(lines: readonly InventoryCountLine[], headers: Record<CountImportColumn | "name", string>): string[][] {
  return [
    [headers.code, headers.barcode, headers.name, headers.quantity, headers.full, headers.pieces],
    ...lines.map((l) => [
      l.product_code ?? "",
      l.barcode ?? "",
      l.product_name,
      !l.is_metric && l.actual_qty !== null ? String(l.actual_qty) : "",
      l.is_metric && l.actual_full_sheets !== null ? String(l.actual_full_sheets) : "",
      l.is_metric ? countPiecesText(countPieces(l.actual_cut_pieces, l.actual_cut_sides)) : "",
    ]),
  ];
}
