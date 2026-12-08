// PARTY-8: balances per counterparty from the partner ledger, and the stored-vs-ledger report. The database
// side is checked by supabase/tests/party_balances.sql. These checks keep the migration's rules and the list
// helpers from drifting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read("supabase/migrations/20261231140000_party_balances.sql")
  .split("\n")
  .map((l) => l.replace(/--.*$/, ""))
  .join("\n");

const fnBody = (name) => {
  const a = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(a >= 0, `${name} defined`);
  const start = sql.indexOf("AS $$", a);
  return sql.slice(start, sql.indexOf("$$;", start + 5));
};

test("read-only: no table, no write", () => {
  assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE)\b/);
  assert.doesNotMatch(sql, /CREATE TABLE|ALTER TABLE/);
});

test("balances use the partner ledger with the statements' signs", () => {
  const body = fnBody("party_balances");
  assert.match(body, /FROM public\.partner_ledger_movements m/);
  assert.match(body, /CASE WHEN m\.side = 'receivable' THEN m\.debit - m\.credit ELSE 0 END/);
  assert.match(body, /CASE WHEN m\.side = 'payable' THEN m\.credit - m\.debit ELSE 0 END/);
  assert.match(body, /p\.is_deleted IS NOT TRUE AND p\.merged_into_id IS NULL/);
});

test("each side is shown only to users who may see it", () => {
  const access = fnBody("_party_balance_access");
  assert.match(access, /has_permission\('can_view_customers'\)/);
  assert.match(access, /has_permission\('can_view_suppliers'\)/);
  const body = fnBody("party_balances");
  assert.match(body, /CASE WHEN v_rec THEN coalesce\(s\.receivable, 0\) END/);
  assert.match(body, /CASE WHEN v_pay THEN coalesce\(s\.payable, 0\) END/);
  assert.match(body, /CASE WHEN v_rec AND v_pay THEN/);
  assert.match(fnBody("party_balance_differences"), /PERFORM public\._partner_ledger_authorize\(\);/);
  assert.ok(sql.includes("REVOKE ALL ON FUNCTION public._party_balance_access() FROM PUBLIC, anon, authenticated;"));
  for (const sig of ["party_balances(date)", "party_balance_differences(date)"]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon;`), sig);
  }
});

test("types, preflight and CI know the migration", () => {
  const types = read("src/types/supabase.generated.ts");
  assert.match(types, /      party_balances: \{\n        Args: \{ p_as_of\?: string \}/);
  assert.match(types, /      party_balance_differences: \{/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261231140000_party_balances/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/party_balances\.sql/);
});

const lib = await import("../src/lib/partners/partyBalances.ts");

test("the index maps customer ids to receivable and supplier ids to payable, leaving hidden sides out", () => {
  const rows = [
    { party_id: "p1", customer_id: "c1", supplier_id: "s1", receivable: "150.00", payable: "200", net: "-50", as_of: "2026-12-08" },
    { party_id: "p2", customer_id: "c2", supplier_id: null, receivable: 80, payable: null, net: null, as_of: "2026-12-08" },
    { party_id: null, customer_id: "c9", receivable: 1 },
  ].map(lib.mapPartyBalanceRow).filter(Boolean);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].payable, null);
  const index = lib.indexPartyBalances(rows);
  assert.equal(index.receivable.get("c1"), 150);
  assert.equal(index.payable.get("s1"), 200);
  assert.equal(index.receivable.get("c2"), 80);
  assert.equal(index.payable.size, 1);
});

test("a list shows the ledger balance when known, else the stored one", () => {
  const index = lib.indexPartyBalances([lib.mapPartyBalanceRow({ party_id: "p", customer_id: "c1", supplier_id: "s1", receivable: 0, payable: 12 })]);
  assert.equal(lib.shownBalance(index, "receivable", "c1", 99), 0, "a zero from the ledger wins");
  assert.equal(lib.shownBalance(index, "payable", "s1", 5), 12);
  assert.equal(lib.shownBalance(index, "receivable", "c-unknown", 7), 7);
  assert.equal(lib.shownBalance(null, "receivable", "c1", 99), 99, "flag off or loading: stored");
  assert.equal(lib.shownBalance(null, "receivable", "c1", null), 0);
});

test("differences read with their deltas", () => {
  const d = lib.mapPartyBalanceDifference({
    party_id: "p", party_name: "ZQ", customer_id: "c", supplier_id: null, ledger_receivable: "80", stored_receivable: "50",
    ledger_payable: null, stored_payable: null, delta_receivable: "30", delta_payable: "0",
  });
  assert.deepEqual(
    { r: d.ledgerReceivable, s: d.storedReceivable, dr: d.deltaReceivable, lp: d.ledgerPayable, dp: d.deltaPayable },
    { r: 80, s: 50, dr: 30, lp: null, dp: 0 },
  );
  assert.equal(lib.mapPartyBalanceDifference({ party_id: "" }), null);
});

test("the ledger balances stay off unless PARTY_BALANCES is true", async () => {
  const { isPartyBalancesEnabled } = await import("../src/lib/features/partyBalances.ts");
  assert.equal(isPartyBalancesEnabled({}), false);
  assert.equal(isPartyBalancesEnabled({ PARTY_BALANCES: "TRUE" }), true);
});
