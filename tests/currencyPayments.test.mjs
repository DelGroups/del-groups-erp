// CUR-2 (MULTI_CURRENCY): payments, transfers and opening balances on foreign-currency accounts. Rates,
// rounding, the exchange difference of a transfer, the account statement, and what goes to the database. The
// database side is checked by supabase/tests/currency_payments.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { accountStatement, aznToFc, fcToAzn, fcTolerance, rateFromQuote, transferAmountIn, transferFx } from "../src/lib/currency/fx.ts";
import { checkPayment, foreignCurrency, initialPaymentLines, lineTarget, paymentLinesPayload, setLineAccount, setLineForeign } from "../src/lib/payments/paymentLines.ts";
import { validateTransferForm } from "../src/lib/finance/cashTransfer.ts";
import { computeAccountLedgerBalances, mapUnifiedLedgerRow } from "../src/lib/finance/unifiedLedger.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const USD = { id: "usd", name: "Bank USD", type: "Bank", currency: "USD" };
const AZN = { id: "azn", name: "Kassa", type: "Kassa", currency: "AZN" };
const line = (over = {}) => ({ key: "k", accountId: "azn", method: "cash", amount: 0, note: null, ...over });

test("an amount in another currency in AZN, to the cent", () => {
  assert.equal(fcToAzn(100, 1.7), 170);
  assert.equal(fcToAzn(33.33, 1.7023), 56.74);
  assert.equal(fcToAzn(5_000_000, 0.0000023), 11.5);
  for (const bad of [[null, 1.7], [0, 1.7], [-5, 1.7], [100, null], [100, 0]]) assert.equal(fcToAzn(...bad), 0);
});

test("dollars pay an AZN debt to the cent, and only within the rounding of one cent of a dollar", () => {
  assert.equal(aznToFc(100, 1.7), 58.82);
  assert.equal(fcToAzn(58.82, 1.7), 99.99);
  assert.equal(fcToAzn(58.82, 1.7, 100), 100);
  assert.equal(fcToAzn(58.8, 1.7, 100), 99.96, "two cents less is a part payment");
  assert.equal(fcToAzn(58.82, 1.7, null), 99.99);
  assert.ok(fcTolerance(1.7) < 0.02);
  // Every debt up to 20 AZN can be paid exactly at an ordinary rate.
  for (let c = 1; c <= 2000; c++) {
    const debt = c / 100;
    const fc = aznToFc(debt, 1.7);
    if (fc > 0) assert.equal(fcToAzn(fc, 1.7, debt), debt, String(debt));
  }
});

test("a typed rate is per 1, 100 or 1 000 000 units", () => {
  assert.equal(rateFromQuote("USD", 1.7), 1.7);
  assert.equal(rateFromQuote("RUB", 2.1), 0.021);
  assert.equal(rateFromQuote("IRR", 2.3), 0.0000023);
  for (const bad of [null, 0, -1]) assert.equal(rateFromQuote("USD", bad), null);
});

test("transfer: the rate from the two amounts, the AZN values and the difference", () => {
  // 1000 USD (1.70) sold for 1690 AZN: a loss of 10.
  const sell = transferFx({ currency: "USD", amount: 1000, rate: 1.7 }, { currency: "AZN", amount: 1690, rate: null });
  assert.deepEqual(sell, { quote: { base: "USD", units: 1, value: 1.69, other: "AZN" }, aznOut: 1700, aznIn: 1690, difference: -10 });
  // 1720 AZN for 1000 USD: the dollars are worth 1700, a loss of 20; for 1690 AZN a gain of 10.
  const buy = transferFx({ currency: "AZN", amount: 1720, rate: null }, { currency: "USD", amount: 1000, rate: 1.7 });
  assert.equal(buy.difference, -20);
  assert.deepEqual(buy.quote, { base: "USD", units: 1, value: 1.72, other: "AZN" });
  assert.equal(transferFx({ currency: "AZN", amount: 1690, rate: null }, { currency: "USD", amount: 1000, rate: 1.7 }).difference, 10);
  // Two foreign currencies.
  const cross = transferFx({ currency: "EUR", amount: 100, rate: 2 }, { currency: "USD", amount: 116, rate: 1.7 });
  assert.deepEqual([cross.aznOut, cross.aznIn, cross.difference], [200, 197.2, -2.8]);
  assert.deepEqual(cross.quote, { base: "EUR", units: 1, value: 1.16, other: "USD" });
});

