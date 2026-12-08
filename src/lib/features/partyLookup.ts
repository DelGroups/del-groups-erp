/**
 * PARTY_LOOKUP (PARTY-7): the customer and supplier lookups also list counterparties that do not have
 * that role yet ("Other counterparties"); picking one adds the role to the same Tərəfdaş card instead of
 * creating a second one. Server-only switch, off unless "true".
 */
export function isPartyLookupEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.PARTY_LOOKUP ?? "").trim().toLowerCase() === "true";
}
