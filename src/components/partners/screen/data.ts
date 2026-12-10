import { supabase } from "@/lib/supabase";
import { mapPartyBalanceRow, mapPartyCurrencyBalance, type PartyBalanceRow, type PartyCurrencyBalance } from "@/lib/partners/partyBalances";
import { mapParty, mapPartyDoc, PARTY_COLUMNS, sortPartyDocs, type Party, type PartyDoc, type PartyDocKind } from "@/lib/partners/partyScreen";

/** Reads of the counterparty screen (PARTY_SCREEN). Every read runs as the user, under the row policies. */

type Raw = Record<string, unknown>;
interface Answer {
  data: unknown;
  error: { message: string; code?: string } | null;
}

/** PostgREST answers at most this many rows at once. */
const PAGE = 1000;
/** Rows of one kind of document on the card. */
export const DOC_LIMIT = 200;

export const partyKeys = {
  all: ["party-screen"] as const,
  list: ["party-screen", "list"] as const,
  balances: ["party-screen", "balances"] as const,
  currencies: (id: string) => ["party-screen", "currencies", id] as const,
  card: (id: string) => ["party-screen", "card", id] as const,
  docs: (id: string) => ["party-screen", "docs", id] as const,
  payments: (id: string) => ["party-screen", "payments", id] as const,
  contracts: (id: string) => ["party-screen", "contracts", id] as const,
  contacts: (id: string) => ["party-screen", "contacts", id] as const,
};

