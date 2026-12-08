// DUP-1: the create forms warn about look-alike products, customers, suppliers and partners
// (public.find_duplicate_candidates), behind DUPLICATE_WARNING. The database side is checked by
// supabase/tests/duplicate_warning.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  duplicateCandidateHref,
  duplicateDismissKey,
  duplicateLookupInput,
  duplicateNameKey,
  formatDuplicateAmount,
  hasStrongDuplicate,
  parseDuplicateCandidates,
  quickCreateDuplicateInput,
} from "../src/lib/duplicates/duplicateCandidates.ts";
import { isDuplicateWarningEnabled } from "../src/lib/features/duplicateWarning.ts";
import { translate } from "../src/i18n/translate.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const MIGRATION = "supabase/migrations/20261226100000_duplicate_warning.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("the name key matches the database: punctuation, case, spaces and Azerbaijani letters do not matter", () => {
  assert.equal(duplicateNameKey("Aren 2.3 Ag"), "aren23ag");
  assert.equal(duplicateNameKey("Aren-2.3-Ag"), "aren23ag");
  assert.equal(duplicateNameKey(" AREN 2.3AG. "), "aren23ag");
  assert.equal(duplicateNameKey("Ağac Üzük"), "agacuzuk");
  assert.equal(duplicateNameKey("ŞÜŞƏ İÇLİK"), "suseiclik");
  assert.equal(duplicateNameKey("Kаbel"), "kabel"); // Cyrillic а
  assert.equal(duplicateNameKey(null), "");
});

test("only enough input is sent: a 3+ character name, a 7+ digit VÖEN or phone", () => {
  assert.equal(duplicateLookupInput("product", { name: "A-" }), null);
  assert.deepEqual(duplicateLookupInput("product", { name: " Aren " , voen: "1234567890" }), { name: "Aren" });
  assert.equal(duplicateLookupInput("customer", { name: "Al", voen: "123", phone: "050" }), null);
  assert.deepEqual(duplicateLookupInput("customer", { name: "Al", voen: "1234 567 890", phone: "" }), {
    name: "",
    voen: "1234 567 890",
    phone: null,
  });
  assert.deepEqual(duplicateLookupInput("supplier", { name: "Umico", phone: "050 123 45 67" }), {
    name: "Umico",
    voen: null,
    phone: "050 123 45 67",
  });
});

test("quick-create compares the company name of a company, else the person's name", () => {
  assert.deepEqual(quickCreateDuplicateInput("product", { name: " Aren " }), { name: "Aren" });
  assert.equal(quickCreateDuplicateInput("customer", { fullName: "Əli", companyName: "Competo MMC", legal: true }).name, "Competo MMC");
  assert.equal(quickCreateDuplicateInput("customer", { fullName: "Əli", companyName: "Competo MMC", legal: false }).name, "Əli");
  assert.equal(quickCreateDuplicateInput("partner", { fullName: "Kristal", companyName: "X", legal: true }).name, "Kristal");
});

test("answers are parsed safely; same name / VÖEN / phone is a strong match", () => {
  const rows = parseDuplicateCandidates([
    { id: "a", code: "C1", name: "COMPETO MMC", detail: "1234567891", amount: "150.5", match: "voen", score: 1 },
    { id: "b", code: "", name: "Kompeto", detail: null, amount: null, match: "similar", score: 0.5 },
    { id: 3, match: "exact" },
    { id: "c", match: "weird" },
    null,
  ]);
  assert.deepEqual(rows.map((r) => r.id), ["a", "b"]);
  assert.equal(rows[0].amount, 150.5);
  assert.equal(rows[1].code, null);
  assert.equal(hasStrongDuplicate(rows), true);
  assert.equal(hasStrongDuplicate(rows.slice(1)), false);
  assert.deepEqual(parseDuplicateCandidates({ not: "a list" }), []);
  assert.equal(formatDuplicateAmount(12.34567), "12.346");
  assert.equal(formatDuplicateAmount(null), null);
});

test("'Create anyway' is remembered for what was typed only", () => {
  const a = duplicateDismissKey("product", { name: "Aren 2.3 Ag" });
  assert.equal(a, duplicateDismissKey("product", { name: "aren-2.3-ag" }));
  assert.notEqual(a, duplicateDismissKey("product", { name: "Aren 2.5 Ag" }));
  assert.notEqual(a, duplicateDismissKey("customer", { name: "Aren 2.3 Ag" }));
});

test("existing records open where they live; suppliers have no page", () => {
  assert.equal(duplicateCandidateHref("product", "p 1"), "/products?highlight=p%201");
  assert.equal(duplicateCandidateHref("customer", "c1"), "/customers?record=c1");
  assert.equal(duplicateCandidateHref("partner", "x"), "/dashboard/partners/x");
  assert.equal(duplicateCandidateHref("supplier", "s"), null);
});

