"use client";

import React, { useEffect, useId, useState } from "react";
import { useReducedMotion } from "motion/react";
import { nextBlinkDelayMs } from "@/lib/assistant/ui/avatar";
import { DELI_SHEET, deliMotion, type DeliMood, type Point } from "@/lib/assistant/ui/deli";

export interface DeliCharacterProps {
  mood: DeliMood;
  /** Pupils, towards the pointer. */
  look?: Point;
  size?: number;
  /** Hello without waving: the resting pose. */
  calm?: boolean;
  /** The mouth moves while a reply streams. */
  talking?: boolean;
  /** Force reduced motion (the review page shows both); otherwise the OS setting decides. */
  reducedMotion?: boolean;
}

const MOUTHS = {
  smile: "M88 127 Q100 139 112 127",
  wavy: "M86 133 Q93 126 100 133 Q107 140 114 133",
  flat: "M93 131 Q100 135 107 131",
  cat: "M86 127 Q93 135 100 127 Q107 135 114 127",
} as const;

/**
 * Deli (DELI-1): a small round sprout, drawn in SVG only. Colours are the --deli-* tokens of
 * src/design-system/deli.css, which also holds the motion. Always decorative: the button around it has the name.
 */
export function DeliCharacter({ mood, look, size = 96, calm = false, talking = false, reducedMotion }: DeliCharacterProps) {
  const osReduced = useReducedMotion();
  const motion = deliMotion(reducedMotion ?? osReduced ?? false);
  const m = DELI_SHEET[mood];
  const uid = `dl${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const url = (k: string) => `url(#${uid}${k})`;
  const [blinking, setBlinking] = useState(false);
  const blinks = motion.loops && m.eyes === "round";

  useEffect(() => {
    if (!blinks) return;
    let open: number | undefined;
    let next: number | undefined;
    const schedule = () => {
      next = window.setTimeout(() => {
        if (!document.hidden) setBlinking(true);
        open = window.setTimeout(() => {
          setBlinking(false);
          schedule();
        }, 140);
      }, nextBlinkDelayMs());
    };
    schedule();
    return () => {
      window.clearTimeout(next);
      window.clearTimeout(open);
      setBlinking(false);
    };
  }, [blinks]);

  const gaze = m.gaze ?? (motion.follow && m.eyes === "round" ? look : undefined) ?? { x: 0, y: 0 };
  const waving = m.wave && !calm;
  const armRight = m.wave && calm ? -10 : m.armR;
  const arm = (side: "l" | "r") => (
    <g className="ds-deli-arm" style={{ transform: `rotate(${side === "l" ? m.armL : armRight}deg)`, transformOrigin: side === "l" ? "44px 112px" : "156px 112px" }}>
      <ellipse className={side === "r" && waving ? "ds-deli-wave" : undefined} cx={side === "l" ? 38 : 162} cy="126" rx="11" ry="18" fill={url("limb")} />
    </g>
  );
  const eye = (cx: number) => (
    <>
      <ellipse cx={cx} cy="104" rx="12" ry={m.eyeRy} fill={url("eye")} />
      <circle cx={cx + 4} cy="97" r="4.5" className="ds-deli-white" />
      <circle cx={cx - 4} cy="110" r="2.2" className="ds-deli-white" opacity="0.85" />
    </>
  );
  const openMouth = (
    <>
      <path d="M84 124 Q100 150 116 124 Z" className="ds-deli-mouth" />
      <ellipse cx="100" cy="137" rx="8" ry="4.5" className="ds-deli-tongue" />
    </>
  );
  const stop = (offset: number, token: string, opacity?: number) => <stop offset={offset} style={{ stopColor: `var(--deli-${token})`, stopOpacity: opacity }} />;

  return (
    <svg
      viewBox="0 0 200 200"
      width={size}
      height={size}
      className="ds-deli"
      style={{ ["--deli-tip" as string]: `var(--deli-tip-${mood})` }}
      data-mood={mood}
      data-motion={motion.loops ? "" : undefined}
      data-blink={blinking && blinks ? "" : undefined}
      data-talking={talking ? "" : undefined}
      aria-hidden
      focusable={false}
    >
      <defs>
        <radialGradient id={`${uid}body`} cx="36%" cy="26%" r="80%">
          {stop(0, "body-light")}
          {stop(0.48, "body")}
          {stop(1, "body-dark")}
        </radialGradient>
        <radialGradient id={`${uid}limb`} cx="35%" cy="25%" r="85%">
          {stop(0, "limb-light")}
          {stop(1, "limb")}
        </radialGradient>
        <radialGradient id={`${uid}eye`} cx="50%" cy="72%" r="75%">
          {stop(0, "eye-light")}
          {stop(0.75, "eye")}
        </radialGradient>
        <radialGradient id={`${uid}glow`}>
          {stop(0, "tip", 0.75)}
          {stop(1, "tip", 0)}
        </radialGradient>
        <radialGradient id={`${uid}cheek`}>
          {stop(0, "cheek", 0.95)}
          {stop(1, "cheek", 0)}
        </radialGradient>
        <radialGradient id={`${uid}floor`}>
          {stop(0, "floor", 0.5)}
          {stop(1, "floor", 0)}
        </radialGradient>
        <radialGradient id={`${uid}shine`}>
          {stop(0, "shine", 0.85)}
          {stop(1, "shine", 0)}
        </radialGradient>
        <linearGradient id={`${uid}rim`} x1="0" y1="0" x2="1" y2="1">
          {stop(0.6, "rim", 0)}
          {stop(1, "rim", 0.8)}
        </linearGradient>
        <linearGradient id={`${uid}leaf`} x1="0" y1="0" x2="1" y2="1">
          {stop(0, "limb-light")}
          {stop(1, "limb")}
        </linearGradient>
      </defs>

      <ellipse className="ds-deli-floor" data-body={m.body} cx="100" cy="188" rx="48" ry="8" fill={url("floor")} />

      <g className="ds-deli-body" data-body={m.body}>
        {m.armsFront ? null : arm("l")}
        {m.armsFront ? null : arm("r")}
        <ellipse cx="80" cy="172" rx="15" ry="8" fill={url("limb")} />
        <ellipse cx="120" cy="172" rx="15" ry="8" fill={url("limb")} />
        <path d="M100 58 C 100 42, 98 34, 100 26" className="ds-deli-stem" />
        <path d="M100 38 C 110 24, 126 24, 131 29 C 122 42, 109 44, 100 38 Z" fill={url("leaf")} />
        <circle className="ds-deli-glow" cx="100" cy="22" r="17" fill={url("glow")} />
        <circle cx="100" cy="22" r="7" className="ds-deli-tip" />
        <circle cx="98" cy="19.5" r="2" className="ds-deli-white" opacity="0.9" />

        <ellipse cx="100" cy="112" rx="66" ry="60" fill={url("body")} />
        <ellipse cx="100" cy="112" rx="64.5" ry="58.5" fill="none" stroke={url("rim")} strokeWidth="3" />
        <ellipse cx="74" cy="78" rx="27" ry="15" fill={url("shine")} transform="rotate(-24 74 78)" />
        <ellipse cx="62" cy="76" rx="5" ry="3" className="ds-deli-white" opacity="0.85" transform="rotate(-32 62 76)" />

        <g className="ds-deli-fade" style={{ opacity: m.cheek }}>
          <ellipse cx="55" cy="126" rx="15" ry="10" fill={url("cheek")} />
          <ellipse cx="145" cy="126" rx="15" ry="10" fill={url("cheek")} />
        </g>

        {m.eyes === "round" ? (
          <g className="ds-deli-gaze" style={{ transform: `translate(${gaze.x}px, ${gaze.y}px)` }}>
            <g className="ds-deli-lids">
              {eye(76)}
              {eye(124)}
            </g>
          </g>
        ) : m.eyes === "hearts" ? (
          <g className="ds-deli-hearts">
            <path className="ds-deli-heart" d="M76 116 C 58 103, 65 89, 76 98 C 87 89, 94 103, 76 116 Z" />
            <path className="ds-deli-heart" d="M124 116 C 106 103, 113 89, 124 98 C 135 89, 142 103, 124 116 Z" />
          </g>
        ) : (
          <g className="ds-deli-line" strokeWidth={m.eyes === "arcs" ? 5 : 4}>
            <path d={m.eyes === "arcs" ? "M64 106 Q76 92 88 106" : "M64 104 Q76 112 88 104"} />
            <path d={m.eyes === "arcs" ? "M112 106 Q124 92 136 106" : "M112 104 Q124 112 136 104"} />
          </g>
        )}
        {m.brows === "worried" ? <path className="ds-deli-line" strokeWidth="4" d="M62 84 L86 77 M138 84 L114 77" /> : null}
        {m.brows === "raised" ? <path className="ds-deli-line" strokeWidth="4" d="M112 78 Q124 70 138 76" /> : null}

        {talking ? (
          <>
            <g className="ds-deli-talk-a">{openMouth}</g>
            <path className="ds-deli-line ds-deli-talk-b" strokeWidth="4" d={MOUTHS.smile} />
          </>
        ) : m.mouth === "open" ? (
          openMouth
        ) : m.mouth === "oh" ? (
          <ellipse cx="100" cy="132" rx="7" ry="9" className="ds-deli-mouth" />
        ) : (
          <path className="ds-deli-line" strokeWidth="4" d={MOUTHS[m.mouth]} />
        )}
        {m.armsFront ? arm("l") : null}
        {m.armsFront ? arm("r") : null}
      </g>

      {m.effect === "zzz" ? (
        <g className="ds-deli-letter ds-deli-zzz">
          <text className="ds-deli-float" x="142" y="56" fontSize="16">z</text>
          <text className="ds-deli-float" x="156" y="40" fontSize="20">z</text>
          <text className="ds-deli-float" x="170" y="22" fontSize="26">Z</text>
        </g>
      ) : m.effect === "hearts" ? (
        <g className="ds-deli-hearts">
          <path className="ds-deli-up" d="M36 60 C 26 52, 30 44, 36 49 C 42 44, 46 52, 36 60 Z" />
          <path className="ds-deli-up" d="M164 54 C 152 45, 157 36, 164 42 C 171 36, 176 45, 164 54 Z" />
          <path className="ds-deli-up" d="M176 88 C 169 83, 172 78, 176 81 C 180 78, 183 83, 176 88 Z" />
        </g>
      ) : m.effect === "sparkles" ? (
        <g className="ds-deli-sparkles">
          <path className="ds-deli-twinkle" d="M30 54 L34 64 L44 68 L34 72 L30 82 L26 72 L16 68 L26 64 Z" />
          <path className="ds-deli-twinkle" d="M166 42 L169 50 L177 53 L169 56 L166 64 L163 56 L155 53 L163 50 Z" />
          <path className="ds-deli-twinkle" d="M184 94 L186 100 L192 102 L186 104 L184 110 L182 104 L176 102 L182 100 Z" />
        </g>
      ) : m.effect === "question" ? (
        <text className="ds-deli-letter ds-deli-question" x="146" y="56" fontSize="38">?</text>
      ) : m.effect === "exclaim" ? (
        <text className="ds-deli-letter ds-deli-exclaim" x="152" y="52" fontSize="42">!</text>
      ) : m.effect === "sweat" ? (
        <path className="ds-deli-sweat" d="M160 66 C 155 75, 153 80, 160 85 C 167 80, 165 75, 160 66 Z" />
      ) : null}
    </svg>
  );
}

export default DeliCharacter;
