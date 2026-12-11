/**
 * Deli, the assistant's floating companion (DELI-1): moods, places on the screen and what it points at.
 * Pure, so `npm test` checks it without a browser. The assistant's own state stays in avatar.ts; a mood is
 * only how Deli shows it.
 */
import type { AvatarState } from "@/lib/assistant/ui/avatar";
import type { WatchCode, WatchIssue } from "@/lib/assistant/watch/rules";

// ─── Moods ───────────────────────────────────────────────────────────────────

export const DELI_MOODS = ["hello", "happy", "curious", "worried", "surprised", "proud", "love", "sleepy"] as const;
export type DeliMood = (typeof DELI_MOODS)[number];

export type DeliEyes = "round" | "arcs" | "closed" | "hearts";
export type DeliMouth = "smile" | "open" | "oh" | "wavy" | "flat" | "cat";
export type DeliEffect = "question" | "sweat" | "exclaim" | "sparkles" | "hearts" | "zzz";

export interface DeliLook {
  body: "bob" | "hop" | "tilt" | "shiver" | "jump" | "squish" | "breathe";
  wave: boolean;
  /** Arm angles in degrees, around the shoulder. */
  armL: number;
  armR: number;
  /** Arms drawn over the belly instead of behind the body. */
  armsFront?: boolean;
  cheek: number;
  eyes: DeliEyes;
  eyeRy: number;
  brows: "none" | "worried" | "raised";
  mouth: DeliMouth;
  effect: DeliEffect | null;
  /** Where the pupils look when they do not follow the pointer. */
  gaze?: { x: number; y: number };
}

/** The character sheet Del approved (2026-12-11). */
export const DELI_SHEET: Record<DeliMood, DeliLook> = {
  hello: { body: "bob", wave: true, armL: 10, armR: -120, cheek: 0.5, eyes: "round", eyeRy: 16, brows: "none", mouth: "smile", effect: null },
  happy: { body: "hop", wave: false, armL: 110, armR: -110, cheek: 0.75, eyes: "arcs", eyeRy: 16, brows: "none", mouth: "open", effect: null },
  curious: { body: "tilt", wave: false, armL: 0, armR: -70, cheek: 0.35, eyes: "round", eyeRy: 16, brows: "raised", mouth: "cat", effect: "question", gaze: { x: 3, y: -3 } },
  worried: { body: "shiver", wave: false, armL: -10, armR: 10, cheek: 0.2, eyes: "round", eyeRy: 16, brows: "worried", mouth: "wavy", effect: "sweat" },
  surprised: { body: "jump", wave: false, armL: 110, armR: -110, cheek: 0.3, eyes: "round", eyeRy: 20, brows: "none", mouth: "oh", effect: "exclaim" },
  proud: { body: "bob", wave: false, armL: -50, armR: 50, armsFront: true, cheek: 0.6, eyes: "arcs", eyeRy: 16, brows: "none", mouth: "cat", effect: "sparkles" },
  love: { body: "squish", wave: false, armL: 60, armR: -60, cheek: 1, eyes: "hearts", eyeRy: 16, brows: "none", mouth: "smile", effect: "hearts" },
  sleepy: { body: "breathe", wave: false, armL: 5, armR: -5, cheek: 0.3, eyes: "closed", eyeRy: 16, brows: "none", mouth: "flat", effect: "zzz" },
};

/** A short show on top of the assistant's state: each step is a mood and how long it lasts. */
export const DELI_MOMENTS = {
  greet: [["hello", 3000]],
  love: [
    ["love", 2500],
    ["happy", 1200],
  ],
  wake: [["surprised", 1200]],
  alert: [["surprised", 1200]],
  proud: [["proud", 2500]],
} as const satisfies Record<string, ReadonlyArray<readonly [DeliMood, number]>>;
export type DeliMomentKind = keyof typeof DELI_MOMENTS;
export interface DeliMoment {
  kind: DeliMomentKind;
  step: number;
}

/** The next step of a moment, or null when it is over. */
export function nextMoment(m: DeliMoment): DeliMoment | null {
  return m.step + 1 < DELI_MOMENTS[m.kind].length ? { kind: m.kind, step: m.step + 1 } : null;
}
export function momentMs(m: DeliMoment): number {
  return DELI_MOMENTS[m.kind][m.step][1];
}

/** The moment a change of the assistant's state starts: an error startles, a success makes proud. */
export function momentFor(state: AvatarState): DeliMomentKind | null {
  if (state === "alert") return "alert";
  if (state === "success") return "proud";
  return null;
}

