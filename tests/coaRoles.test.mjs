// COA-1: ledger account roles (supabase/migrations/20261209100000_coa_structure_roles.sql).
// The database side is tested by supabase/tests/coa_roles.sql. These checks are static:
// - the GlRole list in src/lib/accounting/roles.ts equals the roles the migration seeds;
// - every quoted 4-digit account code in the latest SQL function definitions has a role, so COA-2
//   can move each posting function onto roles without a gap;
// - the AZ-NAS block in the migration is what scripts/db/generate-coa-template.py makes from the CSVs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { GL_ROLES } from "../src/lib/accounting/roles.ts";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");
const migration = read("supabase/migrations/20261209100000_coa_structure_roles.sql");

function seededRoles() {
  const seed = migration.match(/INSERT INTO public\.gl_account_roles[\s\S]*?FROM \(VALUES([\s\S]*?)\) AS s\(/);
  assert.ok(seed, "role seed found in the migration");
  return [...seed[1].matchAll(/\('([a-z_]+)',\s*'(\d{4})'/g)].map((m) => ({ role: m[1], code: m[2] }));
}

// The function bodies the schema ends up with: baseline, module install scripts, then the
// migrations newer than the baseline (the order scripts/db/build-fresh.sh applies them in).
function latestFunctionBodies() {
  const version = read("supabase/baseline/VERSION").trim();
  const list = (dir, pattern) => readdirSync(new URL(dir, root)).filter((f) => pattern.test(f)).sort();
  const files = [
    ...list("supabase/baseline/", /^\d\d_.*\.sql$/).map((f) => `supabase/baseline/${f}`),
    ...read("supabase/modules/ORDER")
      .split("\n")
      .map((line) => line.replace(/#.*/, "").trim())
      .filter(Boolean)
      .map((m) => `supabase/modules/${m}/install.sql`),
    ...list("supabase/migrations/", /^\d{14}_[a-z0-9_]+\.sql$/)
      .filter((f) => f.slice(0, 14) > version)
      .map((f) => `supabase/migrations/${f}`),
  ];
  const create =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:"?public"?\.)?"?([a-z_0-9]+)"?\s*\(([\s\S]*?)\)\s*RETURNS[\s\S]*?AS\s+(\$[a-z_]*\$)([\s\S]*?)\3/gi;
  const drop = /DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?(?:"?public"?\.)?"?([a-z_0-9]+)"?\s*\(([^)]*)\)/gi;
  const argTypes = (args) =>
    args
      .replace(/\bDEFAULT\b[^,]*/gi, "")
      .split(",")
      .map((a) => a.trim().split(/\s+/).pop()?.toLowerCase() ?? "")
      .join(",");
  const bodies = new Map();
  for (const file of files) {
    const sql = read(file);
    const events = [
      ...[...sql.matchAll(create)].map((m) => ({ at: m.index, key: `${m[1].toLowerCase()}(${argTypes(m[2])})`, body: m[4] })),
      ...[...sql.matchAll(drop)].map((m) => ({ at: m.index, key: `${m[1].toLowerCase()}(${argTypes(m[2])})`, body: null })),
    ].sort((a, b) => a.at - b.at);
    for (const e of events) {
      if (e.body === null) bodies.delete(e.key);
      else bodies.set(e.key, e.body);
    }
  }
  return bodies;
}

test("the GlRole list equals the roles the migration seeds", () => {
  const seeded = seededRoles();
  assert.equal(seeded.length, 25);
  assert.deepEqual([...GL_ROLES].sort(), seeded.map((s) => s.role).sort());
  assert.equal(new Set(seeded.map((s) => s.code)).size, seeded.length, "one role per account code");
});

test("every account code the SQL functions post to has a role", () => {
  const seededCodes = new Set(seededRoles().map((s) => s.code));
  const used = new Map();
  for (const [fn, body] of latestFunctionBodies()) {
    for (const m of body.replace(/--[^\n]*/g, "").matchAll(/'(\d{4})'/g)) {
      used.set(m[1], [...(used.get(m[1]) ?? []), fn]);
    }
  }
  assert.ok(used.size >= 20, `found ${used.size} codes`);
  for (const [code, fns] of used) {
    assert.ok(seededCodes.has(code), `${code} (used by ${[...new Set(fns)].join(", ")}) has no role`);
  }
});

test("the AZ-NAS block matches the CSVs", () => {
  const chart = read("docs/generalization/az-nas-chart.csv").trim().split("\n").slice(1);
  assert.equal(chart.length, 198);
  const rows = [...migration.matchAll(/^ {2}\('AZ-NAS', '(\d+)', (NULL|'\d+'), (\d), (true|false),/gm)];
  assert.equal(rows.length, 198);
  assert.equal(rows.filter((r) => r[4] === "false").length, 144);
  const codes = rows.map((r) => r[1]);
  assert.deepEqual(codes, chart.map((line) => line.split(",")[0]));
  for (const r of rows) {
    if (r[2] !== "NULL") assert.ok(codes.includes(r[2].slice(1, -1)), `${r[1]} has parent ${r[2]}`);
  }
  for (const code of ["221", "223", "211", "531", "601", "701", "241", "521", "533"]) {
    assert.ok(rows.some((r) => r[1] === code && r[4] === "false"), `${code} is a posting account`);
  }
});
