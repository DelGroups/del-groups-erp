// VAT-U1: one VAT model for sales invoices (no official / unofficial). The inclusive math the forms show,
// the client-side guard order, the flag, and the migration's promises (off by default, server recompute in
// save_sales_invoice_draft, helpers closed). The database behaviour is checked by
// supabase/tests/vat_unified_sales.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  calcVatUnifiedTotals,
  hasReducedVat,
  roundMoney,
  vatOf,
  vatUnifiedProblem,
} from "../src/lib/finance/vatUnified.ts";
import { isVatUnifiedEnabled } from "../src/lib/features/vatUnified.ts";

const MIGRATION = "supabase/migrations/20261220100000_vat_unified_sales.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("VAT_UNIFIED is off unless exactly true", () => {
  assert.equal(isVatUnifiedEnabled({}), false);
  assert.equal(isVatUnifiedEnabled({ VAT_UNIFIED: "1" }), false);
  assert.equal(isVatUnifiedEnabled({ VAT_UNIFIED: "yes" }), false);
  assert.equal(isVatUnifiedEnabled({ VAT_UNIFIED: " TRUE " }), true);
});

test("vatOf: inclusive and on-top VAT in cents", () => {
  assert.equal(vatOf(63, 18, true), 9.61);
  assert.equal(vatOf(100, 18, false), 18);
  assert.equal(vatOf(63, 0, true), 0);
  assert.equal(vatOf(-5, 18, true), 0);
  assert.equal(roundMoney(1.005), 1.01);
});

test("63 AZN with VAT inside is 53.39 net + 9.61 VAT", () => {
  const t = calcVatUnifiedTotals([{ quantity: 1, unit_price: 63, vat_rate: 18 }]);
  assert.deepEqual(t, { subtotal: 63, discount_total: 0, vat_total: 9.61, net_total: 53.39, total: 63, top_rate: 18 });
});

test("line and global discounts shrink the VAT base; delivery carries VAT (same as the SQL test)", () => {
  const t = calcVatUnifiedTotals(
    [
      { quantity: 2, unit_price: 50, discount_percent: 10, vat_rate: 18 },
      { quantity: 1, unit_price: 10, discount_percent: 0, vat_rate: 18 },
    ],
    { globalDiscount: 10, extras: 5 }
  );
  assert.equal(t.subtotal, 110);
  assert.equal(t.discount_total, 20);
  assert.equal(t.total, 95);
  assert.equal(t.vat_total, 14.49);
  assert.equal(t.net_total, 80.51);
});

test("a line at 0 carries no VAT; all at 0 means no VAT", () => {
  const mixed = calcVatUnifiedTotals([
    { quantity: 1, unit_price: 59, vat_rate: 18 },
    { quantity: 1, unit_price: 20, vat_rate: 0 },
  ]);
  assert.equal(mixed.total, 79);
  assert.equal(mixed.vat_total, 9);
  assert.equal(mixed.net_total, 70);
  const none = calcVatUnifiedTotals([{ quantity: 2, unit_price: 10, vat_rate: 0 }]);
  assert.equal(none.vat_total, 0);
  assert.equal(none.total, 20);
  assert.equal(none.top_rate, 0);
});

test("prices without VAT add it on top", () => {
  const t = calcVatUnifiedTotals([{ quantity: 1, unit_price: 63, vat_rate: 18 }], { inclusive: false });
  assert.equal(t.vat_total, 11.34);
  assert.equal(t.total, 74.34);
  assert.equal(t.net_total, 63);
});

test("foreign-currency lines are counted in AZN", () => {
  const t = calcVatUnifiedTotals([{ quantity: 1, unit_price: 100, vat_rate: 18, currency: "USD", exchange_rate: 1.7 }]);
  assert.equal(t.total, 170);
  assert.equal(t.vat_total, 25.93);
});

test("hasReducedVat looks only at product lines", () => {
  assert.equal(hasReducedVat([{ product_id: "p", quantity: 1, unit_price: 1, vat_rate: 18 }], 18), false);
  assert.equal(hasReducedVat([{ product_id: "p", quantity: 1, unit_price: 1, vat_rate: 0 }], 18), true);
  assert.equal(hasReducedVat([{ product_id: null, quantity: 0, unit_price: 0, vat_rate: 0 }], 18), false);
  assert.equal(hasReducedVat([{ product_id: "p", quantity: 1, unit_price: 1, vat_rate: 0 }], 0), false);
});

test("guard order matches the server: legal, permission, reason", () => {
  const base = { reduced: true, legalBuyer: false, canChangeVat: true, reason: "İxrac" };
  assert.equal(vatUnifiedProblem({ ...base, reduced: false, legalBuyer: true, canChangeVat: false, reason: null }), null);
  assert.equal(vatUnifiedProblem({ ...base, legalBuyer: true }), "vat_required_legal");
  assert.equal(vatUnifiedProblem({ ...base, canChangeVat: false }), "vat_change_forbidden");
  assert.equal(vatUnifiedProblem({ ...base, reason: "   " }), "vat_reason_required");
  assert.equal(vatUnifiedProblem(base), null);
});

test("migration: off by default, recompute hooked into save, helpers closed", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /vat_unified_enabled\s+BOOLEAN\s+NOT NULL\s+DEFAULT\s+false|vat_unified_enabled BOOLEAN DEFAULT false/i);
  assert.match(sql, /IF public\.vat_unified_enabled\(\) THEN\s+PERFORM public\._vat_unified_sale_apply\(v_sale_id, v_header\);/);
  for (const code of ["vat_rate_invalid", "vat_required_legal", "vat_change_forbidden", "vat_reason_required"]) {
    assert.ok(sql.includes(code), code);
  }
  assert.match(sql, /REVOKE[^;]*_vat_unified_sale_apply\(uuid, jsonb\)[^;]*FROM[^;]*authenticated/i);
  assert.ok(!/console\.log\(\s*["']SALE_PAYLOAD_ITEMS/.test(read("src/modules/sales/lib/submitSale.ts")));
});
