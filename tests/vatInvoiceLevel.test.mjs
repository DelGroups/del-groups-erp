// VAT-U5: one VAT rate per invoice under VAT_UNIFIED. The rate sits in the totals box ("ƏDV %", company rate
// by default, any 0–100), with a "prices include VAT" switch (off by default: VAT on top). No per-line VAT
// column and no "ƏDV-siz" option. The database side is checked by supabase/tests/vat_invoice_level.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  calcVatUnifiedTotals,
  hasReducedVat,
  parseInvoiceVatRate,
  savedInvoiceVatRate,
  savedPricesIncludeVat,
  withInvoiceVatRate,
} from "../src/lib/finance/vatUnified.ts";
import { invoiceExportLabels, saleToExportDoc, purchaseToExportDoc } from "../src/lib/export/invoiceExport.ts";
import { buildInvoiceLayout } from "../src/lib/export/invoiceLayout.ts";
import { translate } from "../src/i18n/translate.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";
import { BRANDING, plainSaleFixture, purchaseFixture } from "./fixtures/invoiceExportFixtures.mjs";

const MIGRATION = "supabase/migrations/20261224100000_vat_invoice_level.sql";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const FORMS = [
  "src/modules/sales/components/InvoiceForm.tsx",
  "src/modules/purchases/components/PurchaseForm.tsx",
  "src/modules/polywood/components/MixedDimensionalInvoiceForm.tsx",
];

test("the typed rate: 0–100, two decimals, comma or %; anything else is refused", () => {
  assert.equal(parseInvoiceVatRate("18"), 18);
  assert.equal(parseInvoiceVatRate(" 8,5 "), 8.5);
  assert.equal(parseInvoiceVatRate("18%"), 18);
  assert.equal(parseInvoiceVatRate("8.004"), 8);
  assert.equal(parseInvoiceVatRate("0"), 0);
  assert.equal(parseInvoiceVatRate("100"), 100);
  assert.equal(parseInvoiceVatRate(12), 12);
  for (const bad of ["", "  ", "101", "-1", "abc", "1e2", "18 5", null, undefined]) {
    assert.equal(parseInvoiceVatRate(bad), null, String(bad));
  }
});

test("Del's examples: 63 with VAT on top is 74.34; with VAT inside it is 53.39 + 9.61", () => {
  const lines = withInvoiceVatRate([{ quantity: 1, unit_price: 63, vat_rate: 0 }], 18);
  const onTop = calcVatUnifiedTotals(lines, { inclusive: false });
  assert.deepEqual([onTop.net_total, onTop.vat_total, onTop.total], [63, 11.34, 74.34]);
  const inside = calcVatUnifiedTotals(lines, { inclusive: true });
  assert.deepEqual([inside.net_total, inside.vat_total, inside.total], [53.39, 9.61, 63]);
});

test("the invoice rate goes to every line; below the company rate counts as reduced", () => {
  const lines = withInvoiceVatRate(
    [
      { product_id: "a", quantity: 1, unit_price: 100, vat_rate: 18 },
      { product_id: "b", quantity: 2, unit_price: 50, vat_rate: 0 },
    ],
    8
  );
  assert.deepEqual(lines.map((l) => l.vat_rate), [8, 8]);
  const t = calcVatUnifiedTotals(lines, { inclusive: false });
  assert.deepEqual([t.net_total, t.vat_total, t.total, t.top_rate], [200, 16, 216, 8]);
  assert.equal(hasReducedVat(lines, 18), true);
  assert.equal(hasReducedVat(withInvoiceVatRate(lines, 20), 18), false);
  assert.equal(hasReducedVat(withInvoiceVatRate(lines, 18), 18), false);
});

test("reopening a saved invoice: header rate, else the highest line, else 0 with a reason, else the company rate", () => {
  assert.equal(savedInvoiceVatRate({ headerRate: 8, lineRates: [18, 8] }), 8);
  assert.equal(savedInvoiceVatRate({ headerRate: null, lineRates: [0, 18, 7] }), 18);
  assert.equal(savedInvoiceVatRate({ headerRate: "0", lineRates: [0, 0], reason: "ixrac" }), 0);
  assert.equal(savedInvoiceVatRate({ headerRate: null, lineRates: [0], reason: "ixrac" }), 0);
  assert.equal(savedInvoiceVatRate({ headerRate: null, lineRates: [] }), null);
  assert.equal(savedInvoiceVatRate({ headerRate: null, lineRates: [null, undefined] }), null);
  assert.equal(savedPricesIncludeVat("inclusive"), true);
  assert.equal(savedPricesIncludeVat("exclusive"), false);
  assert.equal(savedPricesIncludeVat("none"), null);
  assert.equal(savedPricesIncludeVat(null), null);
});

