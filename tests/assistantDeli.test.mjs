// DELI-1: Deli, the assistant's floating companion. Pure rules, and a few checks of the files.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  anchorSelectors,
  clearOf,
  DELI_HOME,
  DELI_MOODS,
  DELI_SHEET,
  deliFace,
  deliMotion,
  findAnchor,
  homePoint,
  isThanks,
  issueAnchor,
  momentFor,
  momentMs,
  nextMoment,
  overlaps,
  placeBeside,
  placeCard,
  pupilOffset,
  quietSpot,
  readDeliHome,
  snapToEdge,
  writeDeliHome,
} from "../src/lib/assistant/ui/deli.ts";
import { isAssistantDeliOn } from "../src/lib/assistant/config.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const ROOM = { w: 1440, h: 900 };
const DELI = { w: 96, h: 96 };
const CARD = { w: 336, h: 110 };

// ─── Mood ────────────────────────────────────────────────────────────────────

test("each state of the assistant has its mood", () => {
  const mood = (state, asleep = false) => deliFace({ state, moment: null, asleep });
  assert.deepEqual(mood("idle"), { mood: "hello", calm: true, talking: false });
  assert.equal(mood("listening").mood, "curious");
  assert.equal(mood("thinking").mood, "curious");
  assert.deepEqual(mood("speaking"), { mood: "happy", calm: false, talking: true });
  assert.equal(mood("attention").mood, "worried");
  assert.equal(mood("alert").mood, "worried");
  assert.equal(mood("success").mood, "proud");
  assert.equal(mood("sleeping").mood, "sleepy");
  assert.equal(mood("idle", true).mood, "sleepy");
  assert.equal(mood("attention", true).mood, "worried", "a warning keeps Deli awake");
});

test("a moment plays over the state, step by step", () => {
  const face = (moment) => deliFace({ state: "idle", moment, asleep: false });
  assert.deepEqual(face({ kind: "greet", step: 0 }), { mood: "hello", calm: false, talking: false });
  const love = { kind: "love", step: 0 };
  assert.equal(face(love).mood, "love");
  assert.equal(momentMs(love), 2500);
  const after = nextMoment(love);
  assert.equal(face(after).mood, "happy");
  assert.equal(nextMoment(after), null);
  assert.equal(momentFor("alert"), "alert");
  assert.equal(momentFor("success"), "proud");
  assert.equal(momentFor("thinking"), null);
  assert.equal(momentMs({ kind: "wake", step: 0 }), 1200);
});

test("every mood is drawn, with its tip colour in both themes", () => {
  const css = read("src/design-system/deli.css");
  for (const m of DELI_MOODS) {
    assert.ok(DELI_SHEET[m], m);
    assert.match(css, new RegExp(`--deli-tip-${m}: #`), m);
  }
});

test("thank you, in the three languages", () => {
  for (const s of ["thanks!", "Thank you", "Təşəkkür edirəm", "təşəkkürlər", "Спасибо большое", "çox sağ ol", "SAĞ OL"]) assert.ok(isThanks(s), s);
  for (const s of ["How many sales today?", "Hesabat", "неспасибо", "bu gün satış"]) assert.ok(!isThanks(s), s);
});

test("reduced motion: nothing flies, loops or follows", () => {
  assert.deepEqual(deliMotion(true), { fly: false, loops: false, follow: false });
  assert.deepEqual(deliMotion(false), { fly: true, loops: true, follow: true });
  // In the CSS every endless animation needs [data-motion], which the character sets only when loops are allowed.
  const css = read("src/design-system/deli.css");
  for (const line of css.split("\n")) {
    if (/^\s*(\[data-ds\].*)?animation: .*infinite/.test(line) && line.includes("{")) assert.match(line, /\[data-motion\]/, line);
  }
  assert.match(read("src/components/assistant/DeliCharacter.tsx"), /data-motion=\{motion\.loops \? "" : undefined\}/);
});

test("pupils follow the pointer, at most 6", () => {
  assert.deepEqual(pupilOffset({ x: 0, y: 0 }, { x: 5000, y: -5000 }), { x: 6, y: -6 });
  assert.deepEqual(pupilOffset({ x: 100, y: 100 }, { x: 100, y: 100 }), { x: 0, y: 0 });
});

// ─── Places ──────────────────────────────────────────────────────────────────

test("home is the bottom right corner, left of the open panel, above the tab bar", () => {
  assert.deepEqual(homePoint(DELI_HOME, DELI, ROOM), { x: 1440 - 96 - 12, y: 900 - 96 - 12 });
  assert.equal(homePoint(DELI_HOME, DELI, { ...ROOM, insetRight: 420 }).x, 1440 - 420 - 96 - 12);
  assert.equal(homePoint(DELI_HOME, { w: 64, h: 64 }, { w: 390, h: 844, insetBottom: 72 }).y, 844 - 72 - 64 - 12);
});

