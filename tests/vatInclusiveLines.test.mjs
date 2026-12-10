// VAT-INCL-1: "prices include VAT" turns the line prices into net prices; the total stays what the entered
// prices come to, and VAT is the rest. The database side is checked by supabase/tests/vat_inclusive_lines.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  calcVatInclusiveTotals,
  calcVatUnifiedTotals,
  linesForVatSwitch,
  linesFromSavedVatInclusive,
  netPriceOfVat,
  roundLineTotal,
  typedNetPricePatch,
  vatInclusiveForSave,
} from "../src/lib/finance/vatUnified.ts";
import { unitPriceText } from "../src/lib/finance/unitPrice.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const withTotal = (l) => ({ ...l, total: l.vat_in ? roundLineTotal(l.quantity * l.unit_price) : l.quantity * l.unit_price });
const line = (quantity, unit_price, extra = {}) =>
  withTotal({ product_id: `p${unit_price}`, quantity, unit_price, vat_rate: 18, discount_percent: 0, ...extra });
const on = (lines, rate = 18) => linesForVatSwitch(lines, true, rate, withTotal).map((l) => ({ ...l, vat_rate: rate }));
const off = (lines) => linesForVatSwitch(lines, false, 18, withTotal);
const cents = (n) => Math.round(n * 100);
const before = (lines, options = {}) => calcVatUnifiedTotals(lines, { ...options, inclusive: true });

test("Del's example: 2×59, 1×236, 3×10 at 18 % → 50, 200, 8.4746; lines 325.42 + VAT 58.58 = 384", () => {
  const entered = [line(2, 59), line(1, 236), line(3, 10)];
  const net = on(entered);
  assert.deepEqual(net.map((l) => l.unit_price), [50, 200, 8.4746]);
  assert.equal(cents(net.reduce((s, l) => s + l.total, 0)), 32542);
  const t = calcVatInclusiveTotals(net);
  assert.deepEqual([t.subtotal, t.net_total, t.vat_total, t.total], [325.42, 325.42, 58.58, 384]);
  // Off again: the entered prices, VAT on top.
  const back = off(net);
  assert.deepEqual(back.map((l) => [l.unit_price, l.total]), [[59, 118], [236, 236], [10, 30]]);
  assert.equal(calcVatUnifiedTotals(back, { inclusive: false }).total, 453.12);
});

test("ten lines of random prices: the total never moves by a cent, the lines plus VAT make the total", () => {
  let seed = 20261210;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let round = 0; round < 200; round += 1) {
    const rate = [18, 8, 8.5, 20, 2][round % 5];
    const entered = Array.from({ length: 10 }, () =>
      line(1 + Math.floor(rnd() * 40), Math.round(rnd() * 100000 + 1) / 100, { vat_rate: rate })
    );
    const t = calcVatInclusiveTotals(on(entered, rate));
    const sum = entered.reduce((s, l) => s + cents(l.unit_price) * l.quantity, 0);
    assert.equal(cents(t.total), sum, `round ${round}`);
    const net = on(entered, rate).reduce((s, l) => s + cents(l.total), 0);
    assert.equal(net + cents(t.vat_total), sum, `round ${round}`);
    assert.deepEqual(off(on(entered, rate)).map((l) => l.unit_price), entered.map((l) => l.unit_price));
  }
});

test("the net price keeps 4 decimals: 1000 × 10 at 18 % → 8.4746, line 8474.60, VAT 1525.40, total 10000", () => {
  const net = on([line(1000, 10)]);
  assert.deepEqual([net[0].unit_price, net[0].total], [8.4746, 8474.6]);
  const t = calcVatInclusiveTotals(net);
  assert.deepEqual([t.net_total, t.vat_total, t.total], [8474.6, 1525.4, 10000]);
  // Line totals are in cents before they are added (3 × 25.4238 is 3 × 25.42), halves go up as in the database.
  assert.equal(calcVatInclusiveTotals(on([line(3, 10), line(3, 10), line(3, 10)])).net_total, 76.26);
  assert.equal(roundLineTotal(25 * 8.4746), 211.87);
  assert.equal(netPriceOfVat(59, 18), 50);
});

test("a net price is shown with 4 decimals, any other price with 2", () => {
  assert.deepEqual([8.4746, 50, 8.47, 0.1 + 0.2, 1.005].map(unitPriceText), ["8.4746", "50.00", "8.47", "0.30", "1.0050"]);
  assert.match(read("src/lib/tax/eQaime.ts"), /unitPriceText\(line\.unitPrice\)/);
  assert.match(read("src/components/print/InvoicePrintLayout.tsx"), /unitPriceText\(line\.unitPrice\)/);
});

test("running the switch again changes nothing (it runs on every render)", () => {
  const net = linesForVatSwitch([line(1, 59), line(1, 0)], true, 18, withTotal);
  assert.equal(linesForVatSwitch(net, true, 18, withTotal), net);
  const plain = [line(1, 59)];
  assert.equal(linesForVatSwitch(plain, false, 18, withTotal), plain);
  const broken = linesForVatSwitch([line(1, NaN)], true, 18, withTotal);
  assert.equal(linesForVatSwitch(broken, true, 18, withTotal), broken);
});

