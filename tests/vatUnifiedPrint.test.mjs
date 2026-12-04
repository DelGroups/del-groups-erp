// VAT-U3: with VAT_UNIFIED the outputs have no official / unofficial choice. Invoice files (PDF, Excel)
// always show the company block and net / VAT / total, the reason for less VAT goes with the notes, the
// sales and purchases screens lose the official field (VAT is a default column), and the delivery act
// picks the company template for any company customer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { invoiceExportLabels, purchaseToExportDoc, saleToExportDoc, pdfShowsCompany } from "../src/lib/export/invoiceExport.ts";
import { buildInvoiceLayout } from "../src/lib/export/invoiceLayout.ts";
import { translate } from "../src/i18n/translate.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";
import { withoutOfficialField } from "../src/lib/finance/vatUnifiedViews.ts";
import { salesDefinition, salesModel } from "../src/modules/sales/views/sales.ts";
import { purchasesDefinition, purchasesModel } from "../src/modules/purchases/views/purchases.ts";
import { chooseTemplate } from "../src/lib/deliveryAct/act.ts";
import { BRANDING, plainSaleFixture, purchaseFixture } from "./fixtures/invoiceExportFixtures.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const labelsFor = (messages) => invoiceExportLabels((key, params) => translate(messages, key, params));
const az = labelsFor(azMessages);
const options = { mode: "unofficial", locale: "en-GB" };

// 63 AZN with VAT inside (Del's example): 53.39 net + 9.61 VAT.
const unifiedSale = (overrides = {}) =>
  plainSaleFixture({
    vat_total: 9.61,
    vat_amount: 9.61,
    vat_rate: 18,
    vat_mode: "inclusive",
    total_amount: 63,
    grand_total: 63,
    subtotal: 63,
    paid_amount: 0,
    remaining_balance: 63,
    items: [{ id: "j1", product_id: "p1", product_code: "LAM-105", product_name: "Laminat", warehouse_id: "w1", warehouse_name: "Əsas anbar", quantity: 1, unit: "vərəq", unit_price: 63, discount_percent: 0, vat_rate: 18, total: 63, extra_info: "" }],
    ...overrides,
  });

test("a unified sale file shows the company, net / VAT (18%) / total, without asking for a layout", () => {
  const doc = saleToExportDoc(unifiedSale(), { branding: BRANDING, vatUnified: true });
  assert.equal(doc.vatUnified, true);
  assert.equal(pdfShowsCompany(doc, "unofficial"), true);
  const layout = buildInvoiceLayout(doc, az, options);
  assert.ok(layout.company);
  const rows = Object.fromEntries(layout.totals.map((t) => [t.key, [t.label, t.value.value]]));
  assert.deepEqual(rows.net, ["Cəmi (ƏDV-siz)", 53.39]);
  assert.deepEqual(rows.vat, ["ƏDV (18%)", 9.61]);
  assert.equal(rows.grandTotal[1], 63);
  const keys = layout.totals.map((t) => t.key);
  assert.ok(keys.indexOf("net") < keys.indexOf("vat") && keys.indexOf("vat") < keys.indexOf("grandTotal"));
});

test("flag off: the same sale keeps the old layout (no company, no net line)", () => {
  const doc = saleToExportDoc(unifiedSale(), { branding: BRANDING });
  assert.equal(doc.vatUnified, undefined);
  const layout = buildInvoiceLayout(doc, az, options);
  assert.equal(layout.company, null);
  assert.ok(!layout.totals.some((t) => t.key === "net"));
});

test("a sale without VAT shows 0%, plain 'ƏDV' and the reason with the notes", () => {
  const sale = unifiedSale({ vat_total: 0, vat_amount: 0, vat_rate: 0, vat_override_reason: "İxrac", note: "Tez çatdırın" });
  sale.items[0].vat_rate = 0;
  const doc = saleToExportDoc(sale, { branding: BRANDING, vatUnified: true });
  assert.equal(doc.lines[0].vatRate, 0);
  const layout = buildInvoiceLayout(doc, az, options);
  const vat = layout.totals.find((t) => t.key === "vat");
  assert.equal(vat.label, "ƏDV");
  assert.equal(vat.value.value, 0);
  assert.equal(layout.notes.value.text, "Tez çatdırın\nƏDV-siz satışın səbəbi: İxrac");
});

