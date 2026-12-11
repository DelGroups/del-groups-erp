// Pictures of the auth emails in every language: docs/email-templates/preview/<template>.<locale>.png
//   node scripts/email-previews.mjs
// Needs Edge or Chrome (PREVIEW_BROWSER=path to another one).
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderGoTemplate } from "./goTemplate.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = join(root, "docs", "email-templates");
const browser = [
  process.env.PREVIEW_BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => path && existsSync(path));
if (!browser) throw new Error("no Edge or Chrome found; set PREVIEW_BROWSER");

const work = mkdtempSync(join(tmpdir(), "email-preview-"));
const logo = pathToFileURL(join(root, "public", "email", "logo.png")).href;
try {
  for (const [template, page] of [["reset-password", "update-password"], ["invite-user", "auth/set-password"]]) {
    for (const locale of ["az", "en", "ru"]) {
      const html = renderGoTemplate(readFileSync(join(dir, `${template}.html`), "utf8"), {
        Data: { locale },
        RedirectTo: `https://erp.del-groups.com/${page}`,
        TokenHash: "0000000000000000000000000000000000000000000000000000000000",
      }).replaceAll("https://erp.del-groups.com/email/logo.png", logo);
      const file = join(work, `${template}.${locale}.html`);
      writeFileSync(file, html);
      const picture = join(dir, "preview", `${template}.${locale}.png`);
      rmSync(picture, { force: true });
      execFileSync(browser, [
        "--headless", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=2",
        // Its own profile: a browser still closing would otherwise swallow the next start.
        `--user-data-dir=${join(work, `profile-${template}-${locale}`)}`, "--window-size=680,700",
        `--screenshot=${picture}`, pathToFileURL(file).href,
      ], { stdio: "ignore" });
      // On Windows the command can return before the picture is written.
      for (let i = 0; i < 60 && !existsSync(picture); i += 1) await sleep(500);
      if (!existsSync(picture)) throw new Error(`no picture: ${picture}`);
      console.log(`${template}.${locale}.png`);
    }
  }
} finally {
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch {
    // The browser can still hold its profile folder for a moment; it is only a temp folder.
  }
}
