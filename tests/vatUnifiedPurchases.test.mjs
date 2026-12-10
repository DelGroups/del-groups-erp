// VAT-U2: input VAT on purchases under VAT_UNIFIED (no official / unofficial). The purchase math the form
// shows (additional expenses carry no VAT, inclusive by default, "prices exclude VAT" per invoice, FX lines)
// and the migration's promises (server recompute in save_purchase_invoice_draft, module guard, helpers
// closed). The database behaviour is checked by supabase/tests/vat_unified_purchases.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calcVatUnifiedTotals, hasReducedVat, vatUnifiedProblem } from "../src/lib/finance/vatUnified.ts";

const MIGRATION = "supabase/migrations/20261222100000_vat_unified_purchases.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const purchase = (lines, extras = 0, inclusive = true) =>
  calcVatUnifiedTotals(lines, { extras, inclusive, extrasVat: false });

test("10 × 11.80 with VAT inside: 100 net + 18 VAT (same as the SQL test)", () => {
  const t = purchase([{ quantity: 10, unit_price: 11.8, vat_rate: 18 }]);
  assert.equal(t.total, 118);
  assert.equal(t.vat_total, 18);
  assert.equal(t.net_total, 100);
});

test("additional expenses carry no VAT on a purchase and are added to the total", () => {
  const t = purchase([{ quantity: 10, unit_price: 11.8, vat_rate: 18 }], 20);
  assert.equal(t.total, 138);
  assert.equal(t.vat_total, 18);
  assert.equal(t.net_total, 120);
  // Sales keep VAT on extras (VAT-U1 default).
  assert.equal(calcVatUnifiedTotals([{ quantity: 10, unit_price: 11.8, vat_rate: 18 }], { extras: 20 }).vat_total, 21.05);
});

test("prices entered without VAT: VAT is added on top", () => {
  const t = purchase([{ quantity: 10, unit_price: 10, vat_rate: 18 }], 0, false);
  assert.deepEqual([t.total, t.vat_total, t.net_total], [118, 18, 100]);
});

test("a line without VAT adds nothing; mixed lines keep the top rate", () => {
  const t = purchase([
    { quantity: 10, unit_price: 11.8, vat_rate: 18 },
    { quantity: 10, unit_price: 10, vat_rate: 0 },
  ]);
  assert.deepEqual([t.total, t.vat_total, t.net_total, t.top_rate], [218, 18, 200, 18]);
  const none = purchase([{ quantity: 2, unit_price: 5, vat_rate: 0 }]);
  assert.deepEqual([none.total, none.vat_total, none.top_rate], [10, 0, 0]);
});

test("a USD line is converted at its rate before VAT (same as the SQL test)", () => {
  const t = purchase([{ quantity: 10, unit_price: 10, vat_rate: 18, currency: "USD", exchange_rate: 1.7 }]);
  assert.deepEqual([t.total, t.vat_total, t.net_total], [170, 25.93, 144.07]);
});

test("lower VAT on a purchase: permission, then a reason; no legal-entity rule", () => {
  const lines = [{ product_id: "p", quantity: 1, unit_price: 1, vat_rate: 0 }];
  const reduced = hasReducedVat(lines, 18);
  assert.equal(reduced, true);
  assert.equal(vatUnifiedProblem({ reduced, legalBuyer: false, canChangeVat: false, reason: "x" }), "vat_change_forbidden");
  assert.equal(vatUnifiedProblem({ reduced, legalBuyer: false, canChangeVat: true, reason: " " }), "vat_reason_required");
  assert.equal(vatUnifiedProblem({ reduced, legalBuyer: false, canChangeVat: true, reason: "not a VAT payer" }), null);
});

test("migration: purchase_items guarded, save hook behind the flag, helpers closed", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /to_regclass\('public\.purchase_items'\)/);
  assert.match(sql, /purchase_price_includes_vat BOOLEAN NOT NULL DEFAULT true/i);
  assert.match(sql, /IF public\.vat_unified_enabled\(\) THEN\s+PERFORM public\._vat_unified_purchase_apply\(v_purchase_id, v_header, v_items\);/);
  assert.match(sql, /REVOKE[^;]*_vat_unified_purchase_apply\(uuid, ?jsonb, ?jsonb\)[^;]*FROM[^;]*authenticated/i);
  assert.match(sql, /'purchase_price_includes_vat'/);
});

test("the purchase form sends the line VAT and leaves the official fields out under the flag", () => {
  const form = read("src/modules/purchases/components/PurchaseForm.tsx");
  assert.match(form, /officialFields = unifiedVat \? undefined/);
  assert.match(form, /vat_inclusive: pricesIncludeVat \? vatInclusiveForSave/);
  assert.match(form, /extrasVat: false/);
  const submit = read("src/modules/purchases/lib/submitPurchase.ts");
  assert.match(submit, /vat_rate: item\.vat_rate/);
});