export interface DeliFace {
  mood: DeliMood;
  /** Hello without waving: the resting pose. */
  calm: boolean;
  /** The mouth moves while a reply streams. */
  talking: boolean;
}

/** Deli's face for the assistant's state, the moment being played and the user's absence. */
export function deliFace(input: { state: AvatarState; moment: DeliMoment | null; asleep: boolean }): DeliFace {
  const face = (mood: DeliMood, extra?: Partial<DeliFace>): DeliFace => ({ mood, calm: false, talking: false, ...extra });
  if (input.moment) return face(DELI_MOMENTS[input.moment.kind][input.moment.step][0]);
  switch (input.state) {
    case "listening":
    case "thinking":
      return face("curious");
    case "speaking":
      return face("happy", { talking: true });
    case "attention":
    case "alert":
      return face("worried");
    case "success":
      return face("proud");
    case "sleeping":
      return face("sleepy");
    default:
      return input.asleep ? face("sleepy") : face("hello", { calm: true });
  }
}

/** After this long without mouse or keyboard Deli falls asleep. */
export const DELI_SLEEP_MS = 3 * 60_000;

const THANKS = /(^|[^\p{L}])(thanks|thank you|thx|təşəkkür\p{L}*|tesekkur\p{L}*|sağ ?ol\p{L}*|спасибо|благодарю)(?=$|[^\p{L}])/u;
/** "Thanks", "təşəkkür", "спасибо": Deli is pleased. */
export function isThanks(text: string): boolean {
  return THANKS.test(text.toLowerCase()) || THANKS.test(text.toLocaleLowerCase("az"));
}

/** What may move. With "reduce motion" nothing flies, hops or loops: only the face and the colours change (A11Y-5). */
export function deliMotion(reduced: boolean): { fly: boolean; loops: boolean; follow: boolean } {
  return { fly: !reduced, loops: !reduced, follow: !reduced };
}

/** How far the pupils move towards the pointer. */
export function pupilOffset(from: Point, to: Point, max = 6): Point {
  const part = (d: number) => Math.round(Math.max(-max, Math.min(max, d / 50)) * 2) / 2;
  return { x: part(to.x - from.x), y: part(to.y - from.y) };
}

// ─── Places ──────────────────────────────────────────────────────────────────

export interface Point {
  x: number;
  y: number;
}
export interface Size {
  w: number;
  h: number;
}
export type Rect = Point & Size;

/** Deli's own place, as a part of the screen so that it survives another window size. */
export interface DeliHome {
  edge: "left" | "right" | "top" | "bottom";
  /** 0…1 along that edge. */
  ratio: number;
  minimized: boolean;
}
export const DELI_HOME: DeliHome = { edge: "right", ratio: 1, minimized: false };

export const DELI_MARGIN = 12;
const GAP = 8;

/** The room Deli may use: the window less the open panel and the phone's tab bar. */
export interface Room extends Size {
  insetRight?: number;
  insetBottom?: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));

function limits(size: Size, room: Room) {
  return {
    minX: DELI_MARGIN,
    minY: DELI_MARGIN,
    maxX: Math.max(DELI_MARGIN, room.w - (room.insetRight ?? 0) - size.w - DELI_MARGIN),
    maxY: Math.max(DELI_MARGIN, room.h - (room.insetBottom ?? 0) - size.h - DELI_MARGIN),
  };
}

export function homePoint(home: DeliHome, size: Size, room: Room): Point {
  const l = limits(size, room);
  const along = (min: number, max: number) => Math.round(min + clamp(home.ratio, 0, 1) * (max - min));
  if (home.edge === "left") return { x: l.minX, y: along(l.minY, l.maxY) };
  if (home.edge === "right") return { x: l.maxX, y: along(l.minY, l.maxY) };
  if (home.edge === "top") return { x: along(l.minX, l.maxX), y: l.minY };
  return { x: along(l.minX, l.maxX), y: l.maxY };
}

