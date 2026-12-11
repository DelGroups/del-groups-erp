"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Minimize2 } from "lucide-react";
import { animate, motion, useMotionValue, useReducedMotion, useTransform, useVelocity, type AnimationPlaybackControls } from "motion/react";
import { useDesignScope } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { issueId } from "@/lib/assistant/watch/rules";
import {
  clearOf,
  DELI_MARGIN,
  DELI_SLEEP_MS,
  deliFace,
  deliMotion,
  findAnchor,
  homePoint,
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
  type DeliHome,
  type DeliMoment,
  type Point,
  type Rect,
  type Room,
} from "@/lib/assistant/ui/deli";
import { ASSISTANT_PANEL_ID, useAssistantUi } from "./AssistantProvider";
import { useWatchBubble } from "./AssistantWatchBubble";
import { DeliCharacter } from "./DeliCharacter";

const PHONE = 768;
const SHELL_DESKTOP = 1024;
const TABBAR_PX = 72;
/** The minimized dot's touch area. */
const DOT = 44;
/** A press longer than this is not a click. */
const LONG_PRESS_MS = 500;
/** Deli stays away this long after the last key. */
const TYPING_MS = 2000;

// Every page mounts its own shell: the hello is said once per visit, not on every page.
let greeted = false;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const rectOf = (el: Element): Rect => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};

/** On the screen, and not behind a dialog. Deli and its own card do not count: they move. */
function visible(el: Element): boolean {
  const r = rectOf(el);
  if (r.w <= 0 || r.h <= 0) return false;
  const hit = document.elementsFromPoint(r.x + r.w / 2, r.y + r.h / 2).find((e) => !e.closest(".ds-deli-overlay"));
  return !!hit && el.contains(hit);
}

/** What the card should rather not cover. */
function controls(): Rect[] {
  const all = document.querySelectorAll("button, a[href], input, select, textarea, [role='combobox']");
  return [...all].filter((e) => !e.closest(".ds-deli-overlay")).map(rectOf).filter((r) => r.w > 0 && r.y < window.innerHeight && r.y + r.h > 0);
}

/** What a finger can tap now: the part on the screen, and not behind the header, the tab bar or a sheet. */
function tappable(): Rect[] {
  const all = document.querySelectorAll("button, a[href], input, select, textarea, [role='combobox'], [role='switch'], [role='checkbox']");
  return [...all].flatMap((el) => {
    if (el.closest(".ds-deli-overlay")) return [];
    const r = rectOf(el);
    const left = Math.max(r.x, 0);
    const top = Math.max(r.y, 0);
    const w = Math.min(r.x + r.w, window.innerWidth) - left;
    const h = Math.min(r.y + r.h, window.innerHeight) - top;
    if (w <= 1 || h <= 1) return [];
    const hit = document.elementsFromPoint(left + w / 2, top + h / 2).find((e) => !e.closest(".ds-deli-overlay"));
    return hit && el.contains(hit) ? [{ x: left, y: top, w, h }] : [];
  });
}

/** A dialog, sheet or menu is open over the page (the assistant and Deli's own menu aside). */
function sheetOpen(): boolean {
  const all = document.querySelectorAll("[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']");
  return [...all].some((e) => !e.closest(`.ds-deli-menu, #${ASSISTANT_PANEL_ID}`) && e.getAttribute("data-state") !== "closed" && e.getClientRects().length > 0);
}

/** How often a phone's page is looked at again while it scrolls or changes. */
const LOOK_MS = 250;

const EDITABLE = "input, textarea, select, [contenteditable='true'], [role='combobox']";

/** True after three minutes without mouse or keyboard; `onWake` when the user is back. No timer runs while asleep. */
function useAsleep(onWake: () => void): boolean {
  const [asleep, setAsleep] = useState(false);
  const wake = useRef(onWake);
  useEffect(() => {
    wake.current = onWake;
  }, [onWake]);
  useEffect(() => {
    let last = Date.now();
    let sleeping = false;
    let timer = 0;
    const arm = (ms: number) => {
      timer = window.setTimeout(() => {
        const left = DELI_SLEEP_MS - (Date.now() - last);
        if (left > 0) return arm(left);
        sleeping = true;
        setAsleep(true);
      }, ms);
    };
    const active = () => {
      last = Date.now();
      if (!sleeping) return;
      sleeping = false;
      setAsleep(false);
      wake.current();
      arm(DELI_SLEEP_MS);
    };
    const events = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, active, { passive: true });
    arm(DELI_SLEEP_MS);
    return () => {
      window.clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, active);
    };
  }, []);
  return asleep;
}

/**
 * Deli on the screen (DELI-1, ASSISTANT_DELI): floats over the whole app, can be dragged to any edge, flies to
 * the field a warning is about and shows the warning there, and opens the assistant when clicked. Only Deli and
 * its card take clicks; everything under the rest of the layer works as usual.
 */
