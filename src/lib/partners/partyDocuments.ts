/**
 * PARTY-9 (PARTY_DOCUMENTS): the supplier rows a list shows its names from, taken from the counterparty each
 * document points at. Pure, so `node --test` covers it.
 */

type Row = Record<string, unknown>;

const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value).trim());

/** The distinct counterparty ids of the documents. */
export function partyIdsOf(documents: readonly Row[]): string[] {
  return [...new Set(documents.map((d) => text(d.party_id)).filter(Boolean))];
}

/**
 * The supplier rows with the names of the counterparties their documents point at. `supplierKey` is the
 * document column with the supplier id. A supplier without a counterparty on any document, or whose
 * counterparty has no name, keeps its own names.
 */
export function suppliersWithPartyNames(suppliers: readonly Row[], documents: readonly Row[], parties: readonly Row[], supplierKey: string): Row[] {
  const partyById = new Map(parties.map((p) => [text(p.id), p]));
  const partyOf = new Map<string, Row>();
  for (const d of documents) {
    const party = partyById.get(text(d.party_id));
    if (party) partyOf.set(text(d[supplierKey]), party);
  }
  return suppliers.map((s) => {
    const party = partyOf.get(text(s.id));
    const name = text(party?.name);
    const company = text(party?.company_name);
    return party && (name || company) ? { ...s, full_name: name || company, company_name: company || null } : s;
  });
}