test("DUPLICATE_WARNING is off unless set to true", () => {
  assert.equal(isDuplicateWarningEnabled({}), false);
  assert.equal(isDuplicateWarningEnabled({ DUPLICATE_WARNING: "1" }), false);
  assert.equal(isDuplicateWarningEnabled({ DUPLICATE_WARNING: " TRUE " }), true);
  assert.match(read("src/app/layout.tsx"), /<DuplicateWarningProvider enabled=\{isDuplicateWarningEnabled\(\)\}>/);
});

test("every create form shows the panel; quick-creates select the existing record", () => {
  const forms = {
    "src/components/lookups/QuickCreateDialog.tsx": /onUse=\{\(candidate\) => void takeExisting\(candidate\)\}/,
    "src/components/products/ProductForm.tsx": /\{duplicatePanel\}/,
    "src/app/customers/page.client.tsx": /entity="customer"/,
    "src/app/suppliers/page.client.tsx": /entity="supplier"/,
    "src/components/partners/PartnerFormModal.tsx": /entity="partner"/,
    "src/modules/purchases/components/QuickAddSupplierModal.tsx": /onUse=\{\(candidate\) => void takeExisting\(candidate\)\}/,
    "src/modules/purchases/components/QuickAddProductModal.tsx": /onUse=\{\(candidate\) => void takeExisting\(candidate\)\}/,
    "src/modules/sales/components/InvoiceForm.tsx": /onUse=\{\(candidate\) => void pickExistingCustomer\(candidate\)\}/,
    "src/components/products/QuickScanModal.tsx": /<DuplicateCandidatesPanel entity="product"/,
  };
  for (const [file, pattern] of Object.entries(forms)) {
    const src = read(file);
    assert.match(src, /useDuplicateCandidates\(/, file);
    assert.match(src, pattern, file);
  }
  // Editing never offers to swap to another record, and never finds itself.
  assert.match(read("src/app/customers/page.client.tsx"), /excludeId: editingCustomerId/);
  assert.match(read("src/app/customers/page.client.tsx"), /onUse=\{editingCustomerId \? undefined :/);
  assert.match(read("src/components/products/ProductForm.tsx"), /excludeId: isEditMode \? initialProduct\?\.id : null/);
  // While the flag is on, the older same-name warning (F4) gives way.
  assert.match(read("src/components/lookups/QuickCreateDialog.tsx"), /sameNameWarning=\{!duplicates\.enabled\}/);
  assert.match(read("src/components/products/ProductForm.tsx"), /duplicateCheck\.enabled \|\| isServiceCategorySelected/);
});

test("the panel never blocks saving and is announced", () => {
  const src = read("src/components/duplicates/DuplicateWarning.tsx");
  assert.match(src, /role="status"/);
  assert.match(src, /aria-live="polite"/);
  assert.match(src, /duplicates\.createAnyway/);
  assert.doesNotMatch(src, /disabled=\{.*saving/);
  assert.match(src, /supabase\.rpc\("find_duplicate_candidates"/);
});

test("migration: invoker function for all four entities, keys, grants; CI and preflight know it", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.find_duplicate_candidates\(/);
  assert.match(sql, /SECURITY INVOKER/);
  assert.doesNotMatch(sql, /SECURITY DEFINER/);
  for (const table of ["products", "customers", "suppliers", "partners"]) assert.match(sql, new RegExp(`FROM public\\.${table} `));
  assert.match(sql, /NOT coalesce\(pa\.is_deleted, false\)/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.find_duplicate_candidates\(text, text, text, text, uuid, integer\) FROM PUBLIC, anon/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/duplicate_warning\.sql/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261226100000_duplicate_warning/);
});

test("texts exist in az, en and ru", () => {
  const keys = [
    "duplicates.useThis",
    "duplicates.createAnyway",
    "duplicates.body",
    "duplicates.useFailed",
    "duplicates.selected",
    "duplicates.open",
    "duplicates.newTab",
    "duplicates.stock",
    "duplicates.balance",
    "duplicates.useThisNamed",
  ];
  for (const entity of ["product", "customer", "supplier", "partner"]) {
    keys.push(`duplicates.title.strong.${entity}`, `duplicates.title.similar.${entity}`);
  }
  for (const match of ["exact", "voen", "phone", "similar"]) keys.push(`duplicates.match.${match}`);
  for (const messages of [azMessages, enMessages, ruMessages]) {
    for (const key of keys) assert.notEqual(translate(messages, key), key, key);
  }
  assert.equal(translate(azMessages, "duplicates.createAnyway"), "Yenə də yarat");
});
