/**
 * PARTY_MERGE (PARTY-5): Settings > Counterparty check lets admins merge a duplicate group into one
 * Tərəfdaş card (preview, merge, undo). Server-only switch, off unless "true"; while off the report
 * stays read-only.
 */
export function isPartyMergeEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.PARTY_MERGE ?? "").trim().toLowerCase() === "true";
}