test("a unified purchase file: line rates from purchase_items.vat_rate, the purchase reason", () => {
  const p = purchaseFixture({ is_official: false, vat_override_reason: "Təchizatçı ƏDV ödəyicisi deyil" });
  p.items = p.items.map((line, i) => ({ ...line, vat_rate: i === 0 ? 0 : 18 }));
  const doc = purchaseToExportDoc(p, { branding: BRANDING, vatUnified: true });
  assert.deepEqual(doc.lines.map((l) => l.vatRate), p.items.map((_, i) => (i === 0 ? 0 : 18)));
  const layout = buildInvoiceLayout(doc, az, options);
  assert.match(layout.notes.value.text, /ƏDV-siz alışın səbəbi: Təchizatçı ƏDV ödəyicisi deyil/);
  assert.ok(layout.totals.some((t) => t.key === "net"));
});

test("the new file and print texts exist in az, en and ru", () => {
  for (const m of [azMessages, enMessages, ruMessages]) {
    for (const key of [
      "invoiceTools.export.totals.net",
      "invoiceTools.export.totals.vatRate",
      "invoiceTools.export.fields.vatReasonSale",
      "invoiceTools.export.fields.vatReasonPurchase",
      "print.totals.net",
      "print.totals.vatRate",
      "print.totals.vatPlain",
      "print.totals.vatReason",
      "deliveryAct.warnings.no_contract_company",
    ]) {
      assert.notEqual(translate(m, key), key, key);
    }
  }
});

const noOfficial = (def) => {
  const text = JSON.stringify({
    fields: def.fields.map((f) => f.name),
    filters: def.filters.map((f) => f.key),
    groupBys: def.groupBys,
    list: def.list,
    tabs: def.form.tabs,
  });
  assert.doesNotMatch(text, /official/);
};

test("sales and purchases screens without the official field; VAT is a default column", () => {
  const model = { fetchAll: async () => [], fetchOne: async () => null };
  const sales = withoutOfficialField(salesDefinition(salesModel(model)), "vat_total");
  noOfficial(sales);
  assert.ok(sales.list.columns.includes("vat_total"));
  assert.ok(!sales.list.optional.includes("vat_total"));
  const purchases = withoutOfficialField(purchasesDefinition(purchasesModel(model)), "vat_amount");
  noOfficial(purchases);
  assert.ok(purchases.list.columns.includes("vat_amount"));
  // The original definitions are untouched (flag off).
  assert.ok(salesDefinition(salesModel(model)).fields.some((f) => f.name === "is_official"));
});

test("delivery act: under VAT_UNIFIED any company customer gets the company template", () => {
  const company = { full_name: null, company_name: "ACME MMC", entity_type: "legal", director_name: null };
  const person = { full_name: "Əli", company_name: null, entity_type: "physical", director_name: null };
  const sale = { doc_no: "S-1", doc_date: "2026-12-04", is_official: false, customer_name: "ACME" };
  assert.equal(chooseTemplate({ sale, customer: company }), "informal");
  assert.equal(chooseTemplate({ sale, customer: company, vatUnified: true }), "official");
  assert.equal(chooseTemplate({ sale, customer: person, vatUnified: true }), "informal");
});

test("the print and the screens follow the flag (no official choice when it is on)", () => {
  const hook = read("src/hooks/useInvoicePrint.ts");
  // VAT-U4 may look the contract up first; the print is still the unified one, with no question.
  assert.match(hook, /if \(vatUnified\) \{[\s\S]*?setPrintPayload\(\{ data: \{ \.\.\.data, vatUnified: true \}, mode: "official" \}\);\s+return;\s+\}\s+if \(data\.isOfficial\)/);
  const exportHook = read("src/components/invoices/useInvoiceExport.tsx");
  assert.match(exportHook, /!doc\.isOfficial && !doc\.vatUnified/);
  for (const page of ["src/modules/sales/components/SalesPage.tsx", "src/modules/purchases/components/PurchasesPage.tsx"]) {
    const src = read(page);
    assert.match(src, /\.\.\.\(vatUnified\s+\? \[\]/);
    assert.match(src, /isOfficial=\{!vatUnified && /);
  }
});
