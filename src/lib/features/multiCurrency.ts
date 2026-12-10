/**
 * MULTI_CURRENCY (CUR-1): exchange rates (/settings/exchange-rates) and the currency of a cash or bank
 * account, with opening balances, partner and invoice payments and transfers in it (CUR-2). Server-only
 * switch, off unless "true". Run 20261231170000_currency_accounts.sql and 20261231180000_currency_payments.sql
 * before turning it on (and the later currency migrations, the last one
 * 20261231220000_currency_other_documents.sql). The ledger stays in AZN; the flows without it refuse a foreign-currency account.
 */
export function isMultiCurrencyEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.MULTI_CURRENCY ?? "").trim().toLowerCase() === "true";
}