/** Where a dragged Deli goes: the nearest edge. */
export function snapToEdge(at: Point, size: Size, room: Room): Pick<DeliHome, "edge" | "ratio"> {
  const l = limits(size, room);
  const x = clamp(at.x, l.minX, l.maxX);
  const y = clamp(at.y, l.minY, l.maxY);
  const all: Array<[DeliHome["edge"], number]> = [
    ["right", l.maxX - x],
    ["left", x - l.minX],
    ["bottom", l.maxY - y],
    ["top", y - l.minY],
  ];
  const edge = all.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
  const ratio = edge === "left" || edge === "right" ? (y - l.minY) / (l.maxY - l.minY || 1) : (x - l.minX) / (l.maxX - l.minX || 1);
  return { edge, ratio: Math.round(clamp(ratio, 0, 1) * 1000) / 1000 };
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Moves Deli up, or to the other side, until it covers none of `avoid` (the save bar, the focused field). */
export function clearOf(at: Point, size: Size, room: Room, avoid: readonly Rect[]): Point {
  const l = limits(size, room);
  const hit = (p: Point) => avoid.find((r) => overlaps({ ...p, ...size }, r));
  let p = at;
  for (let i = 0; i < 4; i++) {
    const r = hit(p);
    if (!r) return p;
    const y = r.y - size.h - GAP;
    if (y < l.minY) break;
    p = { x: at.x, y };
  }
  const other = { x: at.x > room.w / 2 ? l.minX : l.maxX, y: at.y };
  return hit(p) && !hit(other) ? other : p;
}

/** How much of Deli stays on the screen when it leans out of it. */
const PEEK = 0.4;
/** How far from its own place Deli moves for a button. */
const REACH = 160;

/**
 * On a phone, where Deli covers no button or field: its own place, else where it stands now, else the nearest
 * free place a little along its edge, then along the other one. With no free place near it leans out of the screen, where
 * it covers the least.
 */
export function quietSpot(start: Point, size: Size, room: Room, controls: readonly Rect[], now?: Point | null): Point {
  const l = limits(size, room);
  const covered = (p: Point) =>
    controls.reduce((sum, r) => {
      const w = Math.min(p.x + size.w, r.x + r.w) - Math.max(p.x, r.x);
      const h = Math.min(p.y + size.h, r.y + r.h) - Math.max(p.y, r.y);
      return w > 0 && h > 0 ? sum + w * h : sum;
    }, 0);
  if (covered(start) === 0) return start;
  if (now && now.x >= l.minX && now.x <= l.maxX && now.y >= l.minY && now.y <= l.maxY && Math.abs(now.y - start.y) <= REACH && covered(now) === 0) return now;
  const right = start.x + size.w / 2 > room.w / 2;
  const ys = [start.y];
  for (let d = 8; d <= REACH; d += 8) ys.push(...[start.y - d, start.y + d].filter((y) => y >= l.minY && y <= l.maxY));
  for (const x of right ? [l.maxX, l.minX] : [l.minX, l.maxX]) {
    for (const y of ys) if (covered({ x, y }) === 0) return { x, y };
  }
  const out = Math.round(right ? room.w - size.w * PEEK : size.w * (PEEK - 1));
  return ys.map((y) => ({ x: out, y })).reduce((best, p) => (covered(p) < covered(best) ? p : best));
}

/** Places for the warning card next to Deli, covering neither Deli nor anything in `avoid`. */
function cardSpots(deli: Rect, card: Size, room: Room, avoid: readonly Rect[]): Array<Point | null> {
  const l = limits(card, room);
  const x = clamp(deli.x + deli.w - card.w, l.minX, l.maxX);
  const y = clamp(deli.y + deli.h - card.h, l.minY, l.maxY);
  const fits = (p: Point) => p.x >= l.minX && p.x <= l.maxX && p.y >= l.minY && p.y <= l.maxY;
  return [
    { x: deli.x - card.w - GAP, y },
    { x: deli.x + deli.w + GAP, y },
    { x, y: deli.y - card.h - GAP },
    { x, y: deli.y + deli.h + GAP },
  ].map((p) => (fits(p) && ![deli, ...avoid].some((r) => overlaps({ ...p, ...card }, r)) ? p : null));
}

/** The warning card next to Deli: the first place with room. */
export function placeCard(deli: Rect, card: Size, room: Room, avoid: readonly Rect[] = []): Point | null {
  return cardSpots(deli, card, room, avoid).find((p) => p !== null) ?? null;
}

/** Deli and its card next to a field; `spot` names the choice, so that a scroll keeps it. */
export interface DeliPlace {
  deli: Point;
  card: Point;
  spot: number;
}

/**
 * Deli beside the field with the problem, and its card beside Deli: never over the field or over `avoid` (the
 * input being used), and over as few of `controls` (other fields and buttons) as possible. Null when there is
 * no such place; Deli then stays home.
 */
export function placeBeside(
  field: Rect,
  deli: Size,
  card: Size,
  room: Room,
  avoid: readonly Rect[] = [],
  choose: { controls?: readonly Rect[]; keep?: number | null } = {}
): DeliPlace | null {
  const l = limits(deli, room);
  const taken = [field, ...avoid];
  const midY = clamp(field.y + field.h / 2 - deli.h / 2, l.minY, l.maxY);
  const endX = clamp(field.x + field.w - deli.w, l.minX, l.maxX);
  const startX = clamp(field.x, l.minX, l.maxX);
  const spots: Point[] = [
    { x: field.x + field.w + GAP, y: midY },
    { x: field.x - deli.w - GAP, y: midY },
    { x: endX, y: field.y + field.h + GAP },
    { x: startX, y: field.y + field.h + GAP },
    { x: endX, y: field.y - deli.h - GAP },
    { x: startX, y: field.y - deli.h - GAP },
  ];
  let best: DeliPlace | null = null;
  let bestCost = Infinity;
  spots.forEach((p, i) => {
    if (p.x < l.minX || p.x > l.maxX || p.y < l.minY || p.y > l.maxY) return;
    const box = { ...p, ...deli };
    if (taken.some((r) => overlaps(box, r))) return;
    cardSpots(box, card, room, taken).forEach((c, j) => {
      if (!c) return;
      const spot = i * 4 + j;
      const over = { ...c, ...card };
      const cost = spot === choose.keep ? -1 : (choose.controls ?? []).filter((r) => overlaps(over, r) || overlaps(box, r)).length;
      if (cost < bestCost) {
        bestCost = cost;
        best = { deli: p, card: c, spot };
      }
    });
  });
  return best;
}

// ─── The remembered place ────────────────────────────────────────────────────

export function deliHomeKey(userId: string): string {
  return `del-assistant-deli:${userId}`;
}

export function readDeliHome(storage: Pick<Storage, "getItem"> | null | undefined, userId: string): DeliHome {
  try {
    const o = JSON.parse(storage?.getItem(deliHomeKey(userId)) ?? "null") as Partial<DeliHome> | null;
    if (!o || !["left", "right", "top", "bottom"].includes(String(o.edge)) || !Number.isFinite(o.ratio)) return DELI_HOME;
    return { edge: o.edge as DeliHome["edge"], ratio: clamp(Number(o.ratio), 0, 1), minimized: o.minimized === true };
  } catch {
    return DELI_HOME;
  }
}

export function writeDeliHome(storage: Pick<Storage, "setItem"> | null | undefined, userId: string, home: DeliHome): void {
  try {
    storage?.setItem(deliHomeKey(userId), JSON.stringify(home));
  } catch {
    // Private window or blocked storage: the place lives for this visit only.
  }
}

// ─── What a warning is about ─────────────────────────────────────────────────

/** Names used by data-assistant-anchor on the forms; the line fields are the line grid's column keys. */
export interface DeliAnchor {
  field: string | null;
  line: number | null;
}

const FIELD: Partial<Record<WatchCode, string>> = {
  closed_period: "date",
  future_date: "date",
  overpaid: "payments",
  cash_no_account: "payments",
  credit_limit: "total",
  possible_duplicate: "total",
  unusual_total: "total",
  zero_price: "unit_price",
  below_cost: "unit_price",
  price_far: "unit_price",
  high_discount: "discount",
  stock_short: "quantity",
  quantity_unusual: "quantity",
  unit_mismatch: "unit",
  vat_unusual: "vat_rate",
};
const PATCH_FIELD: Record<string, string> = { unitPrice: "unit_price", discountPercent: "discount", quantity: "quantity", unit: "unit", vatRate: "vat_rate" };

export function issueAnchor(issue: Pick<WatchIssue, "code" | "lineIndex" | "fix">): DeliAnchor {
  const field = FIELD[issue.code] ?? (issue.fix?.target === "line" ? PATCH_FIELD[issue.fix.field] : undefined) ?? null;
  return { field, line: issue.lineIndex };
}

/** Where to look, best first: the line's field, then the whole line; or the form's field. */
export function anchorSelectors(a: DeliAnchor): string[] {
  if (a.line !== null) {
    const row = `[data-line-index="${a.line}"]`;
    return a.field ? [`${row} [data-assistant-anchor="${a.field}"]`, row] : [row];
  }
  return a.field ? [`[data-assistant-anchor="${a.field}"]`] : [];
}

/** The first anchor on the screen, or null (then Deli stays home). */
export function findAnchor<E>(a: DeliAnchor, queryAll: (selector: string) => Iterable<E>, visible: (el: E) => boolean): E | null {
  for (const s of anchorSelectors(a)) for (const el of queryAll(s)) if (visible(el)) return el;
  return null;
}
