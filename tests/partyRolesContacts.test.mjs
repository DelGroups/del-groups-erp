// PARTY-2: roles and contacts on the single counterparty record (public.partners). The migration must stay
// additive (nothing dropped, no existing row changed), and the generated types must list what it adds.
// The database side is checked by supabase/tests/party_roles_contacts.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const MIGRATION = "supabase/migrations/20261230100000_party_roles_contacts.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
// The SQL without comments, so prose cannot satisfy or break a check.
const sql = read(MIGRATION)
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join("\n");

const NEW_PARTNER_COLUMNS = [
  "is_consignee",
  "is_owner",
  "is_carrier",
  "is_broker",
  "merged_into_id",
  "director_name",
  "default_price_tier",
  "custom_fields",
  "updated_at",
];

test("the migration only adds: no drop, no data change, no column type change", () => {
  assert.doesNotMatch(sql, /\bDROP\s+(TABLE|COLUMN|FUNCTION|VIEW|INDEX)\b/i);
  assert.doesNotMatch(sql, /\bALTER\s+COLUMN\b/i);
  assert.doesNotMatch(sql, /\bRENAME\b/i);
  assert.doesNotMatch(sql, /^\s*(UPDATE|DELETE|INSERT|TRUNCATE)\b/im);
  // Re-runnable: every new column, table and index says IF NOT EXISTS.
  for (const m of sql.matchAll(/ADD COLUMN\s+(?!IF NOT EXISTS)/gi)) assert.fail(`ADD COLUMN without IF NOT EXISTS at ${m.index}`);
  for (const m of sql.matchAll(/CREATE (UNIQUE )?(TABLE|INDEX)\s+(?!IF NOT EXISTS)/gi)) assert.fail(`CREATE without IF NOT EXISTS at ${m.index}`);
});

test("every new partner column is added, and a NOT NULL one has a default", () => {
  for (const col of NEW_PARTNER_COLUMNS) {
    const m = sql.match(new RegExp(`ALTER TABLE public\\.partners ADD COLUMN IF NOT EXISTS ${col} ([^;]+);`));
    assert.ok(m, `partners.${col} added`);
    if (/NOT NULL/i.test(m[1])) assert.match(m[1], /DEFAULT/i, `partners.${col}: NOT NULL needs a default`);
  }
});

test("both new tables have row-level security; the log has no client write grant", () => {
  assert.match(sql, /ALTER TABLE public\.party_contacts ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE public\.party_migration_log ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /GRANT SELECT ON TABLE public\.party_migration_log TO authenticated;/);
  assert.doesNotMatch(sql, /GRANT[^;]*(INSERT|UPDATE|DELETE)[^;]*party_migration_log TO authenticated/i);
  assert.match(sql, /party_migration_log_select[^;]*_guard_is_admin\(\)/);
  for (const op of ["select", "insert", "update", "delete"]) {
    assert.match(sql, new RegExp(`CREATE POLICY party_contacts_${op} ON public\\.party_contacts`), `contacts ${op} policy`);
  }
});

test("generated types list the new columns and tables", () => {
  const types = read("src/types/supabase.generated.ts");
  const block = (name) => {
    const a = types.indexOf(`      ${name}: {\n        Row: {`);
    assert.ok(a > 0, `${name} type`);
    const b = types.indexOf("\n      }\n", a);
    return types.slice(a, b);
  };
  const partners = block("partners");
  for (const col of NEW_PARTNER_COLUMNS) {
    assert.equal(partners.split(`          ${col}`).length - 1, 3, `partners.${col} in Row, Insert and Update`);
  }
  assert.match(partners, /partners_merged_into_id_fkey/);
  assert.match(block("party_contacts"), /party_contacts_partner_id_fkey/);
  assert.match(block("party_migration_log"), /run_id: string/);
  // Alphabetical, as the generator writes them.
  const order = ["      partners: {", "      party_contacts: {", "      party_migration_log: {", "      payments: {"].map((k) =>
    types.indexOf(k),
  );
  assert.deepEqual([...order].sort((x, y) => x - y), order);
});

test("preflight and CI know the migration", () => {
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261230100000_party_roles_contacts/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/party_roles_contacts\.sql/);
});
