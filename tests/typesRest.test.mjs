// TYPES-2 (the rest: users, customers, documents, products, accounting, commissions, expenses,
// hr, payroll, i18n): the real bugs the type check found, each pinned by a test. Queries are
// checked against src/types/supabase.generated.ts, generated from the repo schema.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { customerFromRow } from "../src/lib/customers/customerRow.ts";
import { zonedTimeParts } from "../src/lib/dates/localeDate.ts";
import { preflightMessage, validateDocumentPaymentPreflight } from "../src/lib/forms/documentPreflight.ts";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");
const generated = read("src/types/supabase.generated.ts");

/** Body of one part (Row / Insert / Update) of a table in the generated file. */
function tablePart(table, part) {
  const start = generated.indexOf(`\n      ${table}: {\n        Row: {\n`);
  assert.notEqual(start, -1, `table ${table} is in the generated types`);
  return generated.slice(start).split(`\n        ${part}: {\n`)[1].split("\n        }")[0];
}
const rowColumns = (table) => new Set([...tablePart(table, "Row").matchAll(/^ {10}([a-z_0-9]+)\??:/gm)].map((m) => m[1]));

test("the users API only reads and writes profiles columns that exist", () => {
  // It selected and patched profiles.locale, which does not exist: every user edit answered
  // 404 "İstifadəçi tapılmadı" before anything was saved.
  const source = read("src/app/api/users/[id]/route.ts");
  const columns = rowColumns("profiles");
  assert.ok(!columns.has("locale"));
  const selects = [...source.matchAll(/\.from\("profiles"\)[^;]*?\.select\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(selects.length >= 2);
  for (const list of selects) {
    for (const column of list.split(",").map((c) => c.trim()).filter((c) => !c.includes("("))) {
      assert.ok(columns.has(column), `profiles.${column} exists`);
    }
  }
  assert.doesNotMatch(source, /profilePatch\.locale/);
  assert.match(source, /const profilePatch: TablesUpdate<"profiles">/);
});

test("a new commission rule sends the NOT NULL commission_rate", () => {
  // commission_rules.commission_rate has no default: inserting without it failed every time.
  assert.match(tablePart("commission_rules", "Insert"), /^ {10}commission_rate: number$/m, "required on insert");
  for (const path of [
    "src/modules/commissions/components/CommissionRulesPage.tsx",
    "src/modules/commissions/components/LegacyCommissionRulesPage.tsx",
  ]) {
    const source = read(path);
    assert.match(source, /commission_percentage: percentage,\n\s*\/\/[^\n]*\n\s*commission_rate: percentage,/, path);
  }
});

test("the expenses row actions define the cancelled flag they use", () => {
  // rowActions read `cancelled`, which was never declared: a ReferenceError when the menu opened.
  const source = read("src/modules/expenses/components/ExpensesPage.tsx");
  assert.match(source, /\bcancelled\b/);
  assert.match(source, /const cancelled = r\.status === "cancelled";/);
});

test("payment preflight issues are keyed messages in both modes", () => {
  // Split-treasury mode returned plain strings, which preflightMessage cannot translate.
  const source = read("src/components/documents/DocumentPaymentModal.tsx");
  assert.doesNotMatch(source, /"(amount_required|amount_exceeds_remaining|account_required|vat_account_required)"/);
  assert.match(source, /return \{ key: "official\.vatAccountRequired" \}/);
  const issue = validateDocumentPaymentPreflight({ amount: 0, remainingAmount: 10, accountId: "a" });
  assert.equal(typeof issue?.key, "string");
  const t = (key) => `t:${key}`;
  assert.equal(preflightMessage(t, { key: "official.vatAccountRequired" }).startsWith("t:"), true);
});

test("closing the camera scanner does not call .catch on clear()", () => {
  // Html5QrcodeScanner.clear() is not awaited here and its result has no .catch: a TypeError on close.
  const source = read("src/components/inventory/CameraBarcodeScanner.tsx");
  assert.doesNotMatch(source, /clear\(\)\.catch/);
});

test("product pickers only use products columns that exist", () => {
  const columns = rowColumns("products");
  for (const missing of ["sku", "sale_price", "price"]) assert.ok(!columns.has(missing), `products.${missing} is absent`);
  assert.ok(columns.has("sell_price"));
  for (const path of ["src/components/invoices/InvoiceProductSelectorModal.tsx", "src/components/products/ProductCombobox.tsx"]) {
    const source = read(path);
    assert.doesNotMatch(source, /\.(sku|sale_price)\b/, path);
    assert.doesNotMatch(source, /product\.price\b/, path);
  }
});

test("customerFromRow narrows the fixed-value columns", () => {
  const base = { id: "c1", full_name: "A", custom_fields: { a: 1 } };
  const ok = customerFromRow({ ...base, entity_type: "legal", default_price_tier: "wholesale" });
  assert.equal(ok.entity_type, "legal");
  assert.equal(ok.default_price_tier, "wholesale");
  assert.deepEqual(ok.custom_fields, { a: 1 });
  const odd = customerFromRow({ ...base, entity_type: "company", default_price_tier: "vip", custom_fields: [1] });
  assert.equal(odd.entity_type, null);
  assert.equal(odd.default_price_tier, null);
  assert.equal(odd.custom_fields, null);
});

test("zonedTimeParts reads the time in the given zone", () => {
  const moment = Date.UTC(2026, 0, 15, 20, 5, 9);
  assert.deepEqual(zonedTimeParts(moment, "UTC"), { hour: 20, minute: 5, second: 9 });
  assert.deepEqual(zonedTimeParts(moment, "Asia/Baku"), { hour: 0, minute: 5, second: 9 });
});

test("forms.paymentAccount is defined once per locale", () => {
  // It was defined twice in the forms block; the later value won, so the earlier one was dead text.
  for (const locale of ["az", "en", "ru"]) {
    const source = read(`src/i18n/messages/${locale}.ts`);
    const forms = source.slice(source.indexOf("\n  forms: {\n"), source.indexOf("\n  },\n", source.indexOf("\n  forms: {\n")));
    assert.equal([...forms.matchAll(/^ {4}paymentAccount:/gm)].length, 1, locale);
  }
});
