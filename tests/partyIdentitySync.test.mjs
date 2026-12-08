// PARTY-4: a partner takes the current identity of its customer / supplier / consignment shop: a one-off,
// logged copy (party_sync_identity) with an undo, and triggers for later edits. The database side is checked
// by supabase/tests/party_identity_sync.sql. These checks keep the migration's safety rules from drifting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read("supabase/migrations/20261231110000_party_identity_sync.sql")
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join("\n");

const fnBody = (name) => {
  const a = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(a >= 0, `${name} defined`);
  const start = sql.indexOf("AS $$", a);
  return sql.slice(start, sql.indexOf("$$;", start + 5));
};

test("the copy lists unless asked, and logs every column it changes", () => {
  assert.match(sql, /party_sync_identity\(p_apply boolean DEFAULT false\)/);
  const body = fnBody("party_sync_identity");
  const apply = body.slice(body.indexOf("IF p_apply THEN"), body.indexOf("END IF;", body.indexOf("IF p_apply THEN")));
  assert.match(apply, /UPDATE public\.partners/);
  assert.match(apply, /INSERT INTO public\.party_migration_log/);
  assert.equal((body.match(/UPDATE public\.partners/g) ?? []).length, 1, "the only write is inside IF p_apply");
});

test("two VÖENs on one partner are a conflict, never overwritten", () => {
  const desired = fnBody("_party_desired_identity");
  assert.match(desired, /v_cv <> v_sv THEN\s+RETURN QUERY VALUES \('voen', NULL::jsonb, 'customer '/);
  assert.match(fnBody("_party_apply_identity"), /WHERE x\.conflict IS NULL/);
});

test("triggers fire on identity columns only (not on stored balances)", () => {
  const triggers = sql.match(/AFTER UPDATE OF [^;]*?ON public\.(customers|suppliers)/g) ?? [];
  assert.equal(triggers.length, 2);
  for (const t of triggers) assert.doesNotMatch(t, /balance/);
  assert.match(sql, /IF to_regclass\('public\.consignment_partners'\) IS NOT NULL THEN\s+EXECUTE 'DROP TRIGGER IF EXISTS trg_party_sync_consignee/);
  // One way: no trigger on partners copies back.
  assert.doesNotMatch(sql, /ON public\.partners\s+FOR EACH ROW/);
});

test("admins only for signed-in users; closed to clients", () => {
  assert.match(fnBody("party_sync_identity"), /v_uid IS NOT NULL AND NOT public\._guard_is_admin\(\)/);
  assert.match(fnBody("party_sync_identity_undo"), /auth\.uid\(\) IS NOT NULL AND NOT public\._guard_is_admin\(\)/);
  for (const sig of [
    "party_sync_identity(boolean)",
    "party_sync_identity_undo(uuid, boolean)",
    "_party_desired_identity(uuid)",
    "_party_apply_identity(uuid)",
    "party_sync_from_role()",
  ]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon, authenticated;`), sig);
  }
});

test("types, preflight and CI know the migration", () => {
  const types = read("src/types/supabase.generated.ts");
  assert.match(types, /      party_sync_identity: \{\n        Args: \{ p_apply\?: boolean \}/);
  assert.match(types, /      party_sync_identity_undo: \{/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261231110000_party_identity_sync/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/party_identity_sync\.sql/);
});