test("transfer without a rate: the AZN side gives it; two foreign sides have no difference to show", () => {
  const one = transferFx({ currency: "IRR", amount: 10_000_000, rate: null }, { currency: "AZN", amount: 20, rate: null });
  assert.deepEqual([one.aznOut, one.aznIn, one.difference], [20, 20, 0]);
  assert.equal(one.quote.units, 1_000_000);
  assert.ok(Math.abs(one.quote.value - 2) < 1e-9);
  assert.equal(transferFx({ currency: "IRR", amount: 10, rate: null }, { currency: "USD", amount: 1, rate: 1.7 }).difference, null);
  assert.equal(transferFx({ currency: "USD", amount: 0, rate: 1.7 }, { currency: "AZN", amount: 5, rate: null }).quote, null);
});

test("what arrives is suggested by the day's rates", () => {
  const usd = { currency: "USD", rate: 1.7 };
  const azn = { currency: "AZN", rate: null };
  assert.equal(transferAmountIn(100, usd, azn), 170);
  assert.equal(transferAmountIn(100, azn, usd), 58.82);
  assert.equal(transferAmountIn(100, usd, usd), 100);
  assert.equal(transferAmountIn(100, azn, { currency: "IRR", rate: null }), null);
});

test("the transfer form asks what arrives only between two currencies", () => {
  const form = { fromAccountId: "a", toAccountId: "b", amount: "100", fee: "", date: "2026-12-10" };
  const limits = { balance: 500, today: "2026-12-10" };
  assert.equal(validateTransferForm(form, limits).amountTo, undefined);
  for (const bad of ["", "0", "x"]) assert.equal(validateTransferForm({ ...form, amountTo: bad }, limits).amountTo, "cashTransfers.errors.amountPositive");
  assert.equal(validateTransferForm({ ...form, amountTo: "58.82" }, limits).amountTo, undefined);
});

test("payment lines: a foreign account asks for its amount and rate, and posts AZN", () => {
  assert.equal(foreignCurrency(USD), "USD");
  assert.equal(foreignCurrency(AZN), null);
  let l = setLineAccount(line({ amount: 100 }), USD);
  assert.deepEqual([l.accountId, l.currency, l.amountFc, l.rate, l.amount], ["usd", "USD", null, null, 100]);
  assert.deepEqual(checkPayment([l], { currency: "AZN", openBalance: 100 }).issues.sort(), ["amount_positive", "rate_required"]);
  l = setLineForeign(l, { rate: 1.7 }, 100);
  assert.deepEqual([l.amountFc, l.amount], [58.82, 100], "the first rate fills the amount");
  assert.deepEqual(checkPayment([l], { currency: "AZN", openBalance: 100 }).issues, []);
  assert.deepEqual(paymentLinesPayload([l]), [{ account_id: "usd", amount: 100, method: "transfer", note: null, amount_fc: 58.82, rate: 1.7 }]);
  l = setLineForeign(l, { amountFc: 20 }, 100);
  assert.equal(l.amount, 34);
  l = setLineForeign(l, { rate: 1.8 }, 100);
  assert.deepEqual([l.amountFc, l.amount], [20, 36], "a new rate keeps the amount");
  l = setLineForeign(l, { rate: null }, 100);
  assert.ok(checkPayment([l], { currency: "AZN", openBalance: 100 }).issues.includes("rate_required"), "no rate, no payment");
  const back = setLineAccount(l, AZN);
  assert.equal("currency" in back || "rate" in back || "amountFc" in back, false);
});

