import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const files = readdirSync("src", { recursive: true }).map((f) => `src/${String(f).replaceAll("\\", "/")}`);
const read = (pattern) => files.filter((f) => pattern.test(f)).map((f) => [f, readFileSync(f, "utf8")]);

test("no field uses the removed input-field class (it has no border: use app-input)", () => {
  const css = read(/\.css$/).map(([, text]) => text).join("\n");
  assert.match(css, /^\.app-input \{[^}]*border: 1px solid/m);
  for (const name of ["input-field", "app-input"]) {
    if (new RegExp(`\\.${name}(?![\\w-])`).test(css)) continue;
    const users = read(/\.tsx?$/).filter(([, text]) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text)).map(([f]) => f);
    assert.deepEqual(users, [], `${name} is used but no stylesheet defines it`);
  }
});
