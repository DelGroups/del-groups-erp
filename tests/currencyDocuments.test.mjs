// CUR-4 (MULTI_CURRENCY): one currency and rate per invoice. The line currency, the converted prices, "VAT
// included" in the document currency, and what is printed, exported and sent to the tax office. The database
// side (a USD sale and a EUR purchase posted in AZN) is checked by supabase/tests/currency_documents.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  convertLinePrice,
  documentCurrency,
  documentTotalFc,
  documentTotalText,
  fromAzn,
  inDocumentCurrency,
  linesCurrency,
  totalFromAzn,
  withDocumentCurrency,
} from "../src/lib/currency/documentCurrency.ts";
import { calcVatInclusiveTotals, linesForVatSwitch } from "../src/lib/finance/vatUnified.ts";
import { saleToEQaime, purchaseToEQaime } from "../src/lib/tax/eQaimeDocuments.ts";
import { mapSaleToInvoicePrint } from "../src/modules/sales/lib/mapSaleToInvoicePrint.ts";
import { purchaseToExportDoc } from "../src/lib/export/invoiceExport.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";
import { BRANDING, plainSaleFixture, purchaseFixture } from "./fixtures/invoiceExportFixtures.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const line = (over = {}) => ({ product_id: "p", quantity: 1, unit_price: 100, currency: "AZN", exchange_rate: 1, ...over });

test("the currency of an invoice is the one its lines share; different ones are mixed", () => {
  assert.deepEqual(linesCurrency([]), { kind: "one", currency: "AZN", rate: 1 });
  assert.deepEqual(linesCurrency([line(), line({ exchange_rate: 3 })]), { kind: "one", currency: "AZN", rate: 1 });
  assert.deepEqual(linesCurrency([line({ currency: "USD", exchange_rate: 1.7 }), line({ product_id: "", currency: "AZN" })]), { kind: "one", currency: "USD", rate: 1.7 }, "an empty line does not count");
  assert.equal(linesCurrency([line(), line({ currency: "USD", exchange_rate: 1.7 })]).kind, "mixed");
  assert.equal(linesCurrency([line({ currency: "USD", exchange_rate: 1.7 }), line({ currency: "USD", exchange_rate: 1.8 })]).kind, "mixed", "two rates");
});

test("the header currency goes on every line, and the same array comes back when nothing changes", () => {
  const lines = [line(), line()];
  assert.equal(withDocumentCurrency(lines, "AZN", 1), lines);
  const usd = withDocumentCurrency(lines, "USD", 1.7);
  assert.deepEqual(usd.map((l) => [l.currency, l.exchange_rate]), [["USD", 1.7], ["USD", 1.7]]);
  assert.equal(withDocumentCurrency(usd, "USD", 1.7), usd);
  assert.deepEqual(inDocumentCurrency(usd).map((l) => [l.currency, l.exchange_rate]), [["AZN", 1], ["AZN", 1]]);
});

test("AZN amounts in the document currency; small amounts keep four decimals", () => {
  assert.equal(fromAzn(170, 1.7), 100);
  assert.equal(fromAzn(100, 1.7), 58.82);
  assert.equal(fromAzn(0.5, 1.7), 0.2941);
  assert.equal(totalFromAzn(0.5, 1.7), 0.29);
  assert.equal(fromAzn(10, null), 10);
});

test("changing the currency converts the price and a fixed discount, and changing back gives exactly the old ones", () => {
  const azn = line({ unit_price: 99.99, discount_type: "fixed", discount_percent: 10 });
  const usd = convertLinePrice(azn, 1 / 1.7, { from: "AZN", to: "USD" });
  assert.equal(usd.unit_price, 58.82);
  assert.equal(usd.discount_percent, 5.88);
  const back = convertLinePrice(usd, 1.7, { from: "USD", to: "AZN" });
  assert.equal(back.unit_price, 99.99);
  assert.equal(back.discount_percent, 10);
  const edited = convertLinePrice({ ...usd, unit_price: 60 }, 1.7, { from: "USD", to: "AZN" });
  assert.equal(edited.unit_price, 102, "a price typed in dollars is converted");
  assert.equal(convertLinePrice(line({ discount_type: "percentage", discount_percent: 5 }), 2, { from: "AZN", to: "USD" }).discount_percent, 5);
});

test("prices that include VAT are split in the document currency", () => {
  const [net] = linesForVatSwitch([line({ currency: "EUR", exchange_rate: 2, unit_price: 118, quantity: 10 })], true, 18, (l) => l);
  assert.equal(net.unit_price, 100);
  const fc = calcVatInclusiveTotals(inDocumentCurrency([{ ...net, vat_rate: 18 }]), { extras: 0, extrasVat: false });
  assert.deepEqual([fc.net_total, fc.vat_total, fc.total], [1000, 180, 1180]);
  const azn = calcVatInclusiveTotals([{ ...net, vat_rate: 18 }], { extras: 0, extrasVat: false });
  assert.deepEqual([azn.net_total, azn.vat_total, azn.total], [2000, 360, 2360]);
});

