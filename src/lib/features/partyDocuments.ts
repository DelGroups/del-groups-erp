/**
 * PARTY_DOCUMENTS (PARTY-9): e-Qaimə and the invoice files read the VÖEN, and the expense and import lists the
 * supplier name, from the counterparty (Tərəfdaş) the document points at instead of its customer / supplier
 * record. Needs migration 20261231150000_party_documents. Server-only switch, off unless "true".
 */
export function isPartyDocumentsEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.PARTY_DOCUMENTS ?? "").trim().toLowerCase() === "true";
}