test("a dragged Deli goes to the nearest edge and keeps its place along it", () => {
  assert.deepEqual(snapToEdge({ x: 40, y: 400 }, DELI, ROOM), { edge: "left", ratio: 0.497 });
  assert.equal(snapToEdge({ x: 1300, y: 400 }, DELI, ROOM).edge, "right");
  assert.equal(snapToEdge({ x: 700, y: 30 }, DELI, ROOM).edge, "top");
  assert.equal(snapToEdge({ x: 700, y: 780 }, DELI, ROOM).edge, "bottom");
  const out = snapToEdge({ x: -500, y: 5000 }, DELI, ROOM);
  assert.ok(out.ratio >= 0 && out.ratio <= 1);
  // The same place on a smaller screen is still on the screen.
  const p = homePoint({ ...out, minimized: false }, DELI, { w: 500, h: 400 });
  assert.ok(p.x >= 0 && p.x + 96 <= 500 && p.y >= 0 && p.y + 96 <= 400);
});

test("the place is remembered per user; a broken or blocked store gives the default", () => {
  const m = new Map();
  const store = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
  writeDeliHome(store, "u1", { edge: "left", ratio: 0.5, minimized: true });
  assert.deepEqual(readDeliHome(store, "u1"), { edge: "left", ratio: 0.5, minimized: true });
  assert.deepEqual(readDeliHome(store, "u2"), DELI_HOME);
  m.set("del-assistant-deli:u3", "{oops");
  assert.deepEqual(readDeliHome(store, "u3"), DELI_HOME);
  m.set("del-assistant-deli:u4", JSON.stringify({ edge: "moon", ratio: 9 }));
  assert.deepEqual(readDeliHome(store, "u4"), DELI_HOME);
  assert.deepEqual(readDeliHome(null, "u1"), DELI_HOME);
});

test("beside a field: never over the field, the input in use, or each other, always on the screen", () => {
  for (const field of [
    { x: 600, y: 400, w: 120, h: 36 },
    { x: 1300, y: 60, w: 120, h: 36 },
    { x: 10, y: 850, w: 200, h: 36 },
    { x: 20, y: 400, w: 1400, h: 44 },
  ]) {
    const input = { x: field.x, y: field.y + 60, w: 100, h: 30 };
    const spot = placeBeside(field, DELI, CARD, ROOM, [input]);
    assert.ok(spot, JSON.stringify(field));
    const d = { ...spot.deli, ...DELI };
    const c = { ...spot.card, ...CARD };
    for (const r of [field, input]) {
      assert.ok(!overlaps(d, r), "Deli over a field");
      assert.ok(!overlaps(c, r), "the card over a field");
    }
    assert.ok(!overlaps(d, c));
    for (const r of [d, c]) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= ROOM.w && r.y + r.h <= ROOM.h);
  }
  assert.equal(placeBeside({ x: 0, y: 0, w: 1440, h: 900 }, DELI, CARD, ROOM), null, "no place: home");
});

test("of the places beside a field, the one that covers the fewest buttons; a scroll keeps it", () => {
  const field = { x: 600, y: 400, w: 120, h: 36 };
  const first = placeBeside(field, DELI, CARD, ROOM);
  const button = { ...first.card, w: 100, h: 36 };
  const other = placeBeside(field, DELI, CARD, ROOM, [], { controls: [button] });
  assert.notEqual(other.spot, first.spot);
  assert.ok(!overlaps({ ...other.card, ...CARD }, button));
  const moved = placeBeside({ ...field, y: 380 }, DELI, CARD, ROOM, [], { controls: [], keep: other.spot });
  assert.equal(moved.spot, other.spot);
});

test("at home: above the save bar, off the focused field, card beside Deli", () => {
  const at = homePoint(DELI_HOME, DELI, ROOM);
  const bar = { x: 0, y: 840, w: 1440, h: 60 };
  const up = clearOf(at, DELI, ROOM, [bar]);
  assert.ok(up.y + 96 <= 840);
  const c = placeCard({ ...up, ...DELI }, CARD, ROOM);
  assert.ok(c.x + CARD.w <= up.x);
  assert.deepEqual(clearOf(at, DELI, ROOM, []), at);
});

// ─── What a warning points at ───────────────────────────────────────────────

