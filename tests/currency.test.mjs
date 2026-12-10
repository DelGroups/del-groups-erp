// CUR-1 (MULTI_CURRENCY): the rates of the central bank's bulletin, the rate valid on a day (a manual rate
// wins over cbar on the same day), typed rates, AZN values, the cron secret, the flag and its gates, and the
// texts. The database side is checked by supabase/tests/currency_accounts.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCbarXml } from "../src/lib/imports/cbar.ts";
import { accountCurrency, bulletinRows, isForeignAccount, parseQuotedRate, payableAccounts, pickRate, quotedRate, rateProblem, SYSTEM_CURRENCIES, toAzn } from "../src/lib/currency/rates.ts";
import { fetchCbarRates, rateOn } from "../src/lib/currency/server.ts";
import { currencyCronAuthorized } from "../src/lib/currency/cron.ts";
import { isMultiCurrencyEnabled } from "../src/lib/features/multiCurrency.ts";
import { accountKpis, accountsDefinition, accountToRecord } from "../src/modules/accounting/views/accounting.ts";
import { displayValue } from "../src/views/logic.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const FIXTURE = read("tests/fixtures/cbar-29.10.2026.xml");
const row = (currency_code, rate_date, rate_to_azn, source = "cbar") => ({ currency_code, rate_date, rate_to_azn, source });

/** A stand-in for the admin client: exchange_rates reads with the filters rateOn uses, and upserts. */
function fakeDb(rows, saved = []) {
  return {
    from: () => ({
      select: () => {
        let list = [...rows];
        const q = {
          eq: (c, v) => ((list = list.filter((r) => r[c] === v)), q),
          lte: (c, v) => ((list = list.filter((r) => r[c] <= v)), q),
          order: (c) => (list.sort((a, b) => (a[c] < b[c] ? 1 : -1)), q),
          limit: async (n) => ({ data: list.slice(0, n).map((r) => ({ ...r, rate_to_azn: String(r.rate_to_azn) })), error: null }),
        };
        return q;
      },
      upsert: async (list, options) => {
        saved.push({ list, options });
        return { error: null };
      },
    }),
  };
}

test("the bulletin's rates are per one unit: Value divided by Nominal", () => {
  const rows = bulletinRows(parseCbarXml(FIXTURE));
  const of = (c) => rows.find((r) => r.currency_code === c);
  assert.equal(of("RUB").rate_to_azn, 0.021118, "quoted per 100");
  assert.equal(of("USD").rate_to_azn, 1.7);
  assert.equal(of("USD").rate_date, "2026-10-29", "the bulletin's own day");
  assert.ok(rows.every((r) => r.source === "cbar"));
  assert.deepEqual(rows.map((r) => r.currency_code).sort(), ["EUR", "RUB", "TRY", "USD"], "no manat, no rial (not in the bulletin), no other currency");
  const irr = parseCbarXml('<ValCurs Date="01.01.2026"><Valute Code="IRR"><Nominal>100</Nominal><Value>0.0041</Value></Valute></ValCurs>');
  assert.equal(irr.rates.IRR, 0.000041);
});

test("fetching stores the bulletin as cbar, by currency, day and source", async () => {
  const saved = [];
  const real = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(FIXTURE);
    const r = await fetchCbarRates(fakeDb([], saved), "2026-10-31");
    assert.equal(r.ok, true);
    assert.equal(r.date, "2026-10-29");
    assert.equal(saved[0].options.onConflict, "currency_code,rate_date,source", "a manual rate is another row and stays");
    globalThis.fetch = async () => new Response("<html>Service unavailable</html>");
    assert.deepEqual(await fetchCbarRates(fakeDb([], saved), "2026-10-31"), { ok: false, error: "currency.errors.cbarEmpty" });
    globalThis.fetch = async () => {
      throw new Error("offline");
    };
    assert.deepEqual(await fetchCbarRates(fakeDb([], saved), "2026-10-31"), { ok: false, error: "currency.errors.cbarDown" });
    assert.equal(saved.length, 1, "nothing is stored on a failure");
  } finally {
    globalThis.fetch = real;
  }
});

