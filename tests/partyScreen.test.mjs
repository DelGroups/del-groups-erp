// PARTY_SCREEN (party plan row 9): the rules of the one counterparty list and card, and its wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addableRoles, canEditIdentity, canSeeParty, filterParties, mapParty, mapPartyDoc, matchesPartySearch, parseRoleFilter,
  PARTY_DOC_STATUSES, partyForm, partyFormChanges, partyInitials, partyListHref, partyPatchError, partyTotals, partyWrites, roleCounts,
  ROLE_FILTERS, sortPartyDocs, withBalances,
} from "../src/lib/partners/partyScreen.ts";
import { isPartyScreenEnabled } from "../src/lib/features/partyScreen.ts";
import { extraItemsFor, SHELL_EXTRA_ITEMS } from "../src/lib/shell/shell.ts";
import { azMessages } from "../src/i18n/messages/az.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const party = (over = {}) => mapParty({ id: "p1", name: "Test", ...over });

test("the flag is off unless PARTY_SCREEN is true", () => {
  assert.equal(isPartyScreenEnabled({}), false);
  assert.equal(isPartyScreenEnabled({ PARTY_SCREEN: "1" }), false);
  assert.equal(isPartyScreenEnabled({ PARTY_SCREEN: " True " }), true);
  const has = (flags) => extraItemsFor(SHELL_EXTRA_ITEMS, { newCrm: false, ...flags }).some((e) => e.path === "/partners");
  assert.equal(has({}), false);
  assert.equal(has({ partyScreen: true }), true);
  for (const p of ["src/app/partners/page.tsx", "src/app/partners/[id]/page.tsx"]) assert.match(read(p), /isPartyScreenEnabled\(\)[^\n]*notFound\(\)/);
});

test("the old menus open the list only while the flag is on, and keep the old page reachable", () => {
  for (const r of ["customer", "supplier"]) assert.ok(read(`src/app/${r}s/page.tsx`).includes(`await redirectToPartyScreen("${r}", searchParams)`));
  const src = read("src/lib/partners/partyScreenServer.ts");
  assert.ok(src.indexOf("if (!isPartyScreenEnabled()) return;") < src.indexOf("redirect(partyListHref"));
  assert.match(src, /params\.view === "old"/);
  assert.equal(partyListHref("customer"), "/partners?role=customer");
  assert.equal(partyListHref("supplier", "abc"), "/partners/abc");
});

test("roles come from the flags or the linked record", () => {
  assert.deepEqual(party({ customer_id: "c" }).roles, ["customer"]);
  assert.deepEqual(party({ is_supplier: true, is_broker: true, is_owner: true }).roles, ["supplier", "owner", "broker"]);
  assert.equal(mapParty({ name: "x" }), null);
  assert.equal(party({ name: " ", full_name: "Full" }).name, "Full");
});

test("who sees a party follows its roles", () => {
  const only = (k) => ({ customers: false, suppliers: false, consignments: false, [k]: true });
  assert.equal(canSeeParty(party({ is_customer: true }), only("suppliers")), false);
  assert.equal(canSeeParty(party({ is_customer: true, is_supplier: true }), only("suppliers")), true);
  assert.equal(canSeeParty(party({ is_consignee: true }), only("consignments")), true);
  assert.equal(canSeeParty(party({ is_carrier: true }), only("suppliers")), true);
  assert.equal(canSeeParty(party({}), only("consignments")), false);
});

test("role chips: counts, the address bar, carrier and broker together", () => {
  const list = [party({ is_customer: true, is_supplier: true }), party({ is_broker: true }), party({})];
  assert.deepEqual(roleCounts(list), { all: 3, customer: 1, supplier: 1, consignee: 0, owner: 0, carrier: 1 });
  assert.equal(parseRoleFilter("supplier"), "supplier");
  assert.equal(parseRoleFilter(["customer", "x"]), "customer");
  assert.equal(parseRoleFilter("broker"), "carrier");
  assert.equal(parseRoleFilter("<x>"), "all");
});

test("search: name in any spelling, company, code, VÖEN and phone", () => {
  const p = party({ name: "Gəncə Üzüm MMC", code: "CUST-0042", voen: "1402336221", phone: "+994 50 123-45-67" });
  for (const q of ["", "gence uzum", "ÜZÜM", "cust-0042", "2336", "0501234567", "123 45 67"]) assert.equal(matchesPartySearch(p, q), true, q);
  for (const q of ["bakı", "9999999", "gence 1402336221"]) assert.equal(matchesPartySearch(p, q), false, q);
});

test("list: ledger balances, debtors only, totals without netting one party's advance against another's debt", () => {
  const rows = withBalances(
    [party({ id: "a", is_customer: true }), party({ id: "b", is_customer: true }), party({ id: "c", is_supplier: true })],
    [
      { partyId: "a", customerId: null, supplierId: null, receivable: 100.1, payable: 0, net: 100.1, asOf: null },
      { partyId: "b", customerId: null, supplierId: null, receivable: -40, payable: 0, net: -40, asOf: null },
      { partyId: "c", customerId: null, supplierId: null, receivable: 0, payable: 70, net: -70, asOf: null },
    ]
  );
  assert.deepEqual(partyTotals(rows), { receivable: 100.1, payable: 70, debtors: 1, creditors: 1 });
  assert.deepEqual(filterParties(rows, { role: "all", query: "", debtorsOnly: true }).map((r) => r.id), ["a"]);
  assert.deepEqual(filterParties(rows, { role: "supplier", query: "", debtorsOnly: false }).map((r) => r.id), ["c"]);
  // A hidden side stays unknown, never zero.
  assert.equal(withBalances([party({ id: "z" })], [])[0].receivable, null);
  assert.equal(partyTotals([{ receivable: null, payable: 5 }]).receivable, null);
});