test("payment lines: the first account is an AZN one, and an AZN payload is as before", () => {
  const [first] = initialPaymentLines({ amount: 50, accounts: [USD, AZN], lastAccountId: "usd", preset: null });
  assert.equal(first.accountId, "azn");
  assert.deepEqual(paymentLinesPayload([line({ amount: 50 })]), [{ account_id: "azn", amount: 50, method: "cash", note: null }]);
  assert.equal(lineTarget([line({ amount: 40 }), line({ key: "x", amount: 10 })], "x", 100), 60);
  assert.equal(lineTarget([line()], "k", null), null);
});

test("the ledger counts a foreign account in its own currency", () => {
  const rows = [
    { id: "1", account_id: "usd", type: "Mədaxil", unified_type: "income", amount: 170, amount_fc: 100 },
    { id: "2", account_id: "usd", type: "Məxaric", unified_type: "expense", amount: 35, amount_fc: 20 },
    { id: "3", account_id: "azn", type: "Mədaxil", unified_type: "income", amount: 50 },
  ].map(mapUnifiedLedgerRow);
  const [u, a] = computeAccountLedgerBalances([{ id: "usd", currency_code: "USD", balance: 135, balance_fc: 80 }, { id: "azn", balance: 50 }], rows);
  assert.deepEqual([u.ledger_balance, u.stored_balance], [80, 80]);
  assert.deepEqual([a.ledger_balance, a.stored_balance], [50, 50]);
});

test("an account's statement: newest first, balances in its currency and in AZN", () => {
  const rows = [
    { id: "2", type: "Məxaric", amount: 35, amount_fc: 20, rate: 1.75, transaction_date: "2026-12-02T00:00:00Z", category: "x", description: "" },
    { id: "1", type: "Mədaxil", amount: 170, amount_fc: 100, rate: "1.7", transaction_date: "2026-12-01T00:00:00Z", category: "x", notes: "n" },
  ];
  const [b, a] = accountStatement(rows, "USD");
  assert.deepEqual([a.id, a.amount, a.azn, a.rate, a.balance, a.balanceAzn, a.description], ["1", 100, 170, 1.7, 100, 170, "n"]);
  assert.deepEqual([b.id, b.amount, b.azn, b.balance, b.balanceAzn], ["2", -20, -35, 80, 135]);
  assert.equal(accountStatement(rows, "AZN")[0].balance, 135);
});

test("with the flag off no new column or function is read", () => {
  assert.match(read("src/lib/finance/transactionQueries.ts"), /isMultiCurrencyEnabled\(\) \? \[UNIFIED_LEDGER_CURRENCY_SELECT/);
  const transfers = read("src/modules/accounting/actions/cashTransfers.ts");
  assert.match(transfers, /isMultiCurrencyEnabled\(\) \? "\*, from/);
  assert.match(transfers, /foreign && !isMultiCurrencyEnabled\(\)\) return/);
  const rate = read("src/lib/actions/currencyRate.ts");
  for (const part of rate.split("export async function ").slice(1)) assert.match(part, /await allowed\(\)/);
  const finance = read("src/lib/actions/finance.ts");
  const statement = finance.slice(finance.indexOf("fetchAccountStatementAction"));
  assert.match(statement, /requirePermissionAction\("can_view_finance"\)[\s\S]*allowed_financial_accounts/);
});

test("the other forms still refuse a foreign account", () => {
  assert.match(read("src/components/lookups/EntityLookup.tsx"), /!allowForeign && isForeignAccount\(record\)/);
  for (const m of [azMessages, enMessages, ruMessages]) for (const k of ["foreignAccountBlocked", "fcRateRequired", "fcAmountMismatch", "fcSameCurrency"]) assert.equal(typeof m.rpcErrors[k], "string");
});