async function allPages(load: (from: number, to: number) => PromiseLike<Answer>): Promise<Raw[]> {
  const out: Raw[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await load(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data as Raw[] | null) ?? [];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

const notNull = <T,>(v: T | null): v is T => v !== null;

export async function fetchParties(): Promise<Party[]> {
  const rows = await allPages((a, b) =>
    supabase.from("partners").select(PARTY_COLUMNS).eq("is_deleted", false).is("merged_into_id", null).order("name").order("id").range(a, b)
  );
  return rows.map(mapParty).filter(notNull);
}

/** The ledger balances of every party; throws when the user may see neither side. */
export async function fetchPartyBalances(): Promise<PartyBalanceRow[]> {
  const rows = await allPages((a, b) => supabase.rpc("party_balances", {}).order("party_id").range(a, b));
  return rows.map(mapPartyBalanceRow).filter(notNull);
}

/** CUR-5: one party's balances per currency. */
export async function fetchPartyCurrencies(id: string): Promise<PartyCurrencyBalance[]> {
  const { data, error } = await supabase.rpc("party_currency_balances", { p_party_id: id });
  if (error) throw new Error(error.message);
  return ((data as Raw[] | null) ?? []).map(mapPartyCurrencyBalance).filter(notNull);
}

export async function fetchParty(id: string): Promise<Party | null> {
  const { data, error } = await supabase.from("partners").select(PARTY_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? mapParty(data as unknown as Raw) : null;
}

/** The party of a customer or supplier record that was just created. */
export async function partyIdOfRecord(role: "customer" | "supplier", recordId: string): Promise<string | null> {
  const { data } = await supabase
    .from("partners")
    .select("id")
    .eq(role === "customer" ? "customer_id" : "supplier_id", recordId)
    .eq("is_deleted", false)
    .limit(1)
    .maybeSingle();
  return data?.id ?? null;
}

/** A table of a module that is not installed here, or a column of a migration not applied yet. */
const isMissing = (code: string | undefined) => code === "42P01" || code === "42703" || code === "PGRST205" || code === "PGRST204";

export interface PartyDocs {
  docs: PartyDoc[];
  /** A kind reached DOC_LIMIT: older documents are on that module's own list. */
  limited: boolean;
}

/**
 * The party's documents: the ones that point at the party (PARTY-9 columns), and sales, purchases and imports
 * that only point at its customer or supplier record.
 */
export async function fetchPartyDocs(party: Pick<Party, "id" | "customerId" | "supplierId">, today: string): Promise<PartyDocs> {
  const either = (...parts: (string | null)[]) => parts.filter(notNull).join(",");
  const sources: { kind: PartyDocKind; table: string; columns: string; filter: string; order: string }[] = [
    {
      kind: "sale",
      table: "sales",
      columns: "id, doc_no, invoice_number, doc_date, created_at, status, remaining_balance, due_date, grand_total, total_amount",
      filter: either(`partner_id.eq.${party.id}`, party.customerId && `customer_id.eq.${party.customerId}`),
      order: "created_at",
    },
    {
      kind: "purchase",
      table: "purchases",
      columns: "id, invoice_number, doc_date, created_at, status, grand_total, total_amount",
      filter: either(`partner_id.eq.${party.id}`, party.supplierId && `supplier_id.eq.${party.supplierId}`),
      order: "created_at",
    },
    {
      kind: "import",
      table: "import_shipments",
      columns: "id, number, invoice_date, created_at, status",
      filter: either(`party_id.eq.${party.id}`, `carrier_party_id.eq.${party.id}`, party.supplierId && `supplier_id.eq.${party.supplierId}`),
      order: "created_at",
    },
    { kind: "dispatch", table: "consignment_dispatches", columns: "id, dispatch_no, dispatch_date, created_at, status", filter: `party_id.eq.${party.id}`, order: "created_at" },
    { kind: "consignmentReturn", table: "consignment_returns", columns: "id, return_no, return_date, created_at", filter: `party_id.eq.${party.id}`, order: "created_at" },
    {
      kind: "production",
      table: "production_orders",
      columns: "id, code, order_no, document_no, contract_date, created_at, status, total_project_price",
      filter: either(`customer_party_id.eq.${party.id}`, `supplier_party_id.eq.${party.id}`, `subcontractor_party_id.eq.${party.id}`),
      order: "created_at",
    },
    { kind: "expense", table: "expenses", columns: "id, code, reference_no, expense_date, created_at, status, amount", filter: `party_id.eq.${party.id}`, order: "created_at" },
  ];
  const answers = await Promise.all(
    sources.map(async (s) => {
      const { data, error } = (await supabase
        .from(s.table as "sales")
        .select(s.columns)
        .or(s.filter)
        .order(s.order as "created_at", { ascending: false })
        .limit(DOC_LIMIT)) as Answer;
      if (error && !isMissing(error.code)) throw new Error(error.message);
      return ((data as Raw[] | null) ?? []).map((r) => mapPartyDoc(s.kind, r, today)).filter(notNull);
    })
  );
  return { docs: sortPartyDocs(answers.flat()), limited: answers.some((a) => a.length >= DOC_LIMIT) };
}

export interface PartyPaymentRow {
  id: string;
  date: string | null;
  amount: number;
  type: "in" | "out";
  method: string | null;
  note: string | null;
}

export async function fetchPartyPayments(partyId: string): Promise<PartyPaymentRow[]> {
  const { data, error } = await supabase
    .from("payments")
    .select("id, payment_date, amount, payment_type, payment_method, reference_note")
    .eq("partner_id", partyId)
    .order("payment_date", { ascending: false })
    .limit(DOC_LIMIT);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({
    id: r.id,
    date: r.payment_date,
    amount: Number(r.amount) || 0,
    type: r.payment_type === "out" ? "out" : "in",
    method: r.payment_method,
    note: r.reference_note,
  }));
}

export interface PartyContractRow {
  id: string;
  number: string | null;
  title: string | null;
  date: string | null;
  expiry: string | null;
  amount: number | null;
  status: string | null;
}

export async function fetchPartyContracts(partyId: string): Promise<PartyContractRow[]> {
  const { data, error } = await supabase
    .from("contracts")
    .select("id, contract_number, title, contract_date, expiry_date, end_date, total_amount, status")
    .eq("counterparty_id", partyId)
    .order("contract_date", { ascending: false, nullsFirst: false })
    .limit(DOC_LIMIT);
  if (error) {
    if (isMissing(error.code)) return [];
    throw new Error(error.message);
  }
  return ((data as unknown as Raw[] | null) ?? []).map((r) => ({
    id: String(r.id),
    number: (r.contract_number as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    date: (r.contract_date as string | null) ?? null,
    expiry: (r.expiry_date as string | null) ?? (r.end_date as string | null) ?? null,
    amount: r.total_amount === null || r.total_amount === undefined ? null : Number(r.total_amount),
    status: (r.status as string | null) ?? null,
  }));
}

export type ContactKind = "person" | "phone" | "email" | "other";
export const CONTACT_KINDS: readonly ContactKind[] = ["person", "phone", "email", "other"];

export interface PartyContact {
  id: string;
  kind: ContactKind;
  value: string;
  label: string | null;
  isPrimary: boolean;
}

export async function fetchPartyContacts(partyId: string): Promise<PartyContact[]> {
  const { data, error } = await supabase
    .from("party_contacts")
    .select("id, kind, value, label, is_primary")
    .eq("partner_id", partyId)
    .order("is_primary", { ascending: false })
    .order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({ id: r.id, kind: CONTACT_KINDS.find((k) => k === r.kind) ?? "other", value: r.value, label: r.label, isPrimary: r.is_primary }));
}

/** One primary per kind (a unique index): the old one steps down first. */
async function clearPrimary(partyId: string, kind: ContactKind): Promise<void> {
  const { error } = await supabase.from("party_contacts").update({ is_primary: false }).eq("partner_id", partyId).eq("kind", kind).eq("is_primary", true);
  if (error) throw new Error(error.message);
}

export async function addPartyContact(partyId: string, c: { kind: ContactKind; value: string; label: string; isPrimary: boolean }): Promise<void> {
  if (c.isPrimary) await clearPrimary(partyId, c.kind);
  const { error } = await supabase
    .from("party_contacts")
    .insert({ partner_id: partyId, kind: c.kind, value: c.value.trim(), label: c.label.trim() || null, is_primary: c.isPrimary });
  if (error) throw new Error(error.message);
}

export async function makePrimaryContact(partyId: string, c: PartyContact): Promise<void> {
  await clearPrimary(partyId, c.kind);
  const { data, error } = await supabase.from("party_contacts").update({ is_primary: true }).eq("id", c.id).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("forbidden");
}

export async function deletePartyContact(id: string): Promise<void> {
  const { data, error } = await supabase.from("party_contacts").delete().eq("id", id).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("forbidden");
}

export async function addPartyRole(partyId: string, role: "customer" | "supplier"): Promise<void> {
  const { error } = await supabase.rpc("party_add_role", { p_partner: partyId, p_role: role });
  if (error) throw new Error(error.message);
}
