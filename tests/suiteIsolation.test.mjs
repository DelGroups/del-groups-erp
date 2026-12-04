// TEST-1: the SQL test suite leaves the schema as it found it. A test that runs an older migration again must
// do it inside a transaction it rolls back; CI also compares the schema after the suite with the built one
// (scripts/db/schema-unchanged.sh). This checks both rules statically, without a database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

// Every "\ir ../migrations/..." of a SQL test, with how the transaction around it ends ("rollback", "commit",
// or null when it is outside any transaction, so autocommitted).
function migrationReruns(sql) {
  const lines = sql.split("\n");
  const out = [];
  let open = null; // index of the open "begin;" line
  let pending = [];
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim().toLowerCase();
    if (line === "begin;") {
      open = i;
      pending = [];
    } else if ((line === "rollback;" || line === "commit;") && open !== null) {
      for (const p of pending) out.push({ ...p, end: line.slice(0, -1) });
      open = null;
      pending = [];
    } else if (/^\\ir \.\.\/migrations\//.test(raw.trim())) {
      const r = { line: i + 1, migration: raw.trim().slice(4) };
      if (open === null) out.push({ ...r, end: null });
      else pending.push(r);
    }
  }
  for (const p of pending) out.push({ ...p, end: null }); // never closed: committed when psql exits
  return out;
}

test("no SQL test keeps a re-run of a migration: every re-run sits in a transaction that is rolled back", () => {
  const dir = new URL("../supabase/tests/", import.meta.url);
  const kept = [];
  let reruns = 0;
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql"))) {
    for (const r of migrationReruns(read(`supabase/tests/${f}`))) {
      reruns += 1;
      if (r.end !== "rollback") kept.push(`${f}:${r.line} ${r.migration} (${r.end ?? "autocommit"})`);
    }
  }
  assert.ok(reruns >= 10, `expected the suite's re-runs, found ${reruns}`);
  assert.deepEqual(kept, []);
});

test("the scanner tells a rolled-back re-run from a kept one", () => {
  const ir = "\\ir ../migrations/x.sql";
  assert.deepEqual(migrationReruns(`begin;\n${ir}\nrollback;`).map((r) => r.end), ["rollback"]);
  assert.deepEqual(migrationReruns(`${ir}\n`).map((r) => r.end), [null]);
  assert.deepEqual(migrationReruns(`begin;\n${ir}\ncommit;`).map((r) => r.end), ["commit"]);
  assert.deepEqual(migrationReruns(`begin;\n${ir}\n`).map((r) => r.end), [null]);
  // A plpgsql "begin" (no semicolon) is not a transaction.
  assert.deepEqual(migrationReruns(`do $$\nbegin\nend $$;\n${ir}\n`).map((r) => r.end), [null]);
});

test("CI saves the schema after the build and checks it after the last SQL test", () => {
  const ci = read(".github/workflows/db-baseline.yml");
  const save = ci.indexOf('scripts/db/schema-unchanged.sh save "$RUNNER_TEMP/schema-built.txt"');
  const check = ci.indexOf('scripts/db/schema-unchanged.sh check "$RUNNER_TEMP/schema-built.txt"');
  const build = ci.indexOf("run: scripts/db/build-fresh.sh --plain-postgres\n");
  const firstTest = ci.indexOf("supabase/tests/");
  const lastTest = ci.lastIndexOf("supabase/tests/");
  assert.ok(build > 0 && save > build && save < firstTest, "fingerprint right after the full build, before any test");
  assert.ok(check > lastTest, "checked after the last SQL test");
  const sh = read("scripts/db/schema-unchanged.sh");
  assert.match(sh, /schema-fingerprint\.sql/);
  assert.match(sh, /exit 1/);
  const fp = read("scripts/db/schema-fingerprint.sql");
  for (const kind of ["'function'", "'view'", "'trigger'", "'policy'", "'default'", "'grants'"]) assert.ok(fp.includes(kind), kind);
  assert.doesNotMatch(fp, /\b(insert|update|delete|alter|create|drop)\b/i, "the fingerprint only reads");
});
