// CUR-6 (MULTI_CURRENCY): the currency of expenses, contracts and quotations, and of the invoice made from a
// quotation. The database side: supabase/tests/currency_other_documents.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { convertLineCost, savedAmount } from "../src/lib/currency/documentCurrency.ts";
import { accountOutflow, aznAmounts, splitGross } from "../src/modules/expenses/lib/expenseDocuments.ts";
import { expensesDefinition, expenseToRecord } from "../src/modules/expenses/views/expenses.ts";
import { contractsDefinition, contractToRecord } from "../src/modules/contracts/views/contracts.ts";
import { quotationAmounts, quotationColumns } from "../src/modules/crm/lib/quotationCurrency.ts";
import { quotationToInvoiceLines } from "../src/modules/crm/lib/pipeline.ts";
import { calcQuotationLine, calcQuotationTotals, calcSaleTotals } from "../src/types/database.types.ts";

const fetchers = { fetchAll: async () => [] };
const usd = { on: true, active: true, currency: "USD", rate: 1.7 };

test("an expense typed in dollars is AZN in the books, and the three amounts add up", () => {
  const { net, vat } = splitGross(59, 18);
  assert.deepEqual([net, vat], [50, 9]);
  assert.deepEqual(aznAmounts(59, vat, 1.7), { gross: 100.3, net: 85, vat: 15.3 });
  assert.deepEqual(aznAmounts(118, 18, 1), { gross: 118, net: 100, vat: 18 });
  for (const gross of [0.01, 33.33, 99.99, 1234.57]) {
    const a = aznAmounts(gross, splitGross(gross, 18).vat, 1.7321);
    assert.equal(Math.round((a.net + a.vat) * 100), Math.round(a.gross * 100));
  }
});

test("what leaves the paying account is in the account's currency", () => {
  const doc = { documentCurrency: "USD", amount: 59, azn: 100.3 };
  assert.equal(accountOutflow({ ...doc, accountCurrency: "AZN", accountRate: null }), 100.3);
  assert.equal(accountOutflow({ ...doc, accountCurrency: "USD", accountRate: null }), 59);
  assert.equal(accountOutflow({ ...doc, accountCurrency: "EUR", accountRate: 2 }), 50.15);
  assert.equal(accountOutflow({ ...doc, accountCurrency: "EUR", accountRate: null }), null);
});

test("an amount in the document currency is saved in AZN with its currency", () => {
  assert.deepEqual(savedAmount(1000, usd), { azn: 1700, currency: "USD", exchange_rate: 1.7, total_fc: 1000 });
  assert.deepEqual(savedAmount(1000, { ...usd, active: false, currency: "AZN", rate: 1 }), { azn: 1000, currency: "AZN", exchange_rate: 1, total_fc: null });
});

test("the lists show the currency only with the flag, and their sums stay AZN", () => {
  for (const [define, total] of [[expensesDefinition, "amount"], [contractsDefinition, "total_amount"]]) {
    const off = define(fetchers);
    const on = define(fetchers, true);
    assert.ok(!off.fields.some((f) => f.name === "total_fc") && !off.list.columns.includes("total_fc"));
    assert.equal(on.fields.find((f) => f.name === "total_fc").currencyField, "currency");
    assert.ok(on.list.columns.includes("total_fc") && on.list.sums.includes(total) && !on.list.sums.includes("total_fc"));
  }
  const contract = contractToRecord({ id: "1", total_amount: 1700, currency: "USD", exchange_rate: 1.7, total_fc: 1000, advance_percentage: 30 });
  assert.deepEqual([contract.currency, contract.total_fc, contract.advance_amount], ["USD", 1000, 510]);
  assert.deepEqual([contractToRecord({ id: "1", total_amount: 50 }).currency, contractToRecord({ id: "1", total_amount: 50 }).total_fc], ["AZN", null]);
  const expense = expenseToRecord({ id: "1", amount: 100.3, currency: "USD", exchange_rate: 1.7, total_fc: 59 });
  assert.deepEqual([expense.amount, expense.currency, expense.total_fc], [100.3, "USD", 59]);
  assert.equal(expenseToRecord({ id: "1", amount: 10 }).total_fc, null);
});

const item = (quantity, cost, margin) => {
  const { unitPrice, lineTotal } = calcQuotationLine(quantity, cost, margin);
  return { product_id: "p", product_code: "", product_name: "Stul", unit: "Ədəd", quantity, cost_price: cost, margin_percent: margin, unit_price: unitPrice, line_total: lineTotal };
};

test("a quotation in lira keeps its discount and tax to the cent, though the row is in AZN", () => {
  const items = [item(3, 100, 10)]; // 330
  const totals = calcQuotationTotals(items, 30.55, 18);
  const saved = quotationColumns(totals, "TRY", 0.04);
  assert.equal(saved.total_fc, 353.35);
  assert.equal(saved.total_amount, 14.13);
  const own = quotationAmounts(saved);
  assert.deepEqual([own.currency, own.discount, own.total], ["TRY", 30.55, 353.35]);
  // An AZN quotation is saved as it always was.
  assert.deepEqual(quotationColumns(totals, "AZN", 1), { total_amount: totals.total, discount: 30.55, tax: totals.tax, currency: "AZN", exchange_rate: 1, total_fc: null, discount_fc: null, tax_fc: null });
  assert.equal(quotationAmounts({ total_amount: 5, discount: 1, tax: 2 }).total, 5);
});

test("the invoice of a dollar quotation is in dollars and adds up to the quotation", () => {
  const items = [item(2, 100, 25), item(1, 50, 0)]; // 300
  const saved = quotationColumns(calcQuotationTotals(items, 30, 18), "USD", 1.7);
  const own = quotationAmounts(saved);
  const { lines } = quotationToInvoiceLines({ items, discount: own.discount, tax: own.tax });
  const saleLines = lines.map((l) => ({ ...l, discount_type: "percentage", currency: "USD", exchange_rate: own.rate }));
  assert.deepEqual(lines.map((l) => l.unit_price), [125, 50]);
  assert.equal(lines[0].discount_percent, 10);
  assert.equal(lines[0].vat_rate, 18);
  // The header totals of the invoice are AZN: 300 USD less 30.
  const header = calcSaleTotals(saleLines, [], "free", 0);
  assert.deepEqual([Math.round(header.subtotal * 100), Math.round(header.discount_total * 100)], [51000, 5100]);
});

test("a cost converted to dollars and back is the cost it was", () => {
  const start = item(1, 33.33, 20);
  const there = convertLineCost(start, 1 / 1.7, { from: "AZN", to: "USD" });
  assert.equal(there.cost_price, 19.61);
  assert.equal(convertLineCost(there, 1.7, { from: "USD", to: "AZN" }).cost_price, 33.33);
  // Typed over in dollars: converted as it is now.
  assert.equal(convertLineCost({ ...there, cost_price: 20 }, 1.7, { from: "USD", to: "AZN" }).cost_price, 34);
});
