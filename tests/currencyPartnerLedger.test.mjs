// CUR-5 (MULTI_CURRENCY): a payment in its invoice's currency settles at the invoice's rate, balances per currency,
// reports in AZN, the immediate purchase. The database side: supabase/tests/currency_partner_ledger.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkPayment, documentSettlement, entryPreview, lineTarget, setLineForeign, settledAzn } from "../src/lib/payments/paymentLines.ts";
import { buildStatementSheet, mapPartnerStatement, visibleSubtotals } from "../src/lib/reports/partnerStatement.ts";
import { foreignBalanceText, mapPartyCurrencyBalance } from "../src/lib/partners/partyBalances.ts";
import { lineAznMultiplier } from "../src/types/database.types.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const usd = (amountFc, rate, over = {}) => ({ key: "u", accountId: "usd", method: "transfer", amount: Math.round(amountFc * rate * 100) / 100, amountFc, rate, currency: "USD", note: null, ...over });
const azn = (amount) => ({ key: "a", accountId: "azn", method: "cash", amount, note: null });
const S = { currency: "USD", rate: 1.7 };

test("the booking rate of an invoice: its two totals, else its rate; none for AZN", () => {
  assert.deepEqual(documentSettlement({ currency: "usd", exchange_rate: 1.71, total_fc: 118 }, 200.6), S);
  assert.deepEqual(documentSettlement({ currency: "USD", exchange_rate: 1.7, total_fc: null }, 200.6), S);
  for (const doc of [{ currency: "AZN", exchange_rate: 1 }, { currency: null }, {}, { currency: "USD", exchange_rate: 0 }]) assert.equal(documentSettlement(doc, 100), null);
});

test("dollars settle a dollar invoice at its rate; anything else at its AZN", () => {
  assert.equal(settledAzn([usd(50, 1.8)], 200.6, S), 85);
  assert.equal(settledAzn([usd(50, 1.8)], 200.6, null), 90);
  assert.equal(settledAzn([usd(50, 1.8, { currency: "EUR" })], 200.6, S), 90);
  assert.equal(settledAzn([usd(100, 1.75), azn(30.6)], 200.6, S), 200.6);
  assert.equal(settledAzn([usd(47.06, 1.7)], 80.01, S), 80.01, "a cent of rounding closes the invoice");
  assert.equal(settledAzn([], 80, S), 0);
});

test("the form: the whole invoice in dollars, whatever the rate of the day", () => {
  const line = setLineForeign(usd(0, 1, { amount: 200.6, amountFc: null, rate: null }), { rate: 1.8 }, 200.6, S);
  assert.deepEqual([line.amountFc, line.amount], [118, 212.4]);
  const at = (lines) => checkPayment(lines, { direction: "in", openBalance: 200.6, allowAdvance: false, currency: "AZN", paymentDate: "2026-12-10", today: "2026-12-10", settlement: S });
  assert.equal(at([line]).totals.remaining, 0);
  assert.equal(at([line]).totals.totalAzn, 212.4);
  assert.ok(!at([line]).issues.includes("overpay"));
  assert.ok(at([usd(120, 1.6)]).issues.includes("overpay"), "192 AZN, but 204 AZN of the invoice");
  assert.equal(lineTarget([usd(100, 1.75), { ...azn(30.6) }], "a", 200.6, S), 30.6);
});

test("the entry preview shows the gain or loss of a receipt and of a payment", () => {
  const p = (direction, total, settled) =>
    entryPreview({ direction, counterpartyCode: "X", lines: [azn(total)], totalAzn: total, settledAzn: settled, fxLabels: { gain: "gain", loss: "loss" }, fxCodes: {}, accounts: [], openBalance: 500 })
      .filter((r) => r.label === "gain" || r.label === "loss")
      .map((r) => `${r.side} ${r.label} ${r.amount}`);
  assert.deepEqual(p("in", 90, 85), ["Kt gain 5"]);
  assert.deepEqual(p("in", 108.8, 115.6), ["Dt loss 6.8"]);
  assert.deepEqual(p("out", 205, 197), ["Dt loss 8"]);
  assert.deepEqual(p("out", 34.2, 35.46), ["Kt gain 1.26"]);
});

