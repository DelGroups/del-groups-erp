/**
 * PARTY-8: the rows of public.party_balances / party_balance_differences
 * (supabase/migrations/20261231140000_party_balances.sql) as the screens use them. Pure, so `node --test`
 * covers it.
 */

export interface PartyBalanceRow {
  partyId: string;
  customerId: string | null;
  supplierId: string | null;
  /** null: the user may not see this side. */
  receivable: number | null;
  payable: number | null;
  net: number | null;
  asOf: string | null;
}

export interface PartyBalanceDifference {
  partyId: string;
  name: string;
  customerId: string | null;
  supplierId: string | null;
  ledgerReceivable: number | null;
  storedReceivable: number | null;
  ledgerPayable: number | null;
  storedPayable: number | null;
  deltaReceivable: number;
  deltaPayable: number;
}

const text = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s : null;
};
const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export function mapPartyBalanceRow(raw: Record<string, unknown>): PartyBalanceRow | null {
  const partyId = text(raw.party_id);
  if (!partyId) return null;
  return {
    partyId,
    customerId: text(raw.customer_id),
    supplierId: text(raw.supplier_id),
    receivable: num(raw.receivable),
    payable: num(raw.payable),
    net: num(raw.net),
    asOf: text(raw.as_of),
  };
}

export function mapPartyBalanceDifference(raw: Record<string, unknown>): PartyBalanceDifference | null {
  const partyId = text(raw.party_id);
  if (!partyId) return null;
  return {
    partyId,
    name: text(raw.party_name) ?? "",
    customerId: text(raw.customer_id),
    supplierId: text(raw.supplier_id),
    ledgerReceivable: num(raw.ledger_receivable),
    storedReceivable: num(raw.stored_receivable),
    ledgerPayable: num(raw.ledger_payable),
    storedPayable: num(raw.stored_payable),
    deltaReceivable: num(raw.delta_receivable) ?? 0,
    deltaPayable: num(raw.delta_payable) ?? 0,
  };
}

export interface PartyBalanceIndex {
  /** Receivable of a customer record from the ledger, when known. */
  receivable: ReadonlyMap<string, number>;
  /** Payable of a supplier record from the ledger, when known. */
  payable: ReadonlyMap<string, number>;
}

/** Customer id -> receivable, supplier id -> payable (sides the user may not see are left out). */
export function indexPartyBalances(rows: readonly PartyBalanceRow[]): PartyBalanceIndex {
  const receivable = new Map<string, number>();
  const payable = new Map<string, number>();
  for (const row of rows) {
    if (row.customerId && row.receivable !== null) receivable.set(row.customerId, row.receivable);
    if (row.supplierId && row.payable !== null) payable.set(row.supplierId, row.payable);
  }
  return { receivable, payable };
}

/**
 * The balance a list shows: the ledger's when the flag is on and the ledger knows the record, otherwise the
 * stored one (a record with no counterparty card, or while the ledger is still loading).
 */
export function shownBalance(index: PartyBalanceIndex | null, side: "receivable" | "payable", id: string, stored: number | null | undefined): number {
  const fromLedger = index ? index[side].get(id) : undefined;
  return fromLedger ?? (Number.isFinite(Number(stored)) ? Number(stored) : 0);
}
