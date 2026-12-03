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
  // Function key: name + number of input arguments (OUT arguments are not part of the signature).
  // Arguments are split on top-level commas, so types like numeric(14,2) and defaults are handled.
  const inputArgs = (sql, open) => {
    let depth = 0;
    let i = open;
    let part = "";
    const parts = [];
    for (; i < sql.length; i++) {
      const ch = sql[i];
      if (ch === "(") {
        depth++;
        if (depth === 1) continue;
      } else if (ch === ")") {
        depth--;
        if (depth === 0) break;
      } else if (ch === "," && depth === 1) {
        parts.push(part);
        part = "";
        continue;
      }
      part += ch;
    }
    parts.push(part);
    const n = parts.map((p) => p.trim()).filter((p) => p && !/^OUT\s/i.test(p)).length;
    return { n, end: i + 1 };
  };
  const head = /(CREATE\s+(?:OR\s+REPLACE\s+)?|DROP\s+)FUNCTION\s+(?:IF\s+EXISTS\s+)?(?:"?public"?\.)?"?([a-z_0-9]+)"?\s*\(/gi;
  const bodies = new Map();
  for (const file of files) {
    const sql = read(file);
    for (const m of sql.matchAll(head)) {
      const { n, end } = inputArgs(sql, m.index + m[0].length - 1);
      const key = `${m[2].toLowerCase()}/${n}`;
      if (/^DROP/i.test(m[1])) {
        bodies.delete(key);
        continue;
      }
      // The body: the first dollar-quoted block after the argument list.
      const tag = /\bAS\s+(\$[a-z_]*\$)/gi;
      tag.lastIndex = end;
      const t = tag.exec(sql);
      if (!t) continue;
      const start = t.index + t[0].length;
      const stop = sql.indexOf(t[1], start);
      bodies.set(key, sql.slice(start, stop));
    }
  }
  return bodies;
}

test("COA-1 seeds 25 roles, one per old account code", () => {
  const seeded = seededRoles();
  assert.equal(seeded.length, 25);
  assert.equal(new Set(seeded.map((s) => s.code)).size, seeded.length, "one role per account code");
});

// COA-3 adds roles on national accounts for later work (payroll, VAT, dividends, advances, close).
const national = read("supabase/migrations/20261211100000_coa_national_chart.sql");
function reservedRoles() {
  const seed = national.match(/INSERT INTO public\.gl_account_roles[\s\S]*?FROM \(VALUES([\s\S]*?)\) AS s\(/);
  assert.ok(seed, "COA-3 role seed found");
  return [...seed[1].matchAll(/\('([a-z_]+)',\s*'(\d{3}\.\d{2})'/g)].map((m) => ({ role: m[1], code: m[2] }));
}

test("COA-3 adds 14 roles on national accounts, and the GlRole list has them", () => {
  const reserved = reservedRoles();
  assert.equal(reserved.length, 14);
});

// COA-5 adds the founder roles (unpaid capital, goods taken by a founder, prior years' retained earnings).
const founder = read("supabase/migrations/20261212100000_founder_1c_model.sql");
function founderRoles() {
  const seed = founder.match(/INSERT INTO public\.gl_account_roles[\s\S]*?FROM \(VALUES([\s\S]*?)\) AS v\(/);
  assert.ok(seed, "COA-5 role seed found");
  return [...seed[1].matchAll(/\('([a-z_]+)',\s*'(\d{3}\.\d{2})'/g)].map((m) => ({ role: m[1], code: m[2] }));
}

test("COA-5 adds 3 founder roles, and the GlRole list has every seeded role", () => {
  assert.deepEqual(founderRoles(), [
    { role: "owner_capital_unpaid", code: "302.01" },
    { role: "owner_receivable", code: "211.02" },
    { role: "retained_earnings_prior", code: "343.01" },
  ]);
  assert.deepEqual([...GL_ROLES].sort(), [...seededRoles(), ...reservedRoles(), ...founderRoles()].map((s) => s.role).sort());
});

const SEEDED_CODES = () => seededRoles().map((s) => s.code);
const quotedCodes = (text, codes) =>
  [...text.matchAll(new RegExp(`['"\`](${codes.join("|")})['"\`]`, "g"))].map((m) => m[1]);

// COA-2 (supabase/migrations/20261210100000_coa_roles_wiring.sql): no function and no app file names an
// account by its code any more; they ask for a role. This keeps new hard-coded codes out.
test("no SQL function hard-codes an account code (COA-2)", () => {
  const codes = SEEDED_CODES();
  const offenders = [];
  for (const [fn, body] of latestFunctionBodies()) {
    const found = quotedCodes(body.replace(/--[^\n]*/g, ""), codes);
    if (found.length) offenders.push(`${fn}: ${[...new Set(found)].join(", ")}`);
  }
  assert.deepEqual(offenders, [], "use public.gl_account_code_for_role('<role>') or gl_account_for_role('<role>')");
});

test("no app file hard-codes an account code (COA-2)", () => {
  const codes = SEEDED_CODES();
  const files = (dir) =>
    readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(`${dir}${e.name}/`) : /\.(ts|tsx)$/.test(e.name) ? [`${dir}${e.name}`] : []
    );
  const offenders = [];
  for (const path of files("src/")) {
    if (/supabase\.generated\.ts$|database\.types\.ts$/.test(path)) continue;
    const source = read(path).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    const found = quotedCodes(source, codes);
    if (found.length) offenders.push(`${path}: ${[...new Set(found)].join(", ")}`);
  }
  assert.deepEqual(offenders, [], "use a GlRole (src/lib/accounting/roles.ts) instead of an account code");
});

test("every role the SQL functions and the app ask for is seeded", () => {
  const seeded = new Set(seededRoles().map((s) => s.role));
  const used = new Map();
  const note = (role, where) => used.set(role, [...(used.get(role) ?? []), where]);
  for (const [fn, body] of latestFunctionBodies()) {
    for (const m of body.matchAll(/gl_account_(?:code_)?for_role\('([a-z_]+)'\)/g)) note(m[1], fn);
  }
  // 35 functions (COA-2) ask for these roles; every seeded role is used by at least one of them.
  assert.ok(used.size >= 20, `found ${used.size} roles`);
  const reserved = new Set([...reservedRoles(), ...founderRoles()].map((s) => s.role));
  for (const [role, fns] of used) assert.ok(seeded.has(role) || reserved.has(role), `${role} (used by ${[...new Set(fns)].join(", ")}) is not seeded`);
  for (const role of reserved) assert.ok(!seeded.has(role), `${role} is seeded twice`);
  for (const role of used.keys()) if (reserved.has(role)) seeded.add(role);
  for (const role of seeded) assert.ok(used.has(role), `${role} is seeded but no function uses it`);
  const wiring = read("supabase/migrations/20261210100000_coa_roles_wiring.sql");
  assert.equal([...wiring.matchAll(/^CREATE OR REPLACE FUNCTION /gm)].length, 35);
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
