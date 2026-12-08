// PARTY-3: party_link_roles() links every customer, supplier, consignment shop and founder to a partner;
// party_link_roles_undo() puts a run back. The database side is checked by supabase/tests/party_link_roles.sql.
// These checks keep the migration's safety rules from drifting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read("supabase/migrations/20261231100000_party_link_roles.sql")
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join("\n");

const fnBody = (name) => {
  const a = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(a >= 0, `${name} defined`);
  const start = sql.indexOf("AS $$", a);
  return sql.slice(start, sql.indexOf("$$;", start + 5));
};

test("the backfill only lists unless asked to apply, and logs every change it makes", () => {
  assert.match(sql, /party_link_roles\(p_apply boolean DEFAULT false\)/);
  assert.match(sql, /party_link_roles_undo\(p_run_id uuid, p_apply boolean DEFAULT false\)/);
  const body = fnBody("party_link_roles");
  // Every write sits under IF p_apply and is followed by a log row.
  const writes = body.match(/^\s*(INSERT INTO public\.partners|UPDATE public\.partners|EXECUTE 'UPDATE public\.consignment_partners|EXECUTE format\('UPDATE public\.partners)/gm) ?? [];
  const logs = body.match(/INSERT INTO public\.party_migration_log/g) ?? [];
  assert.ok(writes.length >= 5, `writes: ${writes.length}`);
  assert.ok(logs.length >= writes.length, `logs ${logs.length} < writes ${writes.length}`);
  assert.equal((body.match(/IF p_apply THEN/g) ?? []).length, 4, "four apply blocks: customers, suppliers, flags, shops");
});

test("admins only for signed-in users; closed to clients", () => {
  for (const fn of ["party_link_roles", "party_link_roles_undo"]) {
    assert.match(fnBody(fn), /(auth\.uid\(\)|v_uid) IS NOT NULL AND NOT public\._guard_is_admin\(\)/);
  }
  for (const sig of [
    "party_link_roles(boolean)",
    "party_link_roles_undo(uuid, boolean)",
    "_party_for_consignee(uuid, text)",
    "_party_create_consignee(text, text, text, text, text)",
    "party_link_consignee()",
    "party_mark_owner()",
  ]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon, authenticated;`), sig);
  }
});

test("the consignment module is touched only where it is installed", () => {
  assert.match(sql, /IF to_regclass\('public\.consignment_partners'\) IS NOT NULL THEN\s+EXECUTE 'ALTER TABLE public\.consignment_partners/);
  assert.match(sql, /IF to_regclass\('public\.consignment_partners'\) IS NOT NULL THEN\s+EXECUTE 'DROP TRIGGER IF EXISTS trg_party_link_consignee/);
  // No static statement on the module table outside dynamic SQL.
  assert.doesNotMatch(sql, /^\s*(ALTER TABLE|CREATE TRIGGER|UPDATE|INSERT INTO) public\.consignment_partners/m);
});

test("undo keeps what changed since and what is in use", () => {
  const body = fnBody("party_link_roles_undo");
  assert.match(body, /v_now IS DISTINCT FROM l\.new_value/);
  assert.match(body, /action := 'conflict'/);
  assert.match(body, /action := 'kept_referenced'/);
  assert.match(body, /c\.confrelid = 'public\.partners'::regclass/);
  assert.match(body, /ORDER BY m\.id DESC/);
});

test("types, preflight and CI know the migration", () => {
  const types = read("src/types/supabase.generated.ts");
  assert.match(types, /      party_link_roles: \{\n        Args: \{ p_apply\?: boolean \}/);
  assert.match(types, /      party_link_roles_undo: \{/);
  assert.match(types, /consignment_partners_party_id_fkey/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261231100000_party_link_roles/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/party_link_roles\.sql/);
});
