// PARTY-7: the customer / supplier lookups also list counterparties without the role and add the role on pick.
// The database side is checked by supabase/tests/party_lookup.sql. These checks keep the migration's safety
// rules and the lookup helpers from drifting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read("supabase/migrations/20261231130000_party_lookup.sql")
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join("\n");

const fnBody = (name) => {
  const a = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(a >= 0, `${name} defined`);
  const start = sql.indexOf("AS $$", a);
  return sql.slice(start, sql.indexOf("$$;", start + 5));
};

test("only customer and supplier roles, checked against the role's manage permission", () => {
  const perm = fnBody("_party_role_permission");
  assert.match(perm, /WHEN p_role = 'customer' THEN public\.has_permission\('can_manage_customers'\)/);
  assert.match(perm, /WHEN p_role = 'supplier' THEN public\.has_permission\('can_manage_suppliers'\)/);
  assert.match(perm, /ELSE false/);
  for (const fn of ["party_lookup_others", "party_add_role"]) {
    assert.match(fnBody(fn), /p_role NOT IN \('customer', 'supplier'\)/, fn);
  }
  assert.match(fnBody("party_add_role"), /IF NOT public\._party_role_permission\(p_role\) THEN\s+RAISE EXCEPTION USING ERRCODE = '42501'/);
  assert.match(fnBody("party_lookup_others"), /NOT public\._party_role_permission\(p_role\) THEN\s+RETURN;/);
});

test("the lookup lists live counterparties only, escapes wildcards and caps the list", () => {
  const body = fnBody("party_lookup_others");
  assert.match(body, /p\.is_deleted IS NOT TRUE/);
  assert.match(body, /p\.merged_into_id IS NULL/);
  assert.match(body, /replace\(replace\(replace\(v_q, '\\', '\\\\'\), '%', '\\%'\), '_', '\\_'\)/);
  assert.match(body, /LIMIT greatest\(1, least\(coalesce\(p_limit, 8\), 20\)\)/);
  assert.doesNotMatch(body, /INSERT|UPDATE|DELETE/);
});

test("adding a role keeps one card: the trigger's own partner is removed, the role record is linked", () => {
  const body = fnBody("party_add_role");
  assert.match(body, /DELETE FROM public\.partners x WHERE x\.customer_id = v_new AND x\.id <> p_partner;\s+UPDATE public\.partners x SET customer_id = v_new, is_customer = true WHERE x\.id = p_partner;/);
  assert.match(body, /DELETE FROM public\.partners x WHERE x\.supplier_id = v_new AND x\.id <> p_partner;\s+UPDATE public\.partners x SET supplier_id = v_new, is_supplier = true WHERE x\.id = p_partner;/);
  assert.match(body, /FOR UPDATE;/);
  assert.match(body, /INSERT INTO public\.party_migration_log[^;]*'PARTY-7'/);
});

test("grants: signed-in users call the lookup functions, the permission helper is closed", () => {
  assert.ok(sql.includes("REVOKE ALL ON FUNCTION public._party_role_permission(text) FROM PUBLIC, anon, authenticated;"));
  for (const sig of ["party_lookup_others(text, text, integer)", "party_add_role(uuid, text)"]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon;`), sig);
    assert.ok(sql.includes(`GRANT EXECUTE ON FUNCTION public.${sig} TO authenticated, service_role;`), sig);
  }
});

test("types, preflight and CI know the migration", () => {
  const types = read("src/types/supabase.generated.ts");
  assert.match(types, /      party_add_role: \{\n        Args: \{ p_partner: string; p_role: string \}\n        Returns: string/);
  assert.match(types, /      party_lookup_others: \{/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261231130000_party_lookup/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/party_lookup\.sql/);
});

// ── Lookup helpers (src/components/lookups/partyLookup.ts) ─────────────────────────────────────
const lib = await import("../src/components/lookups/partyLookup.ts");

test("only customer and supplier lookups ask for a role", () => {
  assert.equal(lib.partyRoleOf("customer"), "customer");
  assert.equal(lib.partyRoleOf("supplier"), "supplier");
  for (const e of ["partner", "consignmentPartner", "product", "warehouse"]) assert.equal(lib.partyRoleOf(e), null);
});

test("other-counterparty option values never look like record ids", () => {
  const v = lib.otherPartyValue("abc");
  assert.equal(v, "party:abc");
  assert.equal(lib.parseOtherPartyValue(v), "abc");
  assert.equal(lib.parseOtherPartyValue("abc"), null);
  assert.equal(lib.parseOtherPartyValue("party:"), null);
  assert.equal(lib.parseOtherPartyValue(null), null);
  assert.equal(lib.searchesOtherParties(" a "), false);
  assert.equal(lib.searchesOtherParties("ab"), true);
});

test("an other counterparty reads with its roles, phone and VÖEN, and the add action", () => {
  const party = lib.mapOtherParty({
    partner_id: "p1", name: "COMPETO", company_name: "COMPETO MMC", voen: "1234567890", phone: "050 111 22 33",
    code: null, roles: ["supplier", "consignee"],
  });
  const option = lib.otherPartyOption(party, {
    other: "Other counterparty",
    role: (r) => ({ supplier: "Supplier", consignee: "Consignment" })[r],
    addAs: "Add as customer",
  });
  assert.deepEqual(option, {
    value: "party:p1",
    label: "COMPETO (COMPETO MMC)",
    hint: "Other counterparty: Supplier, Consignment · 050 111 22 33 · VÖEN 1234567890",
    meta: "Add as customer",
  });
  assert.equal(lib.mapOtherParty({ partner_id: null }), null);
  assert.equal(lib.otherPartyOption(lib.mapOtherParty({ partner_id: "p2", name: "X", company_name: "X", roles: [] }), {
    other: "O", role: String, addAs: "A",
  }).label, "X");
});

test("the lookup change stays off unless PARTY_LOOKUP is true", async () => {
  const { isPartyLookupEnabled } = await import("../src/lib/features/partyLookup.ts");
  assert.equal(isPartyLookupEnabled({}), false);
  assert.equal(isPartyLookupEnabled({ PARTY_LOOKUP: "yes" }), false);
  assert.equal(isPartyLookupEnabled({ PARTY_LOOKUP: "true" }), true);
});
