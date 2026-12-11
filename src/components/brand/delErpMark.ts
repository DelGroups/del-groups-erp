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

export const MARK_BARS: readonly MarkBar[] = [
  { y: 14, width: 54, height: 10 },
  { y: 30, width: 69, height: 10 },
  { y: 46, width: 72, height: 10, accent: true },
  { y: 62, width: 68, height: 10 },
  { y: 78, width: 50, height: 10 },
];
