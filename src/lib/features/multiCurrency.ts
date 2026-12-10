/**
 * MULTI_CURRENCY (CUR-1): exchange rates (/settings/exchange-rates) and the currency of a cash or bank
 * account. Server-only switch, off unless "true". Run 20261231170000_currency_accounts.sql before turning
 * it on. Payments, transfers and postings stay in AZN: the database refuses a foreign-currency account.
 */
export function isMultiCurrencyEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.MULTI_CURRENCY ?? "").trim().toLowerCase() === "true";
}