test("rateOn: the latest rate on or before the day", async () => {
  const db = fakeDb([row("USD", "2026-12-01", 1.7), row("USD", "2026-12-05", 1.71), row("USD", "2026-12-09", 1.72), row("EUR", "2026-12-05", 2)]);
  assert.deepEqual(await rateOn(db, "USD", "2026-12-07"), { currency: "USD", rate: 1.71, date: "2026-12-05", source: "cbar" });
  assert.equal((await rateOn(db, "USD", "2026-12-09")).rate, 1.72);
  assert.equal(await rateOn(db, "USD", "2026-11-30"), null, "no rate yet, never 1");
  assert.equal((await rateOn(db, "AZN", "2026-12-07")).rate, 1);
});

test("a manual rate wins over cbar on the same day, not over a later day", async () => {
  const day = [row("USD", "2026-12-05", 1.7), row("USD", "2026-12-05", 1.75, "manual")];
  for (const rows of [day, [...day].reverse()]) {
    assert.equal(pickRate(rows, "USD", "2026-12-06").rate_to_azn, 1.75);
    assert.equal((await rateOn(fakeDb(rows), "USD", "2026-12-06")).source, "manual");
  }
  assert.equal(pickRate([...day, row("USD", "2026-12-06", 1.69)], "USD", "2026-12-06").rate_to_azn, 1.69);
});

test("small currencies are typed and shown for more units", () => {
  assert.equal(parseQuotedRate("USD", "1,7025"), 1.7025);
  assert.equal(parseQuotedRate("RUB", "2.0625"), 0.020625);
  assert.equal(parseQuotedRate("IRR", "1.2"), 0.0000012);
  assert.equal(quotedRate("IRR", 0.0000012), 1.2);
  assert.equal(quotedRate("RUB", 0.020625), 2.0625);
  for (const bad of ["", "abc", "-1", "0", "1.2.3"]) assert.equal(parseQuotedRate("USD", bad), null, bad);
});

test("a typed rate is checked", () => {
  const ok = { currency: "IRR", date: "2026-12-10", rate: 0.0000012 };
  assert.equal(rateProblem(ok, "2026-12-10"), null);
  assert.equal(rateProblem({ ...ok, currency: "AZN" }, "2026-12-10"), "currency.errors.currency");
  assert.equal(rateProblem({ ...ok, currency: "GBP" }, "2026-12-10"), "currency.errors.currency");
  assert.equal(rateProblem({ ...ok, date: "2026-12-11" }, "2026-12-10"), "currency.errors.future");
  assert.equal(rateProblem({ ...ok, date: "" }, "2026-12-10"), "currency.errors.date");
  for (const rate of [0, -1, NaN, null, "1"]) assert.equal(rateProblem({ ...ok, rate }, "2026-12-10"), "currency.errors.rate");
});

test("AZN values: rounded, zero needs no rate, no rate gives nothing (never 1 to 1)", () => {
  assert.equal(toAzn(100, 1.7025), 170.25);
  assert.equal(toAzn(0, null), 0);
  assert.equal(toAzn(5, null), null);
});

test("money forms offer AZN accounts only; a row with no currency (before the migration) is AZN", () => {
  const rows = [{ id: 1 }, { id: 2, currency_code: "USD" }, { id: 3, currency_code: "AZN" }];
  assert.deepEqual(payableAccounts(rows).map((r) => r.id), [1, 3]);
  assert.deepEqual(payableAccounts(null), []);
  assert.equal(accountCurrency(undefined), "AZN");
  assert.equal(isForeignAccount(rows[1]), true);
});

