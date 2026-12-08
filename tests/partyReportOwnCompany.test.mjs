// PARTY-1b: the counterparty report no longer matches records by our own company (name, VÖEN, phone) or by a
// placeholder name. The migration replaces PARTY-1's function whole, so it must keep the same signature and
// result columns. The database side is checked by supabase/tests/party_report_own_company.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const OLD = read("supabase/migrations/20261229100000_party_unification_report.sql");
const NEW = read("supabase/migrations/20261229110000_party_report_own_company.sql");

const signature = (sql) => sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION"), sql.indexOf("LANGUAGE plpgsql"));

test("same function signature and result columns as PARTY-1", () => {
  assert.equal(signature(NEW), signature(OLD));
  assert.match(NEW, /SECURITY DEFINER/);
  assert.match(NEW, /REVOKE ALL ON FUNCTION public\.party_unification_report\(\) FROM PUBLIC, anon, authenticated;/);
  assert.match(NEW, /GRANT EXECUTE ON FUNCTION public\.party_unification_report\(\) TO service_role;/);
  assert.match(NEW, /_guard_is_admin\(\)/);
});

test("our own company and placeholders are skipped for every key kind", () => {
  for (const table of ["company_profile", "company_settings", "settings"]) {
    assert.match(NEW, new RegExp(`to_regclass\\('public\\.${table}'\\)`), `${table} read when it exists`);
  }
  for (const placeholder of ["Partner", "Müştəri", "Fiziki şəxs"]) assert.ok(NEW.includes(`'${placeholder}'`), placeholder);
  assert.match(NEW, /duplicate_party_name\(v\.n\)\) <> ALL \(v_skip_names\)/);
  assert.match(NEW, /duplicate_digits\(r\.voen\) <> ALL \(v_skip_voens\)/);
  assert.match(NEW, /duplicate_phone_key\(r\.phone\) <> ALL \(v_skip_phones\)/);
});

test("reads only", () => {
  const body = NEW.slice(NEW.indexOf("AS $function$"), NEW.lastIndexOf("$function$"));
  assert.doesNotMatch(body, /^\s*(INSERT|UPDATE|DELETE|TRUNCATE)\b/im);
});

test("preflight and CI know the migration", () => {
  const preflight = read("supabase/scripts/tenant1_preflight.sql");
  assert.match(preflight, /20261229110000_party_report_own_company/);
  // The preflight runs before the migration too: no cast that fails when the function is absent.
  assert.doesNotMatch(preflight, /'public\.party_unification_report\(\)'::regprocedure/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/party_report_own_company\.sql/);
});