test("initials leave out the legal form", () => {
  assert.equal(partyInitials("“Xəzər İnşaat” MMC"), "Xİ");
  assert.equal(partyInitials("Polimart"), "PO");
  assert.equal(partyInitials("MMC"), "MM");
});

test("adding a role and editing need the permission of the records behind the card", () => {
  const c = party({ customer_id: "c" });
  assert.deepEqual(addableRoles(c, { customers: true, suppliers: true }), ["supplier"]);
  assert.deepEqual(addableRoles(c, { customers: true, suppliers: false }), []);
  const both = party({ customer_id: "c", supplier_id: "s" });
  assert.equal(canEditIdentity(both, { customers: true, suppliers: false }), false);
  assert.equal(canEditIdentity(both, { customers: true, suppliers: true }), true);
  assert.equal(canEditIdentity(party({ is_consignee: true }), { customers: true, suppliers: true }), false);
});

test("an edit writes only what changed, where it lives, never codes or roles", () => {
  const p = party({ customer_id: "c", supplier_id: "s", phone: "1", full_name: "Old", credit_limit: 0 });
  const before = partyForm(p);
  assert.deepEqual(partyFormChanges(before, { ...before }), {});
  const patch = partyFormChanges(before, { ...before, name: " New ", iban: "AZ1", creditLimit: "1 500,50", directorName: "D" });
  assert.deepEqual(patch, { name: "New", directorName: "D", iban: "AZ1", creditLimit: "1 500,50" });
  assert.deepEqual(partyWrites(p, patch), {
    customers: { full_name: "New", name: "New", director_name: "D" },
    suppliers: { full_name: "New" },
    partners: { iban: "AZ1", credit_limit: 1500.5 },
  });
  // A supplier has no director column: it stays on the card. A party of its own is written on the card.
  assert.deepEqual(partyWrites({ customerId: null, supplierId: "s" }, { directorName: "D" }), { customers: {}, suppliers: {}, partners: { director_name: "D" } });
  assert.deepEqual(partyWrites({ customerId: null, supplierId: null }, { name: "N", phone: "" }).partners, { full_name: "N", name: "N", phone: null });
  assert.equal(JSON.stringify(partyWrites(p, { ...before, name: "x" })).match(/"(code|is_customer|is_supplier|customer_id|supplier_id|balance)"/), null);
});

test("wrong values are refused", () => {
  assert.equal(partyPatchError({ name: " " }), "name");
  assert.equal(partyPatchError({ creditLimit: "-1" }), "creditLimit");
  assert.equal(partyPatchError({ creditLimit: "abc" }), "creditLimit");
  assert.equal(partyPatchError({ paymentTermsDays: "1.5" }), "paymentTermsDays");
  assert.equal(partyPatchError({ entityType: "other" }), "entityType");
  assert.equal(partyPatchError({ directorName: "x".repeat(121) }), "directorName");
  assert.equal(partyPatchError({ creditLimit: "", paymentTermsDays: "30", priceTier: "wholesale" }), null);
});

test("documents: mapping, overdue sales, newest first, one found twice once", () => {
  const today = "2026-12-10";
  const sale = mapPartyDoc("sale", { id: "s", doc_no: "SS-1", doc_date: "2026-11-01", status: "posted", remaining_balance: 5, due_date: "2026-12-09", grand_total: 118, total_amount: 100 }, today);
  assert.deepEqual([sale.status, sale.amount, sale.href, sale.number], ["overdue", 118, "/sales/s", "SS-1"]);
  assert.equal(mapPartyDoc("sale", { id: "s", status: "ləğv edildi", remaining_balance: 5, due_date: "2020-01-01" }, today).status, "cancelled");
  assert.equal(mapPartyDoc("sale", { id: "s", status: "", remaining_balance: 5, due_date: today }, today).status, "posted");
  const imp = mapPartyDoc("import", { id: "i", number: "IMP-1", status: "received", invoice_date: "2026-12-01" }, today);
  assert.equal(imp.amount, null);
  const none = mapPartyDoc("expense", { id: "e" }, today);
  assert.deepEqual(sortPartyDocs([none, sale, imp, sale]).map((d) => d.key), ["import:i", "sale:s", "expense:e"]);
});

test("every role, filter and status has a text", () => {
  const m = azMessages.partyScreen;
  for (const f of ROLE_FILTERS) assert.ok(m.filters[f], f);
  for (const s of PARTY_DOC_STATUSES) assert.ok(m.status[s], s);
  for (const l of ["az", "en", "ru"]) assert.ok(read(`src/i18n/messages/${l}.ts`).includes("\n  partyScreen: {\n"), l);
});

test("balances come from the ledger and the save runs as the user", () => {
  const data = read("src/components/partners/screen/data.ts");
  assert.ok(data.includes('supabase.rpc("party_balances", {})'));
  assert.doesNotMatch(data, /\bbalance\b.*from\("(customers|suppliers)"\)/);
  const action = read("src/lib/actions/partyScreen.ts");
  assert.doesNotMatch(action.slice(action.indexOf("updatePartyAction"), action.indexOf("partyAgingAction(")), /createSupabaseAdminClient|ledgerClient\(\)/);
});
