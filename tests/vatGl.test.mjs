// VAT-1: VAT split in the general ledger. The journal rules (sales / purchases, on / off, exempt), the net
// FIFO layer of inclusive purchases, the flag, and the migration's promises (off by default, the old bodies
// kept for the off path, helpers closed, re-applied after COA-2 in the suite). The database behaviour is
// checked by supabase/tests/vat_gl.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { vatGlAmount, vatGlLayerCost, vatGlPurchaseLines, vatGlSaleLines } from "../src/lib/finance/vatGl.ts";
import { isVatGlEnabled } from "../src/lib/features/vatGl.ts";

const MIGRATION = "supabase/migrations/20261213100000_vat_gl_split.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const balanced = (lines) =>
  Math.round(lines.reduce((s, l) => s + l.debit - l.credit, 0) * 100) === 0;

test("VAT_GL is off unless exactly true", () => {
  assert.equal(isVatGlEnabled({}), false);
  assert.equal(isVatGlEnabled({ VAT_GL: "1" }), false);
  assert.equal(isVatGlEnabled({ VAT_GL: "yes" }), false);
  assert.equal(isVatGlEnabled({ VAT_GL: " TRUE " }), true);
});

test("the VAT split only counts 0 < VAT < total", () => {
  assert.equal(vatGlAmount(118, 18), 18);
  assert.equal(vatGlAmount(118, 0), 0);
  assert.equal(vatGlAmount(118, -1), 0);
  assert.equal(vatGlAmount(18, 18), 0);
  assert.equal(vatGlAmount(70.8, 10.8), 10.8);
});

test("sales invoice: grand total when off, 211 / 601 net / 521 VAT when on", () => {
  assert.deepEqual(vatGlSaleLines(118, 18, false), [
    { role: "ar_customers", debit: 118, credit: 0 },
    { role: "sales_revenue", debit: 0, credit: 118 },
  ]);
  const on = vatGlSaleLines(118, 18, true);
  assert.deepEqual(on, [
    { role: "ar_customers", debit: 118, credit: 0 },
    { role: "sales_revenue", debit: 0, credit: 100 },
    { role: "vat_output", debit: 0, credit: 18 },
  ]);
  assert.ok(balanced(on));
  // Not official / exempt: no VAT on the document, no VAT line.
  assert.deepEqual(vatGlSaleLines(40, 0, true), vatGlSaleLines(40, 0, false));
});

test("purchase invoice: grand total when off, 205 net / 241 VAT / 531 when on", () => {
  assert.deepEqual(vatGlPurchaseLines(118, 18, "exclusive", false), [
    { role: "inventory_goods", debit: 118, credit: 0 },
    { role: "ap_suppliers", debit: 0, credit: 118 },
  ]);
  for (const mode of ["exclusive", "inclusive"]) {
    const on = vatGlPurchaseLines(118, 18, mode, true);
    assert.deepEqual(on, [
      { role: "inventory_goods", debit: 100, credit: 0 },
      { role: "vat_input", debit: 18, credit: 0 },
      { role: "ap_suppliers", debit: 0, credit: 118 },
    ]);
    assert.ok(balanced(on));
  }
  // vat_mode none never splits, whatever amount is stored.
  assert.deepEqual(vatGlPurchaseLines(100, 18, "none", true), vatGlPurchaseLines(100, 18, "none", false));
  assert.deepEqual(vatGlPurchaseLines(100, 0, "exclusive", true), vatGlPurchaseLines(100, 0, "exclusive", false));
});

test("FIFO layers: exclusive stays net, inclusive becomes net only with the split on", () => {
  assert.equal(vatGlLayerCost(10, 100, 18, "exclusive", true), 10);
  assert.equal(vatGlLayerCost(11.8, 118, 18, "inclusive", false), 11.8);
  assert.equal(vatGlLayerCost(11.8, 118, 18, "inclusive", true), 10);
  assert.equal(vatGlLayerCost(11.8, 47.2, 7.2, "inclusive", true), 10);
  assert.equal(vatGlLayerCost(5, 50, 0, "inclusive", true), 5);
});

test("migration: off by default, the off path keeps the COA-2 body, helpers closed", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS vat_gl_enabled BOOLEAN NOT NULL DEFAULT false/);
  // The VAT branch runs only when the setting is on and the document has VAT.
  assert.equal((sql.match(/IF public\.vat_gl_enabled\(\) THEN/g) || []).length, 2);
  assert.equal((sql.match(/IF v_vat > 0 THEN/g) || []).length, 2);
  // The off path: grand total on revenue and on inventory, exactly as COA-2.
  const coa2 = read("supabase/migrations/20261210100000_coa_roles_wiring.sql");
  for (const fn of ["post_sale_invoice_gl_journal", "post_purchase_bill_gl_journal"]) {
    const old = coa2.split(`CREATE OR REPLACE FUNCTION public.${fn}(`)[1].split("$function$")[1];
    const oldCall = old.slice(old.indexOf("RETURN public.create_journal_entry("), old.lastIndexOf("END;"));
    const now = sql.split(`CREATE OR REPLACE FUNCTION public.${fn}(`)[1].split("$function$")[1];
    const tail = now.slice(now.lastIndexOf("RETURN public.create_journal_entry("), now.lastIndexOf("END;"));
    assert.equal(tail.replace(/\s+/g, " "), oldCall.replace(/\s+/g, " "), `${fn}: off path differs from COA-2`);
  }
  for (const helper of ["_vat_gl_sale_vat(UUID, NUMERIC)", "_vat_gl_purchase_vat(UUID, NUMERIC)", "_vat_gl_net_purchase_layers(UUID, NUMERIC)"]) {
    assert.ok(sql.includes(`REVOKE ALL ON FUNCTION public.${helper} FROM PUBLIC, anon, authenticated;`), helper);
  }
  assert.match(sql, /vat_gl_history_gap[\s\S]*require_permission\('can_view_finance'\)/);
  // Layers are scaled once: only when the purchase journal is new.
  assert.match(sql, /v_new := NOT EXISTS \(SELECT 1 FROM public\.journal_entries WHERE idempotency_key = v_key\);/);
});

// TEST-1: gl_partner_tags.sql no longer re-applies migrations (the suite leaves the schema as built).
test("suite: VAT-1 checks run in CI and are re-applied after COA-2", () => {
  const ci = read(".github/workflows/db-baseline.yml");
  assert.match(ci, /supabase\/tests\/vat_gl\.sql/);
  for (const p of ["supabase/tests/coa_roles.sql", "supabase/tests/vat_gl.sql"]) {
    assert.match(read(p), /\ir \.\.\/migrations\/20261213100000_vat_gl_split\.sql/, p);
  }
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261213100000_vat_gl_split/);
});
