/**
 * PARTY_SCREEN (party plan row 9): the one counterparty (Tərəfdaş) list and card at /partners. While on,
 * /customers and /suppliers open that list with the role chosen. Server-only switch, off unless "true".
 */
export function isPartyScreenEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.PARTY_SCREEN ?? "").trim().toLowerCase() === "true";
}