export function DeliCompanion() {
  const { user } = useAuth();
  const ui = useAssistantUi();
  const { portalContainer } = useDesignScope();
  if (!ui.deli || !user || !portalContainer) return null;
  return createPortal(<Companion key={user.id} userId={user.id} />, portalContainer);
}

function Companion({ userId }: { userId: string }) {
  const ui = useAssistantUi();
  const { t } = useI18n();
  const { portalContainer } = useDesignScope();
  const reduced = useReducedMotion() ?? false;
  const plan = deliMotion(reduced);
  const overlay = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [home, setHome] = useState<DeliHome>(() => readDeliHome(storage(), userId));
  const [menu, setMenu] = useState(false);
  const [paused, setPaused] = useState(false);
  const [look, setLook] = useState<Point>({ x: 0, y: 0 });
  const [width, setWidth] = useState(() => window.innerWidth);

  // ── Mood ──
  const [moment, setMoment] = useState<DeliMoment | null>(() => (greeted ? null : { kind: "greet", step: 0 }));
  useEffect(() => {
    greeted = true;
  }, []);
  const state = ui.avatar.state;
  const [seenState, setSeenState] = useState(state);
  if (seenState !== state) {
    setSeenState(state);
    const kind = momentFor(state);
    if (kind) setMoment({ kind, step: 0 });
  }
  const cheer = ui.cheer;
  const [seenCheer, setSeenCheer] = useState(cheer);
  if (seenCheer !== cheer) {
    setSeenCheer(cheer);
    if (cheer) setMoment({ kind: cheer.kind, step: 0 });
  }
  useEffect(() => {
    if (!moment) return;
    const timer = window.setTimeout(() => setMoment(nextMoment(moment)), momentMs(moment));
    return () => window.clearTimeout(timer);
  }, [moment]);
  const asleep = useAsleep(useCallback(() => setMoment({ kind: "wake", step: 0 }), []));
  const face = deliFace({ state, moment, asleep });

  // ── The warning ──
  const playMoment = ui.playMoment;
  const onFixed = useCallback(() => playMoment("proud"), [playMoment]);
  const bubble = useWatchBubble({ onFixed });
  const issue = ui.watch?.issues[0] ?? null;
  const bubbleId = bubble ? (issue ? issueId(issue) : "notice") : null;

  // ── Place ──
  const phone = width < PHONE;
  const size = home.minimized ? DOT : phone ? 56 : 96;
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const speed = useVelocity(x);
  const tilt = useTransform(speed, [-1600, 0, 1600], [-16, 0, 16]);
  const flights = useRef<AnimationPlaybackControls[]>([]);
  const placed = useRef(false);
  const dragging = useRef(false);
  const dragged = useRef(false);
  const typing = useRef(false);
  /** The warning Deli was dragged away from: it stays where the user put it. */
  const stayFor = useRef<string | null>(null);
  /** It stands at a field (not home). */
  const away = useRef(false);
  const spotRef = useRef<number | null>(null);

  const panelOpen = ui.panel.open;
  const room = useCallback((): Room => {
    const w = window.innerWidth;
    const panel = panelOpen ? document.getElementById(ASSISTANT_PANEL_ID) : null;
    const tabbar = w < SHELL_DESKTOP && !!document.querySelector(".ds-scroll-root-tabbar");
    const bar = tabbar ? document.querySelector("[data-phone-tabbar]")?.getBoundingClientRect() : null;
    return { w, h: window.innerHeight, insetRight: panel ? Math.max(0, w - panel.getBoundingClientRect().left) : 0, insetBottom: tabbar ? (bar?.height ? Math.max(0, window.innerHeight - bar.top) : TABBAR_PX) : 0 };
  }, [panelOpen]);

  const fly = plan.fly;
  const moveTo = useCallback(
    (p: Point, mode: "fly" | "glide" | "now") => {
      for (const f of flights.current) f.stop();
      flights.current = [];
      if (!fly || !placed.current || mode === "now" || Math.hypot(p.x - x.get(), p.y - y.get()) < 2) {
        x.set(p.x);
        y.set(p.y);
        placed.current = true;
        return;
      }
      const spring = { type: "spring", duration: mode === "fly" ? 1.2 : 0.5, bounce: 0.25 } as const;
      flights.current = [animate(x, p.x, spring), animate(y, p.y, spring)];
    },
    [fly, x, y]
  );

  const layout = useCallback(
    (mode: "fly" | "glide" | "now") => {
      if (dragging.current) return;
      const r = room();
      const deli = { w: size, h: size };
      const el = cardRef.current;
      const card = el ? { w: el.offsetWidth, h: el.offsetHeight } : null;
      const focus = document.activeElement;
      const avoid: Rect[] = focus && focus.matches(EDITABLE) && !focus.closest(`#${ASSISTANT_PANEL_ID}`) ? [rectOf(focus)] : [];

      let at: Point | null = null;
      let cardAt: Point | null = null;
      away.current = false;
      if (card && issue && !home.minimized && !typing.current && stayFor.current !== bubbleId) {
        const field = findAnchor(issueAnchor(issue), (s) => document.querySelectorAll(s), visible);
        const spot = field ? placeBeside(rectOf(field), deli, card, r, avoid, mode === "now" ? { keep: spotRef.current } : { controls: controls() }) : null;
        if (spot) {
          spotRef.current = spot.spot;
          at = spot.deli;
          cardAt = spot.card;
          away.current = true;
        }
      }
      if (!at) {
        const bars = [...document.querySelectorAll(".erp-sticky-actions")].map(rectOf).filter((b) => b.h > 0);
        at = clearOf(homePoint(home, deli, r), deli, r, [...bars, ...avoid]);
        if (phone) at = quietSpot(at, deli, r, [...tappable(), ...bars, ...avoid], placed.current ? { x: x.get(), y: y.get() } : null);
        const box = { ...at, ...deli };
        if (card) cardAt = placeCard(box, card, r, avoid) ?? placeCard(box, card, r) ?? { x: DELI_MARGIN, y: DELI_MARGIN };
      }
      moveTo(at, mode);
      if (el && cardAt) {
        el.style.transform = `translate(${Math.round(cardAt.x)}px, ${Math.round(cardAt.y)}px)`;
        el.dataset.placed = "";
      }
    },
    [bubbleId, home, issue, moveTo, phone, room, size, x, y]
  );
  const layoutRef = useRef(layout);
  useLayoutEffect(() => {
    layoutRef.current = layout;
    layout("fly");
  }, [layout]);

  // The page scrolls or the window changes size: follow at once.
  useEffect(() => {
    let frame = 0;
    const soon = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => layoutRef.current("now"));
    };
    const onScroll = () => {
      if (cardRef.current) soon();
    };
    const onResize = () => {
      setWidth(window.innerWidth);
      soon();
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, []);
  // On a phone Deli keeps off the buttons: it looks again when the page stops scrolling or changes, and is away
  // while a sheet or a menu is open.
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (!phone) return;
    let timer = 0;
    const check = () => {
      timer = 0;
      setSheet(sheetOpen());
      layoutRef.current("glide");
    };
    const soon = () => {
      if (!timer) timer = window.setTimeout(check, LOOK_MS);
    };
    const onScroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(check, LOOK_MS);
    };
    const mo = new MutationObserver((list) => {
      if (list.some((m) => !overlay.current?.contains(m.target))) soon();
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state", "hidden", "aria-expanded"] });
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    soon();
    return () => {
      window.clearTimeout(timer);
      mo.disconnect();
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [phone]);
  // The card's text wraps differently (fonts, language): place it again.
  useEffect(() => {
    const el = cardRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let first = true;
    const ro = new ResizeObserver(() => {
      if (!first) layoutRef.current("glide");
      first = false;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [bubbleId]);
  // The panel is in the page one frame after it opens.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => layoutRef.current("glide"));
    return () => window.cancelAnimationFrame(frame);
  }, [panelOpen]);

  // Never in the way of typing: beside the field in use, and home while keys are pressed next to it.
  useEffect(() => {
    let timer = 0;
    const inside = (n: EventTarget | null) => n instanceof Node && !!overlay.current?.contains(n);
    const onFocus = (e: FocusEvent) => {
      if (!inside(e.target)) layoutRef.current("glide");
    };
    const onInput = (e: Event) => {
      const el = e.target;
      if (!(el instanceof Element) || inside(el) || !el.matches(EDITABLE)) return;
      if (!typing.current) {
        if (!away.current) return;
        const r = rectOf(el);
        const near: Rect = { x: r.x - 24, y: r.y - 24, w: r.w + 48, h: r.h + 48 };
        const mine = [button.current, cardRef.current].flatMap((n) => (n ? [rectOf(n)] : []));
        if (!mine.some((m) => overlaps(m, near))) return;
        typing.current = true;
        layoutRef.current("glide");
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        typing.current = false;
        layoutRef.current("fly");
      }, TYPING_MS);
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("input", onInput, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("input", onInput, true);
    };
  }, []);

  // A click on Deli is not a click outside an open dialog: it must not close the dialog and lose what was typed.
  // (Radix listens on document; React's listeners sit on the layer and on <body>, so they still run.)
  useEffect(() => {
    const keep = (e: Event) => {
      if (e.target instanceof Node && overlay.current?.contains(e.target)) e.stopPropagation();
    };
    document.body.addEventListener("pointerdown", keep);
    return () => document.body.removeEventListener("pointerdown", keep);
  }, []);

  // Eyes follow the pointer.
  const follows = plan.follow && !home.minimized && face.mood !== "sleepy";
  useEffect(() => {
    if (!follows) return;
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const next = pupilOffset({ x: x.get() + size / 2, y: y.get() + size / 2 }, { x: e.clientX, y: e.clientY });
        setLook((p) => (p.x === next.x && p.y === next.y ? p : next));
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
    };
  }, [follows, size, x, y]);

  useEffect(() => {
    const on = () => setPaused(document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);

  const save = (next: DeliHome) => {
    setHome(next);
    writeDeliHome(storage(), userId, next);
  };

  // ── Press: a click, a drag, or a long press (the menu, for touch) ──
  const pressedAt = useRef(0);
  const pressTimer = useRef(0);
  const endPress = () => window.clearTimeout(pressTimer.current);
  const onPointerDown = (e: React.PointerEvent) => {
    dragged.current = false;
    pressedAt.current = e.timeStamp;
    endPress();
    if (e.pointerType !== "mouse" && !home.minimized) {
      pressTimer.current = window.setTimeout(() => {
        if (!dragged.current) setMenu(true);
      }, LONG_PRESS_MS);
    }
  };
  useEffect(() => () => window.clearTimeout(pressTimer.current), []);
  const onClick = (e: React.MouseEvent) => {
    endPress();
    // detail 0: the keyboard.
    if (e.detail !== 0 && (dragged.current || e.timeStamp - pressedAt.current >= LONG_PRESS_MS)) return;
    if (home.minimized) {
      save({ ...home, minimized: false });
      return;
    }
    playMoment("love");
    ui.toggle();
  };

  const label = home.minimized ? t("assistant.deli.restore") : t("assistant.deli.label");
  // On a phone the panel covers the screen.
  const hidden = phone && (panelOpen || (sheet && !bubble));

  return (
    <div ref={overlay} className="ds-deli-overlay" data-paused={paused ? "" : undefined} hidden={hidden}>
      <div role="status" aria-live="polite">
        {bubble ? (
          <div ref={cardRef} className="ds-deli-card" key={bubbleId}>
            {bubble}
          </div>
        ) : null}
      </div>
      <motion.button
        ref={button}
        type="button"
        className="ds-deli-button"
        style={{ x, y, width: size, height: size }}
        drag
        dragMomentum={false}
        dragElastic={0}
        dragConstraints={overlay}
        onDragStart={() => {
          for (const f of flights.current) f.stop();
          dragging.current = true;
          dragged.current = true;
          endPress();
        }}
        onDragEnd={() => {
          dragging.current = false;
          stayFor.current = bubbleId;
          save({ ...home, ...snapToEdge({ x: x.get(), y: y.get() }, { w: size, h: size }, room()) });
        }}
        onPointerDown={onPointerDown}
        onPointerUp={endPress}
        onPointerCancel={endPress}
        onClick={onClick}
        onContextMenu={(e) => {
          e.preventDefault();
          endPress();
          if (!home.minimized) setMenu(true);
        }}
        aria-label={label}
        title={home.minimized ? label : `${label} (${t("assistant.shortcut")})`}
        aria-expanded={home.minimized ? undefined : panelOpen}
        aria-controls={panelOpen ? ASSISTANT_PANEL_ID : undefined}
        data-assistant-trigger=""
      >
        {home.minimized ? (
          <span className="ds-deli-dot" style={{ ["--deli-tip" as string]: `var(--deli-tip-${face.mood})` }} aria-hidden />
        ) : (
          <motion.span className="ds-deli-inner" style={{ rotate: fly ? tilt : 0 }} data-hop={fly && moment?.kind === "proud" ? "" : undefined}>
            <DeliCharacter mood={face.mood} calm={face.calm} talking={face.talking} look={look} size={size} reducedMotion={reduced} />
          </motion.span>
        )}
      </motion.button>

      {/* Right click, the menu key or a long press: one command, Minimize. */}
      <motion.div className="ds-deli-menu-at" style={{ x, y, width: size }}>
        <Dropdown.Root modal={false} open={menu} onOpenChange={setMenu}>
          <Dropdown.Trigger asChild>
            <span tabIndex={-1} aria-hidden />
          </Dropdown.Trigger>
          <Dropdown.Portal container={portalContainer ?? undefined}>
            <Dropdown.Content
              side="top"
              sideOffset={4}
              collisionPadding={8}
              className="ds-menu ds-deli-menu"
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                button.current?.focus();
              }}
            >
              <Dropdown.Item className="ds-menu-item" onSelect={() => save({ ...home, minimized: true })}>
                <span className="ds-row-menu-icon" aria-hidden>
                  <Minimize2 className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1 truncate">{t("assistant.deli.minimize")}</span>
              </Dropdown.Item>
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      </motion.div>
    </div>
  );
}

export default DeliCompanion;