test("the account list: own currency and AZN; sums in AZN; with the flag off as before", () => {
  const usd = accountToRecord({ account_id: "u", name: "Bank USD", type: "Bank", ledger_balance: 100, stored_balance: 100, currency: "USD", balance_azn: 170 });
  const none = accountToRecord({ account_id: "e", name: "Bank EUR", type: "Bank", ledger_balance: 10, stored_balance: 10, currency: "EUR", balance_azn: null });
  const azn = accountToRecord({ account_id: "a", name: "Kassa", type: "Kassa", ledger_balance: 50, stored_balance: 50 });
  const fmt = { t: (k) => (k === "common.currency" ? "AZN" : k), locale: "en" };
  const multi = accountsDefinition({}, true);
  const field = (name) => multi.fields.find((f) => f.name === name);
  assert.match(displayValue(field("balance"), usd, fmt), /USD$/);
  assert.match(displayValue(field("balance_azn"), usd, fmt), /170.*AZN$/);
  assert.match(displayValue(field("balance"), azn, fmt), /AZN$/);
  assert.deepEqual(multi.list.sums, ["balance_azn"], "amounts in different currencies are never added up");
  const single = accountsDefinition({});
  assert.ok(!single.fields.some((f) => f.name === "currency" || f.name === "balance_azn"));
  assert.deepEqual(single.list.sums, ["income_total", "expense_total", "balance"]);
  const kpis = accountKpis([usd, azn], fmt);
  assert.match(kpis.find((k) => k.key === "total").value, /220/);
  assert.equal(accountKpis([usd, none], fmt).find((k) => k.key === "withoutRate").value, "1");
});

test("the flag and the cron secret are closed by default", () => {
  assert.equal(isMultiCurrencyEnabled({}), false);
  assert.equal(isMultiCurrencyEnabled({ MULTI_CURRENCY: " True " }), true);
  const env = { CURRENCY_CRON_SECRET: "0123456789abcdef" };
  assert.equal(currencyCronAuthorized("Bearer 0123456789abcdef", env), true);
  assert.equal(currencyCronAuthorized("Bearer 0123456789abcdeX", env), false);
  assert.equal(currencyCronAuthorized(null, env), false);
  assert.equal(currencyCronAuthorized("Bearer ", {}), false);
  assert.equal(currencyCronAuthorized("Bearer short", { CURRENCY_CRON_SECRET: "short" }), false);
});

test("the route, the page, the actions and the workflow are gated", () => {
  const route = read("src/app/api/currency/rates/route.ts");
  assert.ok(route.indexOf("status: 401") < route.indexOf("status: 404") && route.indexOf("status: 404") < route.indexOf("await fetchCbarRates"));
  assert.match(read("src/app/settings/exchange-rates/page.tsx"), /isMultiCurrencyEnabled\(\)\) notFound\(\)/);
  const actions = read("src/modules/accounting/actions/exchangeRates.ts");
  for (const part of actions.split("export async function ").slice(1)) assert.match(part, /await guard\(\)/, part.slice(0, 40));
  assert.match(actions, /isAdmin\) throw/);
  assert.match(actions, /\.eq\("source", "manual"\)\.select/, "an official rate is never deleted");
  const yml = read(".github/workflows/currency-rates.yml");
  assert.match(yml, /vars\.CURRENCY_RATES_ENABLED == 'true' && github\.ref_name == 'main'/);
  assert.doesNotMatch(yml, /^ {2}(push|pull_request):/m);
});

test("accounts read currency_code only with the flag on, so the code runs before the migration", () => {
  const src = read("src/lib/actions/finance.ts");
  assert.match(src, /select\(isMultiCurrencyEnabled\(\) \? "\*" : "id,code,name,type,balance"\)/);
  assert.match(src, /const currency = isMultiCurrencyEnabled\(\) \? input\.currency : undefined/);
});

test("every currency has a name in each language", () => {
  for (const m of [azMessages, enMessages, ruMessages]) for (const c of SYSTEM_CURRENCIES) assert.equal(typeof m.currency.names[c], "string");
});
