/**
 * VAT-U4 (VAT_UNIFIED): a sales or purchase invoice links to a contract with a plain "Contract" field, no
 * official section. Pure helpers (no React, no database) for that field, the print and the invoice files.
 */

export interface ContractRefSource {
  contract_number?: string | null;
  contract_date?: string | null;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** yyyy-mm-dd… → dd.mm.yyyy; anything else as it is. */
function azDay(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : value;
}

/** "MQ-2026-001 · 04.12.2026" (the date only when the contract has one); null without a contract number. */
export function contractRefText(contract: ContractRefSource | null | undefined): string | null {
  const no = text(contract?.contract_number);
  if (!no) return null;
  const day = text(contract?.contract_date);
  return day ? `${no} · ${azDay(day)}` : no;
}

/** One row of the contract list: the number, then its date and title on the second line. */
export function contractOption(contract: ContractRefSource & { id: string; title?: string | null }): {
  value: string;
  label: string;
  hint?: string;
} {
  const day = text(contract.contract_date);
  const hint = [day ? azDay(day) : "", text(contract.title)].filter(Boolean).join(" · ");
  return { value: contract.id, label: text(contract.contract_number) || "—", ...(hint ? { hint } : {}) };
}

/** Contracts exist only for a company (legal entity) with a VÖEN: the database refuses any other party. */
export function partyCanHaveContract(party: { entity_type?: string | null; voen?: string | null } | null | undefined): boolean {
  return party?.entity_type === "legal" && text(party?.voen) !== "";
}