test("a saved invoice: its total in its currency, nothing for AZN", () => {
  assert.deepEqual(documentCurrency({ currency: "usd", exchange_rate: 1.7 }), { currency: "USD", rate: 1.7, foreign: true });
  assert.equal(documentCurrency({ currency: null }).foreign, false);
  assert.equal(documentCurrency({ currency: "USD", exchange_rate: 0 }).foreign, false);
  assert.equal(documentTotalFc({ currency: "USD", exchange_rate: 1.7, total_fc: 100.01 }, 170), 100.01);
  assert.equal(documentTotalFc({ currency: "USD", exchange_rate: 1.7 }, 170), 100, "no stored total: at the rate");
  assert.equal(documentTotalFc({ currency: "AZN" }, 170), null);
  assert.equal(documentTotalText({ currency: "EUR", exchange_rate: 2 }, 100), "50.00 EUR");
});

const usdSale = (over = {}) => {
  const base = plainSaleFixture();
  return plainSaleFixture({
    currency: "USD",
    exchange_rate: 1.7,
    total_fc: 100,
    items: [{ ...base.items[0], quantity: 1, unit_price: 100, total: 100, currency: "USD", exchange_rate: 1.7 }],
    ...over,
  });
};

test("a USD sale prints in dollars with its AZN total", () => {
  const print = mapSaleToInvoicePrint(usdSale());
  assert.equal(print.currency, "USD");
  assert.deepEqual([print.subtotal, print.grandTotal, print.remainingBalance, print.aznTotal, print.exchangeRate], [100, 100, 100, 170, 1.7]);
  assert.equal(print.lines[0].unitPrice, 100);
  const azn = mapSaleToInvoicePrint(plainSaleFixture());
  assert.equal(azn.currency, "AZN");
  assert.equal(azn.aznTotal, undefined);
});

test("a EUR purchase exports in euros with its AZN total", () => {
  const doc = purchaseToExportDoc(
    purchaseFixture({
      currency: "EUR",
      exchange_rate: 2,
      total_fc: 1180,
      total_amount: 2360,
      subtotal_amount: 2000,
      vat_amount: 360,
      paid_amount: 0,
      debt_amount: 2360,
      additional_expenses: [],
      items: [{ id: "l1", product_id: "p1", product_code: "A", product_name: "A", quantity: 10, unit: "m", unit_price: 100, total: 1000, currency: "EUR", exchange_rate: 2 }],
    }),
    { branding: BRANDING }
  );
  assert.equal(doc.currency, "EUR");
  assert.equal(doc.exchangeRate, 2);
  assert.equal(doc.lines[0].currency, null, "the line is in the invoice's currency");
  assert.deepEqual(doc.totals, { subtotal: 1000, discount: 0, vat: 180, extraCosts: 0, grandTotal: 1180, paid: 0, remaining: 1180, azn: 2360 });
});

test("e-Qaimə always goes in AZN at the document's rate", () => {
  const sale = saleToEQaime(usdSale(), BRANDING, "1234567890");
  assert.equal(sale.currency, "AZN");
  assert.equal(sale.lines[0].lineNet, 170);
  assert.equal(sale.lines[0].unitPrice, 170);
  const purchase = purchaseToEQaime(purchaseFixture({ items: [{ id: "l", product_id: "p", product_code: "A", product_name: "A", quantity: 10, unit: "m", unit_price: 1.2345, total: 12.35, currency: "EUR", exchange_rate: 2 }] }), BRANDING, "1234567890");
  assert.equal(purchase.lines[0].lineNet, 24.7);
  assert.equal(purchase.lines[0].unitPrice, 2.469);
});

test("the forms hide the line currency and save the header currency only behind the flag", () => {
  for (const path of ["src/modules/sales/components/InvoiceForm.tsx", "src/modules/purchases/components/PurchaseForm.tsx", "src/modules/polywood/components/MixedDimensionalInvoiceForm.tsx"]) {
    const form = read(path);
    assert.match(form, /<DocumentCurrencyFields/, path);
    assert.match(form, /doc\.rateMissing/, path);
  }
  assert.match(read("src/modules/sales/components/InvoiceForm.tsx"), /hideCurrency=\{doc\.on\}/);
  assert.match(read("src/modules/purchases/components/PurchaseForm.tsx"), /hideCurrency=\{doc\.on\}/);
  assert.match(read("src/components/invoices/useDocumentCurrency.ts"), /const on = useMultiCurrency\(\)/);
});

test("the texts exist in every language", () => {
  for (const m of [azMessages, enMessages, ruMessages]) {
    for (const key of ["inAzn", "rateMissing", "rateInvalid", "mixed", "total", "aznTotal"]) assert.ok(m.currency.document[key], key);
  }
});

test("the database test runs in CI", () => {
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/currency_documents\.sql/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261231200000/);
});
