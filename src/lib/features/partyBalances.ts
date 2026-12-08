/**
 * PARTY_BALANCES (PARTY-8): the customer and supplier lists show the balance from the partner ledger
 * (public.party_balances) instead of the stored customers.balance / suppliers.balance, and Settings >
 * Counterparty check lists where the two differ. Server-only switch, off unless "true".
 */
export function isPartyBalancesEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.PARTY_BALANCES ?? "").trim().toLowerCase() === "true";
}
