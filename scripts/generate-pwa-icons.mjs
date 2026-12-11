/**
 * Draws the DEL ERP app icons from the mark (src/components/brand/delErpMark.ts holds the same bars):
 * - public/icons/icon-192x192.png, icon-512x512.png, icon-maskable-512x512.png, icon.svg
 * - public/apple-touch-icon*.png and public/icons/apple-touch-icon.png
 * - public/favicon.ico, favicon-16x16.png, favicon-32x32.png and src/app/icon.png
 *
 * Run: npm run pwa:icons (the build runs it first)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export const BARS = [[14, 54, 10], [30, 69, 10], [46, 72, 10, true], [62, 68, 10], [78, 50, 10]];
/** Browser tab: drawn 16 px wide, every bar 2 px high with 1 px between, so the edges stay sharp. */
export const FAVICON_BARS = BARS.map(([, width, , accent], i) => [1 + i * 3, width, 2, accent]);
const GROUND = "#04261d";

/**
 * The mark on the dark ground, as SVG.
 * @param {{ bars: (number | boolean)[][], radius: number, scale: number }} shape corner radius and the
 *   mark's share of the tile, both in the 100-unit box
 */
function tile({ bars, radius, scale }) {
  const top = bars[0][0];
  const bottom = bars.at(-1)[0] + bars.at(-1)[2];
  const dx = 50 - 50 * scale;
  const dy = 50 - ((top + bottom) / 2) * scale;
  const rects = bars
    .map(([y, w, h, accent]) => `<rect x="14" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${accent ? "#3b82f6" : "#10b981"}"/>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="${radius}" fill="${GROUND}"/><g transform="translate(${dx} ${dy}) scale(${scale})">${rects}</g></svg>`;
}

const ICON = tile({ bars: BARS, radius: 22, scale: 0.78 });
/** Home screens round the corners themselves. */
const SQUARE = tile({ bars: BARS, radius: 0, scale: 0.78 });
/** Maskable icons may lose everything outside the middle 80 %. */
const MASKABLE = tile({ bars: BARS, radius: 0, scale: 0.72 });
const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="${GROUND}"/>${FAVICON_BARS.map(
  ([y, w, h, accent]) => `<rect x="2" y="${y}" width="${(w / 6).toFixed(2)}" height="${h}" rx="1" fill="${accent ? "#3b82f6" : "#10b981"}"/>`
).join("")}</svg>`;

/** Wrap a PNG buffer in a single-size ICO container (PNG-in-ICO, Vista+). */
function pngToIco(png, size) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header[6] = size;
  header[7] = size;
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, png]);
}

async function main() {
  const { default: sharp } = await import("sharp");
  const write = (file, data) => {
    fs.writeFileSync(path.join(root, file), data);
    console.log("Wrote", file);
  };
  // 16 and 32 px come straight from the vector: scaling down would blur the bars.
  const png = (svg, size) => sharp(Buffer.from(svg.replace("<svg ", `<svg width="${size}" height="${size}" `))).resize(size, size).png().toBuffer();

  write("public/icons/icon.svg", `${ICON}\n`);
  for (const [file, svg, size] of [
    ["public/icons/icon-192x192.png", ICON, 192],
    ["public/icons/icon-512x512.png", ICON, 512],
    ["public/icons/icon-maskable-512x512.png", MASKABLE, 512],
    ["public/icons/apple-touch-icon.png", SQUARE, 180],
    ["public/apple-touch-icon.png", SQUARE, 180],
    ["public/apple-touch-icon-precomposed.png", SQUARE, 180],
    ["public/apple-touch-icon-192.png", SQUARE, 192],
    ["public/favicon-16x16.png", FAVICON, 16],
    ["public/favicon-32x32.png", FAVICON, 32],
    ["src/app/icon.png", FAVICON, 32],
  ]) {
    write(file, await png(svg, size));
  }
  write("public/favicon.ico", pngToIco(await png(FAVICON, 32), 32));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