const raw = { partner: { id: "1", name: "A", is_customer: true }, from: "2026-12-01", to: "2026-12-31", side: "net", opening_balance: 0, closing_balance: 100.3, lines: [],
  currencies: [{ currency_code: "USD", debit: 0, credit: 100.3, net_fc: -59, opening: 200.6, opening_fc: 118, closing: 100.3, closing_fc: 59 }] };

test("the statement: balances per currency only with the flag", () => {
  const s = mapPartnerStatement(raw);
  assert.deepEqual(s.currencies[0], { currencyCode: "USD", debit: 0, credit: 100.3, netFc: -59, opening: 200.6, openingFc: 118, closing: 100.3, closingFc: 59 });
  assert.equal(visibleSubtotals(s).length, 0);
  assert.equal(visibleSubtotals(s, true).length, 1);
  assert.equal(visibleSubtotals({ currencies: [{ ...s.currencies[0], currencyCode: "AZN" }] }, true).length, 0);
  const old = mapPartnerStatement({ ...raw, currencies: [{ currency_code: "USD", debit: 1, credit: 0, net_fc: 1 }] });
  assert.equal(old.currencies[0].closingFc, 0, "a database without the new keys");
  const cols = new Proxy({}, { get: (_, k) => String(k) });
  const labels = (extra) => new Proxy({ cols, typeName: String, ...extra }, { get: (t, k) => (k in t ? t[k] : k === "currencyBalances" ? undefined : String(k)) });
  const text = (extra) => JSON.stringify(buildStatementSheet(s, labels(extra)).rows);
  assert.ok(!text({}).includes("Son qalıq"));
  assert.ok(text({ currencyBalances: { opening: "Əvvəl", closing: "Son qalıq", closingAzn: "Son qalıq, AZN" } }).includes("Son qalıq, AZN"));
});

test("the counterparty card: the foreign part of a balance", () => {
  const rows = [
    { currency_code: "AZN", receivable_fc: 50, payable_fc: 0 },
    { currency_code: "USD", receivable_fc: "118", payable_fc: null },
    { currency_code: "EUR", receivable_fc: -5, payable_fc: 0 },
  ].map(mapPartyCurrencyBalance);
  assert.equal(foreignBalanceText(rows, "receivableFc", (n, c) => `${n} ${c}`), "118 USD, -5 EUR");
  assert.equal(foreignBalanceText(rows, "payableFc", (n, c) => `${n} ${c}`), null);
  assert.equal(mapPartyCurrencyBalance({}), null);
  for (const m of [azMessages, enMessages, ruMessages]) assert.match(m.partyScreen.card.inCurrency, /\{amounts\}/);
});

test("reports count foreign lines in AZN; the immediate purchase sends its currency", () => {
  assert.deepEqual([lineAznMultiplier({ currency: "USD", exchange_rate: 1.7 }), lineAznMultiplier({ currency: null, exchange_rate: 3 }), lineAznMultiplier({ currency: "USD", exchange_rate: null })], [1.7, 1, 1]);
  assert.match(read("src/modules/sales/lib/fetchSalesReport.ts"), /\* lineAznMultiplier\(item\)/);
  assert.equal((read("src/lib/assistant/insights/tools.ts").match(/\* rate,/g) ?? []).length, 2);
  const src = read("src/modules/purchases/lib/submitPurchase.ts");
  const build = src.slice(src.indexOf("function buildCreatePurchasePayload"), src.indexOf("async function applyPostedMetricReceipts"));
  assert.match(build, /currency: payload\.header\.currency \|\| "AZN"/);
  assert.match(build, /currency: item\.currency \|\| "AZN"/);
});
