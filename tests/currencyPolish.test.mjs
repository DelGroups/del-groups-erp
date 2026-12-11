import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { quotationToInvoiceLines, quotationVatRate, quoteVatNeed } from "../src/modules/crm/lib/pipeline.ts";
import { saleToRecord, salesDefinition, salesModel } from "../src/modules/sales/views/sales.ts";
import { azMessages } from "../src/i18n/messages/az.ts";
import { enMessages } from "../src/i18n/messages/en.ts";
import { ruMessages } from "../src/i18n/messages/ru.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the VAT rate of a quotation survives the cent rounding of its tax", () => {
  assert.equal(quotationVatRate(52.92, 9.53), 18);
  assert.equal(quotationVatRate(52.92, 52.92 * 0.18), 18);
  assert.equal(quotationVatRate(1000, 85), 8.5);
  assert.equal(quotationVatRate(52.92, 0), 0);
  assert.equal(quotationVatRate(0, 5), 0);
  assert.ok(quotationVatRate(0.5, 0.005) > 0);
  const item = { product_id: "p", product_code: "A", product_name: "X", unit: "m", quantity: 2, cost_price: 1, margin_percent: 0, unit_price: 26.46, line_total: 52.92 };
  assert.equal(quotationToInvoiceLines({ items: [item], discount: 0, tax: 0 }).lines[0].vat_rate, 0);
});

test("a quotation below the company VAT never becomes an invoice with more VAT unasked", () => {
  const base = { companyRate: 18, legalBuyer: false, canChangeVat: true };
  assert.equal(quoteVatNeed({ ...base, rate: 18 }), null);
  assert.equal(quoteVatNeed({ ...base, rate: 20 }), null);
  assert.equal(quoteVatNeed({ ...base, rate: 0 }), "reason");
  assert.equal(quoteVatNeed({ ...base, rate: 0, canChangeVat: false }), "noPermission");
  assert.equal(quoteVatNeed({ ...base, rate: 8, legalBuyer: true }), "legalBuyer");
  assert.equal(quoteVatNeed({ ...base, rate: 0, companyRate: 0, legalBuyer: true }), null);
  for (const m of [azMessages, enMessages, ruMessages]) for (const key of ["vatTitle", "vat_legalBuyer", "vat_noPermission", "vatConfirm"]) assert.ok(m.crm.pipeline.invoice[key], key);
});

test("the sales list and page show the total in the invoice's currency, only with MULTI_CURRENCY", () => {
  const row = { id: "1", status: "posted", total_amount: 106.15, paid_amount: 0, remaining_balance: 106.15, currency: "USD", exchange_rate: 1.7, total_fc: 62.45 };
  assert.equal(saleToRecord(row).total_fc, 62.45);
  assert.equal(saleToRecord({ ...row, total_fc: null }).total_fc, 62.44);
  assert.equal(saleToRecord({ ...row, currency: "AZN", total_fc: null }).total_fc, null);
  const model = salesModel({ fetchAll: async () => [], fetchOne: async () => null });
  const off = salesDefinition(model);
  assert.ok(!off.fields.some((f) => f.name === "total_fc") && !off.list.columns.includes("total_fc"));
  const on = salesDefinition(model, true);
  assert.equal(on.fields.find((f) => f.name === "total_fc").currencyField, "currency");
  assert.equal(on.list.columns.indexOf("total_fc"), on.list.columns.indexOf("total_amount") + 1);
  assert.ok(on.form.fields.includes("total_fc") && !on.list.sums.includes("total_fc"));
});

test("labels name the document's or the account's currency", () => {
  for (const m of [azMessages, enMessages, ruMessages]) {
    for (const text of [m.invoice.globalDiscount, m.cashBank.initialBalance]) {
      assert.match(text, /\{currency\}/);
      assert.doesNotMatch(text, /AZN/);
    }
  }
  assert.equal(read("src/modules/sales/components/InvoiceForm.tsx").match(/t\("invoice\.globalDiscount", \{ currency: shownCurrency \}\)/g).length, 3);
  assert.doesNotMatch(read("src/modules/sales/components/InvoiceForm.tsx"), /t\("invoice\.globalDiscount"\)/);
});
