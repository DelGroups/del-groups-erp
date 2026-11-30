/**
 * OWNER_FUNDS (OWN-1): money between the company and its owners / founders (capital, owner loans and
 * their repayment, drawings) at /finance/owner-funds. Server-only switch, off unless "true".
 */
export function isOwnerFundsEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.OWNER_FUNDS ?? "").trim().toLowerCase() === "true";
}