test("a price typed while on is net and loses its entered price; the other lines keep theirs", () => {
  const net = on([line(2, 59), line(1, 236)]);
  const patch = typedNetPricePatch(net[0], { unit_price: 60 }, 18);
  const edited = [withTotal({ ...net[0], ...patch }), net[1]];
  assert.equal(linesForVatSwitch(edited, true, 18, withTotal), edited, "60 is not taken apart again");
  // 2 × 60 + 18 % = 141.60, plus 236 as entered.
  assert.equal(calcVatInclusiveTotals(edited).total, 377.6);
  assert.deepEqual(off(edited).map((l) => l.unit_price), [60, 236]);
  // The same price committed again is not an edit.
  const same = { unit_price: net[1].unit_price };
  assert.equal(typedNetPricePatch(net[1], same, 18), same);
});

test("another product or quantity while on: a new list price is taken apart, the quantity keeps the entered price", () => {
  const [net] = on([line(2, 59)]);
  const more = { ...net, quantity: 5 };
  assert.equal(calcVatInclusiveTotals([more]).total, 295);
  const [swapped] = on([{ ...net, unit_price: 118 }]);
  assert.equal(swapped.unit_price, 100);
  assert.equal(off([swapped])[0].unit_price, 118);
});

test("a new rate starts from the entered prices", () => {
  const eighteen = on([line(1, 118)]);
  const eight = on(eighteen, 8);
  assert.equal(eight[0].unit_price, netPriceOfVat(118, 8));
  assert.equal(calcVatInclusiveTotals(eight).total, 118);
  const zero = on(eight, 0);
  assert.deepEqual([zero[0].unit_price, calcVatInclusiveTotals(zero).vat_total], [118, 0]);
  assert.equal(on(zero)[0].unit_price, 100);
});

test("discounts, delivery and extras: the same total as before the change", () => {
  const entered = [line(2, 59, { discount_percent: 10 }), line(1, 236, { discount_type: "fixed", discount_percent: 11.8 }), line(3, 10)];
  const net = on(entered);
  assert.equal(net[1].discount_percent, 10);
  const was = before(entered, { globalDiscount: 17.12, extras: 25 });
  const now = calcVatInclusiveTotals(net, { globalDiscount: 14.51, globalDiscountWithVat: () => 17.12, extras: 25 });
  assert.equal(now.total, was.total);
  assert.ok(Math.abs(now.vat_total - was.vat_total) < 0.05, `${now.vat_total} / ${was.vat_total}`);
  // Percent: the discount is worked out on the sum with VAT, as today.
  const pct = calcVatInclusiveTotals(on([line(1, 384)]), { globalDiscount: 32.54, globalDiscountWithVat: (sum) => sum * 0.1 });
  assert.equal(pct.total, 345.6);
  // Purchases: extras carry no VAT.
  const bought = calcVatInclusiveTotals(on([line(1, 118)]), { extras: 50, extrasVat: false });
  assert.deepEqual([bought.vat_total, bought.total], [18, 168]);
  assert.equal(off(net)[1].discount_percent, 11.8);
});

test("a saved invoice reopens with the same total and the entered prices", () => {
  const net = on([line(2, 59), line(1, 236), line(3, 10)]);
  const typed = withTotal({ ...net[1], ...typedNetPricePatch(net[1], { unit_price: 210 }, 18) });
  const lines = [net[0], typed, net[2]];
  const total = calcVatInclusiveTotals(lines).total;
  const saved = JSON.parse(JSON.stringify(vatInclusiveForSave(lines, total)));
  const stored = lines.map((l) => ({ ...l, vat_in: undefined })).reverse();
  const opened = linesFromSavedVatInclusive(stored, saved, 18);
  assert.equal(linesForVatSwitch(opened, true, 18, withTotal), opened);
  assert.equal(calcVatInclusiveTotals(opened).total, total);
  assert.deepEqual(off(opened).map((l) => l.unit_price), [10, 210, 59]);
  // No vat_inclusive: the lines as they are.
  assert.equal(linesFromSavedVatInclusive(stored, null, 18), stored);
});

test("migration and its SQL check are wired", () => {
  const sql = read("supabase/migrations/20261231160000_vat_inclusive_lines.sql");
  assert.match(sql, /ALTER TABLE public\.sales ADD COLUMN IF NOT EXISTS vat_inclusive JSONB/);
  assert.match(sql, /ALTER TABLE public\.purchases ADD COLUMN IF NOT EXISTS vat_inclusive JSONB/);
  assert.match(sql, /ALTER COLUMN unit_price TYPE NUMERIC\(14,4\)/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/vat_inclusive_lines\.sql/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261231160000_vat_inclusive_lines/);
});
