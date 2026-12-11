// The DEL ERP mark is drawn in three places (React, public/brand, app icons): one shape in all.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MARK_BARS } from "../src/components/brand/delErpMark.ts";
import { BARS, FAVICON_BARS } from "../scripts/generate-pwa-icons.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const flat = (bars) => bars.map((b) => [b.y, b.width, b.height, Boolean(b.accent)]);

test("the app icons use the mark's bars", () => {
  const icon = (bars) => bars.map(([y, w, h, accent]) => [y, w, h, Boolean(accent)]);
  assert.deepEqual(icon(BARS), flat(MARK_BARS));
  // The browser-tab icon keeps all five bars and the D outline, with bars on whole pixels.
  assert.deepEqual(FAVICON_BARS.map((b) => b[1]), MARK_BARS.map((b) => b.width));
});

test("the files in public/brand use the mark's bars", () => {
  for (const file of ["mark", "mark-light", "lockup", "lockup-light"]) {
    const svg = read(`public/brand/${file}.svg`);
    const bars = [...svg.matchAll(/<rect x="14" y="(\d+)" width="(\d+)" height="(\d+)" rx="5" fill="(#[0-9a-f]{6})"\/>/g)];
    const accent = file.endsWith("-light") ? "#2563eb" : "#3b82f6";
    assert.deepEqual(bars.map(([, y, w, h, fill]) => [+y, +w, +h, fill === accent]), flat(MARK_BARS), file);
  }
});
