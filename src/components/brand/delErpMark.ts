/**
 * Shape of the DEL ERP mark in a 100 × 100 box; every bar starts at x = 14. The files in public/brand
 * and scripts/generate-pwa-icons.mjs draw the same bars (tests/brandLogo.test.mjs compares them).
 */
export interface MarkBar {
  y: number;
  width: number;
  height: number;
  accent?: boolean;
}

export const LARGE_BARS: readonly MarkBar[] = [
  { y: 14, width: 54, height: 10 },
  { y: 30, width: 69, height: 10 },
  { y: 46, width: 72, height: 10, accent: true },
  { y: 62, width: 68, height: 10 },
  { y: 78, width: 50, height: 10 },
];

/** Five bars blur together at small sizes. */
export const SMALL_BARS: readonly MarkBar[] = [
  { y: 14, width: 54, height: 13 },
  { y: 44, width: 72, height: 13, accent: true },
  { y: 74, width: 54, height: 13 },
];

/** Up to this many px the mark uses SMALL_BARS. */
export const SMALL_MARK_MAX = 40;
