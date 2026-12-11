"use client";

import { useEffect, useRef } from "react";
import styles from "./AuthScene.module.css";

const LINE = 26;
const ROWS = 40;
/** With "reduce motion" on, this moment (ms) is drawn once. */
const STILL_AT = 4000;

interface Column {
  x: number;
  offset: number;
  speed: number;
  rows: string[];
}

/** Made-up document numbers and amounts, the same ones on every visit. */
function makeColumns(width: number): Column[] {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const number = () => String(1 + Math.floor(random() * 900)).padStart(5, "0");
  const row = () => {
    const kind = random();
    if (kind < 0.33) return `SS-2026-${number()}`;
    if (kind < 0.6) return `${(random() * 4000).toFixed(2).replace(".", ",")} ₼`;
    if (kind < 0.8) return `JE-2026-${number()}`;
    return ["USD 1,7000", "EUR 1,8412", "EDV 18%", "Σ 0,00"][Math.floor(random() * 4)];
  };
  const step = width < 560 ? 130 : 180;
  return Array.from({ length: Math.ceil(width / step) + 1 }, (_, i) => ({
    x: i * step + 10,
    offset: random() * 400,
    speed: 0.18 + random() * 0.25,
    rows: Array.from({ length: ROWS }, row),
  }));
}

/** Behind the sign-in form: columns of ledger lines drift up, and now and then one lights up. */
export function LedgerStream() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let width = 0;
    let height = 0;
    let columns: Column[] = [];
    let request = 0;
    let elapsed = 0;
    let last = 0;

    const paint = (t: number) => {
      ctx.clearRect(0, 0, width, height);
      ctx.font = '13px "JetBrains Mono", ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace';
      ctx.textBaseline = "top";
      columns.forEach((column, index) => {
        const run = t * column.speed * 0.06 + column.offset;
        const first = Math.floor(run / LINE);
        for (let r = 0; r < Math.ceil(height / LINE) + 2; r += 1) {
          const y = height - r * LINE + (LINE - (run % LINE)) - LINE;
          const at = (first + r) % ROWS;
          const fade = Math.max(0, Math.min(1, y / (height * 0.35)));
          const lit = (at * 7 + index * 3 + Math.floor(t / 1400)) % 23 === 0;
          const text = column.rows[at];
          if (lit) {
            ctx.fillStyle = `rgba(16,185,129,${0.14 * fade})`;
            ctx.fillRect(column.x - 6, y - 5, ctx.measureText(text).width + 12, 22);
          }
          ctx.fillStyle = lit ? `rgba(110,231,183,${0.95 * fade})` : `rgba(160,210,195,${0.1 * fade})`;
          ctx.fillText(text, column.x, y);
        }
      });
    };

    const frame = (now: number) => {
      elapsed += last ? Math.min(100, now - last) : 0;
      last = now;
      paint(elapsed);
      request = requestAnimationFrame(frame);
    };
    const run = () => {
      cancelAnimationFrame(request);
      last = 0;
      if (reduced.matches) paint(STILL_AT);
      else if (!document.hidden) request = requestAnimationFrame(frame);
    };

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const nextWidth = canvas.clientWidth;
      if (nextWidth !== width) columns = makeColumns(nextWidth);
      width = nextWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      paint(reduced.matches ? STILL_AT : elapsed);
    };

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    run();
    document.addEventListener("visibilitychange", run);
    reduced.addEventListener("change", run);
    return () => {
      cancelAnimationFrame(request);
      observer.disconnect();
      document.removeEventListener("visibilitychange", run);
      reduced.removeEventListener("change", run);
    };
  }, []);

  return <canvas ref={ref} aria-hidden className={styles.canvas} />;
}
