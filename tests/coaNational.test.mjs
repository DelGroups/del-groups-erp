// COA-3: the live chart moves to the national chart (supabase/migrations/20261211100000_coa_national_chart.sql).
// The database side is tested by supabase/tests/coa_national.sql; these checks are static, plus the
// trial balance subtotal lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { trialBalanceDisplayRows } from "../src/lib/reports/trialBalance.ts";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");
const migration = read("supabase/migrations/20261211100000_coa_national_chart.sql");

// Del's decision (2026-12-03), docs/prompts/cleanup-2026-12-03/COA-3-recode-to-national-chart.md section 1.
const MAPPING = {
  1000: "221.00", 1100: "221.00", 1200: "211.01", 1300: "205.01", 1350: "202.01", 1360: "205.02",
  1410: "241.01", 2100: "531.01", 2150: "538.01", 2400: "244.01", 2500: "504.01", 3000: "301.01",
  3100: "217.01", 3900: "343.01", 4000: "601.01", 4100: "601.01", 4950: "611.01", 4960: "611.02",
  4990: "611.01", 5000: "701.01", 5100: "701.01", 6000: "721.01", 6100: "721.01", 6190: "731.01",
  6250: "731.02", 6260: "731.03",
};

test("the mapping table seed is exactly Del's mapping", () => {
  const seed = migration.match(/INSERT INTO public\.coa_migration_map \(old_code, new_code, new_name_az, reason\) VALUES([\s\S]*?)ON CONFLICT/);
  assert.ok(seed, "map seed found");
  const rows = Object.fromEntries([...seed[1].matchAll(/\('(\d{4})', '(\d{3}\.\d{2})'/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(rows, Object.fromEntries(Object.entries(MAPPING).map(([k, v]) => [String(k), v])));
});

test("the move runs as one statement and checks the trial balance before it is kept", () => {
  assert.match(migration, /\nSELECT public\._coa_national_apply\(\);\n$/);
  assert.match(migration, /RAISE EXCEPTION 'COA-3: the trial balance changed/);
  assert.match(migration, /diff numeric GENERATED ALWAYS AS/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\._coa_national_apply\(\) FROM PUBLIC, anon, authenticated;/);
  // The remap is admin only and keeps closed periods closed.
  const remap = migration.slice(migration.indexOf("CREATE OR REPLACE FUNCTION public.coa_remap_account"));
  assert.match(remap, /IF NOT public\.user_is_admin\(\) THEN/);
  assert.match(remap, /is_accounting_period_closed/);
  assert.match(remap, /INSERT INTO public\.audit_logs/);
});

test("the rollback script is one statement, outside the migrations", () => {
  const rollback = read("supabase/scripts/coa3_rollback.sql");
  const code = rollback.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").trim();
  assert.match(code, /^DO \$rollback\$[\s\S]*\$rollback\$;$/);
  assert.match(code, /coa_migration_line_moves/);
  assert.match(code, /RAISE EXCEPTION 'COA-3 rollback: the trial balance differs/);
});

test("CI runs the COA-3 checks before any check leaves journal lines; the preflight knows the migration", () => {
  const ci = read(".github/workflows/db-baseline.yml");
  const at = ci.indexOf("supabase/tests/coa_national.sql");
  assert.ok(at > 0, "coa_national.sql runs in CI");
  assert.ok(at < ci.indexOf("supabase/tests/tenant_limits.sql"), "before the checks that commit");
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261211100000_coa_national_chart/);
});

test("the OSV old-code column is translated", () => {
  for (const [lang, text] of [["az", "Köhnə kod"], ["en", "Old code"], ["ru", "Старый код"]]) {
    assert.match(read(`src/i18n/messages/${lang}.ts`), new RegExp(`colLegacyCode: "${text}"`));
  }
});

const row = (code, closingDebit, extra = {}) => ({
  accountId: code, code, name: code, accountType: "asset", legacyCode: null,
  section: /^\d{3}\./.test(code) ? code[0] : null, groupCode: /^\d{3}\./.test(code) ? code.slice(0, 2) : null,
  kind: "account", initialDebit: 0, initialCredit: 0, periodDebit: 0, periodCredit: 0, closingDebit, closingCredit: 0, ...extra,
});

test("trial balance: a subtotal line per national section and group, old codes after", () => {
  const rows = [row("223.01", 30), row("221.01", 10.1), row("211.01", 5), row("531.01", 0, { closingCredit: 7 }), row("1100", 1)];
  const groups = [
    { code: "2", name: "Qısamüddətli aktivlər", nameI18n: { en: "Current assets" } },
    { code: "22", name: "Pul vəsaitləri", nameI18n: {} },
  ];
  const out = trialBalanceDisplayRows(rows, groups, "en");
  assert.deepEqual(out.map((r) => `${r.kind}:${r.code}`), [
    "section:2", "group:21", "account:211.01", "group:22", "account:221.01", "account:223.01",
    "section:5", "group:53", "account:531.01", "account:1100",
  ]);
  assert.equal(out[0].name, "Current assets");
  assert.equal(out[3].name, "Pul vəsaitləri");
  assert.equal(out[1].name, "21", "no name: the code");
  assert.equal(out[0].closingDebit, 45.1);
  assert.equal(out[3].closingDebit, 40.1);
  assert.equal(out[6].closingCredit, 7);
});