test("no per-line VAT control or 'without VAT' option is left in the forms", () => {
  for (const file of FORMS) {
    const src = read(file);
    assert.doesNotMatch(src, /lineNoVat|lineVat|removeVat|restoreVat|vatZero|onRemoveVat|vatRates=/, file);
    assert.match(src, /onRateChange=\{handleInvoiceVatRateChange\}/, file);
    assert.match(src, /onPriceIncludesVatChange=\{setPricesIncludeChoice\}/, file);
  }
  assert.doesNotMatch(read("src/modules/sales/components/SalesLinesGrid.tsx"), /lineNoVat|vatRates/);
  assert.doesNotMatch(read("src/modules/purchases/components/PurchaseLinesGrid.tsx"), /lineNoVat|vatRates/);
  // The sales grid hides its VAT column under VAT_UNIFIED.
  assert.match(read("src/modules/sales/components/InvoiceForm.tsx"), /hideVat=\{unifiedVat\}/);
});

test("the forms send the invoice rate and the price mode to the database", () => {
  const sale = read("src/modules/sales/components/InvoiceForm.tsx");
  assert.match(sale, /vat_rate: invoiceVatRate,[\s\S]{0,200}prices_include_vat: false,\s*vat_inclusive: pricesIncludeVat \?/);
  const poly = read("src/modules/polywood/components/MixedDimensionalInvoiceForm.tsx");
  assert.match(poly, /vat_rate: invoiceVatRate,[\s\S]{0,200}prices_include_vat: false,\s*vat_inclusive: pricesIncludeVat \?/);
  const purchase = read("src/modules/purchases/components/PurchaseForm.tsx");
  assert.match(purchase, /vat_rate: invoiceVatRate,/);
  assert.match(purchase, /prices_include_vat: false,\s*vat_inclusive: pricesIncludeVat \?/);
  // A rate below the company rate goes through the permission / reason check, never straight in.
  for (const file of FORMS) {
    assert.match(read(file), /requestVatChange\(\(\) => setInvoiceVatChoice\(rate\)\)/, file);
  }
});

test("the totals box: one rate input and the prices-include switch, no remove / restore buttons", () => {
  const src = read("src/components/invoices/VatUnifiedSummary.tsx");
  assert.match(src, /parseInvoiceVatRate\(draft\)/);
  assert.match(src, /<Switch/);
  assert.match(src, /invoice\.vatUnified\.pricesInclude/);
  assert.doesNotMatch(src, /removeVat|restoreVat|<select/);
});

test("PDF / Excel under VAT_UNIFIED: no per-line VAT column, the rate is in the totals", () => {
  const labels = invoiceExportLabels((key, params) => translate(enMessages, key, params));
  const options = { mode: "unofficial", locale: "en-GB" };
  for (const doc of [
    saleToExportDoc(plainSaleFixture(), { branding: BRANDING, vatUnified: true }),
    purchaseToExportDoc(purchaseFixture(), { branding: BRANDING, vatUnified: true }),
  ]) {
    const layout = buildInvoiceLayout(doc, labels, options);
    assert.ok(!layout.columns.some((c) => c.key === "vat"), doc.kind);
  }
  const off = buildInvoiceLayout(saleToExportDoc(plainSaleFixture(), { branding: BRANDING }), labels, options);
  assert.ok(off.columns.some((c) => c.key === "vat"));
});

test("migration: company defaults become 'VAT on top'; header rate 0–100 applied to every line", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /ALTER COLUMN sales_price_includes_vat SET DEFAULT false/);
  assert.match(sql, /ALTER COLUMN purchase_price_includes_vat SET DEFAULT false/);
  assert.match(sql, /UPDATE public\.company_settings/);
  assert.match(sql, /vat_rate_invalid/);
  assert.match(sql, /UPDATE public\.sale_items/);
  assert.match(sql, /to_regclass\('public\.purchase_items'\)/);
  assert.match(sql, /prices_include_vat/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/vat_invoice_level\.sql/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261224100000_vat_invoice_level/);
});

test("texts exist in az, en and ru", () => {
  const keys = ["invoice.vatUnified.rateLabel", "invoice.vatUnified.rateInvalid", "invoice.vatUnified.pricesInclude"];
  for (const messages of [azMessages, enMessages, ruMessages]) {
    for (const key of keys) assert.notEqual(translate(messages, key), key, key);
  }
  assert.equal(translate(azMessages, "invoice.vatUnified.pricesInclude"), "Qiymətlərə ƏDV daxildir");
  assert.equal(translate(azMessages, "invoice.vatUnified.rateLabel"), "ƏDV %");
});
