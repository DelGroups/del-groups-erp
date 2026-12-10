import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { companyDateTime, companyDateTimeToIso, companyMonth, companyToday } from "../src/lib/dates/today.ts";

test("between 00:00 and 04:00 in Baku the day is today, not the UTC day", () => {
  assert.equal(companyToday(new Date("2026-12-31T19:59:59Z")), "2026-12-31");
  for (const utc of ["2026-12-31T20:00:00Z", "2026-12-31T23:59:59Z", "2027-01-01T00:00:00Z"]) {
    assert.equal(companyToday(new Date(utc)), "2027-01-01");
    assert.equal(companyMonth(new Date(utc)), "2027-01");
  }
  assert.equal(companyToday(new Date("2028-02-28T21:00:00Z"), 1), "2028-03-01");
});

test("a date-and-time field shows Baku time and is saved as the same moment", () => {
  const now = new Date("2026-12-10T20:05:00Z");
  assert.equal(companyDateTime(now), "2026-12-11T00:05");
  assert.equal(new Date(companyDateTimeToIso(companyDateTime(now))).getTime(), now.getTime());
  assert.equal(companyDateTimeToIso("2026-12-11"), "2026-12-11");
});

test("no code takes today from UTC", () => {
  const bad = readdirSync("src", { recursive: true })
    .map((f) => `src/${String(f).replaceAll("\\", "/")}`)
    .filter((f) => /\.tsx?$/.test(f) && /new Date\(\)\s*\.toISOString\(\)\s*\.(slice|split|substring)/.test(readFileSync(f, "utf8").replace(/^\s*\*.*$/gm, "")));
  assert.deepEqual(bad, []);
});

test("the windows of a transaction row leave the list cell (they were under the sticky header)", () => {
  const src = readFileSync("src/modules/accounting/components/UnifiedLedgerRowActions.tsx", "utf8");
  const [open, close] = [src.indexOf("<OverlayPortal>"), src.indexOf("</OverlayPortal>")];
  for (const part of ["{viewOpen ?", "{editOpen ?", "{dateChange.dialog}", "<ConfirmDeleteModal"]) {
    const at = src.indexOf(part);
    assert.ok(at > open && at < close, part);
  }
});
