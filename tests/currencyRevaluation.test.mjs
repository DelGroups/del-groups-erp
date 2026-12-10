// CUR-3 (MULTI_CURRENCY): revaluation of foreign-currency accounts: the preview, the totals, the default day,
// the account statement, and what is gated. The database side: supabase/tests/currency_revaluation.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { previousMonthEnd, revaluationError, revaluationRows, revaluationTotals } from "../src/lib/currency/revaluation.ts";
import { accountStatement } from "../src/lib/currency/fx.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const at = (path) => path.split(".").reduce((m, k) => m?.[k], azMessages);

test("the default day is the end of the month before", () => {
  assert.equal(previousMonthEnd("2026-12-10"), "2026-11-30");
  assert.equal(previousMonthEnd("2026-01-31"), "2025-12-31");
  assert.equal(previousMonthEnd("2028-03-01"), "2028-02-29");
});

test("only the rows to post count in the totals", () => {
  const rows = revaluationRows([
    { account_id: "a", account_name: "USD", currency_code: "USD", balance_fc: "1000", rate: "1.8", rate_date: "2026-10-31", azn_before: "1700", azn_after: "1800", difference: "100", state: "ok" },
    { account_id: "b", account_name: "EUR", currency_code: "EUR", balance_fc: 100, rate: 2, azn_before: 210.1, azn_after: 200, difference: -10.1, state: "ok" },
    { account_id: "c", account_name: "IRR", currency_code: "IRR", balance_fc: 5, rate: null, azn_before: 20, azn_after: null, difference: null, state: "no_rate" },
    { account_id: "d", account_name: "RUB", currency_code: "RUB", difference: 50, state: "later" },
    { account_id: "e", state: "unknown" },
  ]);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].balanceFc, 1000);
  assert.equal(rows[2].after, null);
  assert.deepEqual(revaluationTotals(rows), { accounts: 2, gain: 100, loss: 10.1, net: 89.9 });
  assert.deepEqual(revaluationTotals(revaluationRows(null)), { accounts: 0, gain: 0, loss: 0, net: 0 });
});

test("refusals of the database have a text in each language", () => {
  const sql = read("supabase/migrations/20261231190000_currency_revaluation.sql");
  const codes = [...new Set([...sql.matchAll(/message = '([a-z_]+): /g)].map((m) => m[1]))].filter((c) => c !== "forbidden" && c !== "account_not_found");
  assert.ok(codes.length >= 6);
  for (const code of [...codes, "period_closed"]) assert.equal(typeof at(revaluationError(`${code}: x`) ?? "x"), "string", code);
  assert.equal(revaluationError("constructor: x"), null);
  assert.equal(revaluationError("forbidden: x"), null);
  for (const m of [azMessages, enMessages, ruMessages]) for (const s of ["ok", "same", "done", "later", "no_rate"]) assert.equal(typeof m.currency.revaluation.states[s], "string");
});

test("the account statement shows a revaluation at the end of its day, in AZN only", () => {
  const rows = [
    { id: "1", type: "Mədaxil", amount: 1700, amount_fc: 1000, rate: 1.7, transaction_date: "2026-10-01T08:00:00Z" },
    { id: "2", type: "Məxaric", amount: 180, amount_fc: 100, rate: 1.8, transaction_date: "2026-10-31T15:00:00Z" },
    { id: "3", type: "Mədaxil", amount: 18, amount_fc: 10, rate: 1.8, transaction_date: "2026-10-31T20:30:00Z" },
  ];
  const s = accountStatement(rows, "USD", [{ id: "v", reval_date: "2026-10-31", difference: 100, rate: 1.8 }]);
  assert.deepEqual(s.map((r) => r.id), ["3", "v", "2", "1"], "3 is 1 November in Baku");
  assert.equal(s[1].revaluation, true);
  assert.equal(s[1].amount, 0);
  assert.deepEqual([s[1].balance, s[1].balanceAzn], [900, 1620]);
  assert.deepEqual([s[0].balance, s[0].balanceAzn], [910, 1638]);
  assert.equal(accountStatement(rows, "USD").some((r) => "revaluation" in r), false);
  const loss = accountStatement(rows, "USD", [{ id: "v", reval_date: "2026-10-31", difference: -20, rate: 1.6 }]);
  assert.equal(loss[0].balanceAzn, 1518);
});

test("the actions, the page, the route and the workflow are gated", () => {
  const actions = read("src/modules/accounting/actions/currencyRevaluation.ts");
  const parts = actions.split("export async function ").slice(1);
  assert.equal(parts.length, 4);
  for (const part of parts) assert.ok(part.indexOf("await guard()") > 0 && part.indexOf("await guard()") < part.indexOf("createSupabase"), part.slice(0, 40));
  assert.match(actions, /isMultiCurrencyEnabled\(\)\) throw/);
  assert.match(actions, /isAdmin\) throw/);
  assert.match(read("src/modules/accounting/components/currency/ExchangeRatesPage.tsx"), /isAdmin \? <RevaluationSection \/> : null/);
  const route = read("src/app/api/currency/revaluation/route.ts");
  assert.ok(route.indexOf("status: 401") < route.indexOf("status: 404") && route.indexOf("status: 404") < route.indexOf("await createSupabaseAdminClient"));
  const yml = read(".github/workflows/currency-revaluation.yml");
  assert.match(yml, /vars\.CURRENCY_REVALUATION_ENABLED == 'true' && github\.ref_name == 'main'/);
  assert.match(yml, /\/api\/currency\/revaluation/);
  assert.doesNotMatch(yml, /^ {2}(push|pull_request):/m);
});

test("the migration keeps its functions closed", () => {
  const sql = read("supabase/migrations/20261231190000_currency_revaluation.sql");
  for (const fn of ["_revaluation_rows", "_post_revaluation", "revaluation_scheduled"]) assert.match(sql, new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated`));
  assert.match(sql, /revoke all on public\.currency_revaluations, public\.currency_revaluation_lines from public, anon, authenticated/);
});
