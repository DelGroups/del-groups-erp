// PARTY-9: documents point at their counterparty. The database side is checked by
// supabase/tests/party_documents.sql; these checks keep the migration's safety rules and the flag from drifting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read("supabase/migrations/20261231150000_party_documents.sql")
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join("\n");

const fnBody = (name) => {
  const a = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(a >= 0, `${name} defined`);
  const start = sql.indexOf("AS $$", a);
  return sql.slice(start, sql.indexOf("$$;", start + 5));
};

test("the migration itself fills nothing", () => {
  assert.doesNotMatch(sql, /^\s*(SELECT|PERFORM)\b[^;]*party_fill_documents\(/m);
  assert.doesNotMatch(sql, /^(UPDATE|INSERT|DELETE)\b/m);
});

test("backfill and undo list only unless asked, log every row and keep values changed since", () => {
  assert.match(sql, /party_fill_documents\(p_apply boolean DEFAULT false\)/);
  assert.match(sql, /party_fill_documents_undo\(p_run_id uuid, p_apply boolean DEFAULT false\)/);
  const fill = fnBody("party_fill_documents");
  assert.match(fill, /IF p_apply THEN\s+BEGIN\s+EXECUTE format\('UPDATE[\s\S]*?INSERT INTO public\.party_migration_log/);
  assert.equal((fill.match(/UPDATE public/g) ?? []).length, 1);
  const undo = fnBody("party_fill_documents_undo");
  assert.match(undo, /v_now IS DISTINCT FROM l\.new_value/);
  assert.match(undo, /IF p_apply THEN/);
});

test("admins only; closed to clients", () => {
  for (const fn of ["party_fill_documents", "party_fill_documents_undo"]) {
    assert.match(fnBody(fn), /auth\.uid\(\) IS NOT NULL AND NOT public\._guard_is_admin\(\)/);
  }
  for (const sig of [
    "_party_document_columns()",
    "_party_for_document(text, uuid)",
    "party_fill_document()",
    "party_consignee_documents()",
    "party_fill_documents(boolean)",
    "party_fill_documents_undo(uuid, boolean)",
    "_party_ref_columns(text)",
  ]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon, authenticated;`), sig);
  }
});

test("_party_ref_columns is PARTY-5's plus the consignment documents' exception", () => {
  const body = (text) => {
    const a = text.indexOf("CREATE OR REPLACE FUNCTION public._party_ref_columns(");
    return text.slice(a, text.indexOf("$$;", text.indexOf("AS $$", a) + 5));
  };
  const before = body(read("supabase/migrations/20261231120000_party_merge.sql"));
  const after = body(read("supabase/migrations/20261231150000_party_documents.sql"));
  const exception = after.slice(after.indexOf("    -- PARTY-9:"), after.indexOf("  UNION"));
  assert.ok(exception.includes("d.role = 'consignee'"));
  assert.equal(after.replace(exception, ""), before);
});

test("preflight, CI and types know the migration", () => {
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261231150000_party_documents/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/party_documents\.sql/);
  assert.match(read("src/types/supabase.generated.ts"), /expenses_party_id_party_fkey/);
});

test("the flag is off unless PARTY_DOCUMENTS is true, and the reads sit behind it", async () => {
  const { isPartyDocumentsEnabled } = await import("../src/lib/features/partyDocuments.ts");
  assert.equal(isPartyDocumentsEnabled({}), false);
  assert.equal(isPartyDocumentsEnabled({ PARTY_DOCUMENTS: " TRUE " }), true);
  // The column is asked for only with the flag on (it does not exist before the migration).
  assert.match(read("src/modules/expenses/actions/expenses.ts"), /fromParty \? ",party_id" : ""/);
  assert.match(read("src/lib/tax/eQaimeDocuments.ts"), /if \(fromParty\) \{\s+const \{ data: party \}/);
  assert.equal((read("src/lib/tax/eQaimeDocuments.ts").match(/fromParty = false/g) ?? []).length, 3);
});

test("supplier names come from the counterparty the document points at, else from the supplier", async () => {
  const { partyIdsOf, suppliersWithPartyNames } = await import("../src/lib/partners/partyDocuments.ts");
  const docs = [
    { supplier_id: "s1", party_id: "p1" },
    { supplier_id: "s1", party_id: "p1" },
    { supplier_id: "s2", party_id: null },
    { supplier_id: "s3", party_id: "p3" },
  ];
  assert.deepEqual(partyIdsOf(docs), ["p1", "p3"]);
  const out = suppliersWithPartyNames(
    [
      { id: "s1", full_name: "Old", company_name: "Old MMC" },
      { id: "s2", full_name: "Two", company_name: null },
      { id: "s3", full_name: "Three", company_name: null },
    ],
    docs,
    [{ id: "p1", name: "New", company_name: null }, { id: "p3", name: " ", company_name: "" }],
    "supplier_id",
  );
  assert.deepEqual(out, [
    { id: "s1", full_name: "New", company_name: null },
    { id: "s2", full_name: "Two", company_name: null },
    { id: "s3", full_name: "Three", company_name: null },
  ]);
  const rows = [{ id: "s1", full_name: "A" }];
  assert.deepEqual(suppliersWithPartyNames(rows, docs, [], "supplier_id"), rows, "flag off: no parties, no change");
});