test("on a phone Deli stands where it covers no button", () => {
  const room = { w: 390, h: 844, insetBottom: 64 };
  const size = { w: 56, h: 56 };
  const start = homePoint(DELI_HOME, size, room);
  const clear = (p, list) => list.every((r) => !overlaps({ ...p, ...size }, r));
  assert.deepEqual(quietSpot(start, size, room, []), start);
  // A row's button under it: a little higher, on the same edge.
  const button = [{ x: 340, y: start.y + 10, w: 40, h: 40 }];
  const up = quietSpot(start, size, room, button);
  assert.equal(up.x, start.x);
  assert.ok(clear(up, button) && up.y < start.y);
  // A column of buttons all along the edge: the other side.
  const column = [{ x: 330, y: 0, w: 60, h: 844 }];
  assert.ok(quietSpot(start, size, room, column).x < 100);
  // It stays where it is while that is free.
  assert.deepEqual(quietSpot(start, size, room, column, { x: 12, y: 600 }), { x: 12, y: 600 });
  // No room at all: it leans out, still to be seen and above the tab bar.
  const full = quietSpot(start, size, room, [{ x: 0, y: 0, w: 390, h: 844 }]);
  assert.ok(full.x > start.x && full.x <= room.w - 20 && full.y + size.h <= room.h - room.insetBottom);
});

test("a warning finds its field: the line's cell, else the line, else nothing", () => {
  const cell = issueAnchor({ code: "below_cost", lineIndex: 2, fix: undefined });
  assert.deepEqual(cell, { field: "unit_price", line: 2 });
  const row = '[data-line-index="2"]';
  assert.deepEqual(anchorSelectors(cell), [`${row} [data-assistant-anchor="unit_price"]`, row]);
  assert.deepEqual(anchorSelectors(issueAnchor({ code: "future_date", lineIndex: null })), ['[data-assistant-anchor="date"]']);
  assert.deepEqual(anchorSelectors(issueAnchor({ code: "ai_note", lineIndex: null })), []);
  assert.deepEqual(issueAnchor({ code: "negative_value", lineIndex: 0, fix: { target: "line", index: 0, field: "quantity", value: 1 } }), { field: "quantity", line: 0 });

  const dom = { [row]: ["row"], [`${row} [data-assistant-anchor="unit_price"]`]: ["hidden", "cell"] };
  const q = (s) => dom[s] ?? [];
  assert.equal(findAnchor(cell, q, (e) => e !== "hidden"), "cell");
  assert.equal(findAnchor(cell, q, (e) => e === "row"), "row");
  assert.equal(findAnchor(cell, q, () => false), null);
});

test("the forms have the anchors the warnings use", () => {
  const grid = read("src/components/line-grid/LineGrid.tsx");
  assert.match(grid, /data-assistant-anchor=\{c\.key\}/);
  assert.equal(grid.match(/data-line-index=\{index\}/g).length, 3, "both kinds of row, and the phone card");
  for (const f of ["src/modules/sales/components/InvoiceForm.tsx", "src/modules/purchases/components/PurchaseForm.tsx"]) {
    const s = read(f);
    for (const a of ["date", "payments", "total"]) assert.match(s, new RegExp(`data-assistant-anchor="${a}"`), `${f}: ${a}`);
  }
});

// ─── The switch and the screen ──────────────────────────────────────────────

test("ASSISTANT_DELI is off by default and needs ASSISTANT_V2", () => {
  assert.equal(isAssistantDeliOn({}), false);
  assert.equal(isAssistantDeliOn({ ASSISTANT_V2: "true" }), false);
  assert.equal(isAssistantDeliOn({ ASSISTANT_DELI: "true" }), false);
  assert.equal(isAssistantDeliOn({ ASSISTANT_V2: "true", ASSISTANT_DELI: "true" }), true);
  assert.match(read("src/components/assistant/AssistantProvider.tsx"), /const deli = active && value\.deli === true;/);
  assert.match(read("src/components/assistant/DeliCompanion.tsx"), /if \(!ui\.deli \|\| !user \|\| !portalContainer\) return null;/);
});

test("Deli is a real button over a click-through layer, hidden in print", () => {
  const c = read("src/components/assistant/DeliCompanion.tsx");
  assert.match(c, /<motion\.button/);
  assert.match(c, /aria-label=\{label\}/);
  assert.match(c, /role="status" aria-live="polite"/);
  const css = read("src/design-system/deli.css");
  assert.match(css, /\.ds-deli-overlay \{[^}]*z-index: var\(--ds-z-companion\);[^}]*pointer-events: none;/);
  assert.match(css, /@media print \{\s*\[data-ds\] \.ds-deli-overlay \{ display: none; \}/);
});
