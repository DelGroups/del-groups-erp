/**
 * PARTY_SCREEN (party plan row 9): the rules of the one counterparty (Tərəfdaş) list and card. Pure, so
 * `node --test` covers it. Amounts come from the partner ledger (public.party_balances), never from the
 * stored balance of a customer or supplier.
 */
import { searchKey } from "../search/globalSearch";
import { normalizePurchaseDocumentStatus, normalizeSalesDocumentStatus } from "../invoices/invoiceStatus";
import type { PartyBalanceRow } from "./partyBalances";

export type PartyRole = "customer" | "supplier" | "consignee" | "owner" | "carrier" | "broker";
export const PARTY_ROLES: readonly PartyRole[] = ["customer", "supplier", "consignee", "owner", "carrier", "broker"];

/** The role chips of the list; carrier and broker share one. */
export type RoleFilter = "all" | "customer" | "supplier" | "consignee" | "owner" | "carrier";
export const ROLE_FILTERS: readonly RoleFilter[] = ["all", "customer", "supplier", "consignee", "owner", "carrier"];

export type PartyEntityType = "legal" | "physical";
export type PartyPriceTier = "retail" | "wholesale" | "distributor";
export const PARTY_PRICE_TIERS: readonly PartyPriceTier[] = ["retail", "wholesale", "distributor"];

export interface Party {
  id: string;
  code: string | null;
  name: string;
  fullName: string | null;
  companyName: string | null;
  entityType: PartyEntityType | null;
  voen: string | null;
  phone: string | null;
  address: string | null;
  email: string | null;
  bankName: string | null;
  iban: string | null;
  creditLimit: number | null;
  paymentTermsDays: number | null;
  directorName: string | null;
  priceTier: PartyPriceTier | null;
  customerId: string | null;
  supplierId: string | null;
  mergedIntoId: string | null;
  isDeleted: boolean;
  roles: PartyRole[];
}

/** A party with its ledger balances; null: this user may not see that side (or it is still loading). */
export interface PartyListRow extends Party {
  receivable: number | null;
  payable: number | null;
  net: number | null;
}

/** Amounts under half a qəpik are zero (the ledger's own tolerance). */
export const MONEY_EPSILON = 0.005;

const text = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s || null;
};
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** The columns the list and the card read from public.partners. */
export const PARTY_COLUMNS =
  "id, code, name, full_name, company_name, entity_type, voen, phone, address, email, bank_name, iban, credit_limit, payment_terms_days, director_name, default_price_tier, customer_id, supplier_id, merged_into_id, is_deleted, is_customer, is_supplier, is_consignee, is_owner, is_carrier, is_broker";

export function mapParty(raw: Record<string, unknown>): Party | null {
  const id = text(raw.id);
  if (!id) return null;
  const roles: PartyRole[] = [];
  if (raw.is_customer === true || raw.customer_id) roles.push("customer");
  if (raw.is_supplier === true || raw.supplier_id) roles.push("supplier");
  if (raw.is_consignee === true) roles.push("consignee");
  if (raw.is_owner === true) roles.push("owner");
  if (raw.is_carrier === true) roles.push("carrier");
  if (raw.is_broker === true) roles.push("broker");
  const tier = text(raw.default_price_tier);
  return {
    id,
    code: text(raw.code),
    name: text(raw.name) ?? text(raw.full_name) ?? text(raw.company_name) ?? "—",
    fullName: text(raw.full_name),
    companyName: text(raw.company_name),
    entityType: raw.entity_type === "legal" || raw.entity_type === "physical" ? raw.entity_type : null,
    voen: text(raw.voen),
    phone: text(raw.phone),
    address: text(raw.address),
    email: text(raw.email),
    bankName: text(raw.bank_name),
    iban: text(raw.iban),
    creditLimit: num(raw.credit_limit),
    paymentTermsDays: num(raw.payment_terms_days),
    directorName: text(raw.director_name),
    priceTier: PARTY_PRICE_TIERS.find((p) => p === tier) ?? null,
    customerId: text(raw.customer_id),
    supplierId: text(raw.supplier_id),
    mergedIntoId: text(raw.merged_into_id),
    isDeleted: raw.is_deleted === true,
    roles,
  };
}

// ── Who sees what (plan §2.5) ────────────────────────────────────────────────

export interface PartyAccess {
  customers: boolean;
  suppliers: boolean;
  consignments: boolean;
}

/** The list and the card open for anyone who may see one of the three. */
export const canSeeParties = (a: PartyAccess): boolean => a.customers || a.suppliers || a.consignments;

/**
 * A party shows when the user may see one of its roles: customer by the customer permission; supplier,
 * carrier and broker by the supplier one; consignee by the consignment one. An owner, or a card with no role
 * yet, shows to anyone who sees customers or suppliers.
 */
export function canSeeParty(party: Pick<Party, "roles">, a: PartyAccess): boolean {
  if (!party.roles.length) return a.customers || a.suppliers;
  return party.roles.some((r) =>
    r === "customer" ? a.customers : r === "consignee" ? a.consignments : r === "owner" ? a.customers || a.suppliers : a.suppliers
  );
}

// ── List ─────────────────────────────────────────────────────────────────────

/** The role in the address bar; anything unknown is "all". */
export function parseRoleFilter(value: unknown): RoleFilter {
  const v = Array.isArray(value) ? value[0] : value;
  return ROLE_FILTERS.find((r) => r === v) ?? (v === "broker" ? "carrier" : "all");
}

export function hasRoleFilter(party: Pick<Party, "roles">, filter: RoleFilter): boolean {
  if (filter === "all") return true;
  if (filter === "carrier") return party.roles.includes("carrier") || party.roles.includes("broker");
  return party.roles.includes(filter);
}

export function roleCounts(parties: readonly Pick<Party, "roles">[]): Record<RoleFilter, number> {
  const out = { all: 0, customer: 0, supplier: 0, consignee: 0, owner: 0, carrier: 0 };
  for (const p of parties) for (const f of ROLE_FILTERS) if (hasRoleFilter(p, f)) out[f]++;
  return out;
}

/** Name, company, code (any spelling of the Azerbaijani letters), or part of the VÖEN or phone. */
export function matchesPartySearch(party: Party, query: string): boolean {
  const q = query.trim();
  if (!q) return true;
  const key = searchKey(q);
  if (key && [party.name, party.fullName, party.companyName, party.code].some((v) => searchKey(v).includes(key))) return true;
  const digits = q.replace(/\D/g, "");
  // Only a number-like search looks into the VÖEN and the phone ("Firma 2" is a name).
  if (digits.length >= 2 && /^[\d\s()+-]+$/.test(q)) {
    const local = digits.replace(/^(00)?994|^0/, "");
    return [party.voen, party.phone].some((v) => {
      const d = (v ?? "").replace(/\D/g, "");
      return d.includes(digits) || (local.length >= 4 && d.includes(local));
    });
  }
  return false;
}

export interface PartyListFilter {
  role: RoleFilter;
  query: string;
  debtorsOnly: boolean;
}

export function filterParties(rows: readonly PartyListRow[], f: PartyListFilter): PartyListRow[] {
  return rows.filter(
    (r) => hasRoleFilter(r, f.role) && (!f.debtorsOnly || (r.receivable ?? 0) > MONEY_EPSILON) && matchesPartySearch(r, f.query)
  );
}

export function withBalances(parties: readonly Party[], balances: readonly PartyBalanceRow[]): PartyListRow[] {
  const byId = new Map(balances.map((b) => [b.partyId, b]));
  return parties.map((p) => {
    const b = byId.get(p.id);
    return { ...p, receivable: b?.receivable ?? null, payable: b?.payable ?? null, net: b?.net ?? null };
  });
}

export interface PartyTotals {
  /** null: no row of the side is visible to this user. */
  receivable: number | null;
  payable: number | null;
  debtors: number;
  creditors: number;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/** What they owe us and what we owe them: only amounts owed; an advance does not reduce another's debt. */
export function partyTotals(rows: readonly Pick<PartyListRow, "receivable" | "payable">[]): PartyTotals {
  const out: PartyTotals = { receivable: null, payable: null, debtors: 0, creditors: 0 };
  for (const r of rows) {
    if (r.receivable !== null) {
      out.receivable = cents((out.receivable ?? 0) + Math.max(r.receivable, 0));
      if (r.receivable > MONEY_EPSILON) out.debtors++;
    }
    if (r.payable !== null) {
      out.payable = cents((out.payable ?? 0) + Math.max(r.payable, 0));
      if (r.payable > MONEY_EPSILON) out.creditors++;
    }
  }
  return out;
}

/** An amount for the grid: zero and unknown are empty ("—"). */
export const amountOrNull = (n: number | null): number | null => (n === null || Math.abs(n) < MONEY_EPSILON ? null : n);

// ── Card ─────────────────────────────────────────────────────────────────────

/** Two letters for the avatar; the legal form (MMC, QSC, ASC…) and quotes are left out. */
export function partyInitials(name: string): string {
  const words = name
    .replace(/["'“”«»().,]/g, " ")
    .split(/[\s\-–—/]+/)
    .filter(Boolean);
  const kept = words.filter((w) => !/^(mmc|qsc|asc|ooo|llc|ltd|inc|co|m\.?m\.?c)$/i.test(w));
  const use = kept.length ? kept : words;
  const letters = use.length > 1 ? `${use[0][0]}${use[1][0]}` : (use[0] ?? "?").slice(0, 2);
  return letters.toLocaleUpperCase("az");
}

/** The roles "+ Rol əlavə et" can give (public.party_add_role): the others come from their own documents. */
export function addableRoles(party: Pick<Party, "customerId" | "supplierId">, may: { customers: boolean; suppliers: boolean }): ("customer" | "supplier")[] {
  const out: ("customer" | "supplier")[] = [];
  if (!party.customerId && may.customers) out.push("customer");
  if (!party.supplierId && may.suppliers) out.push("supplier");
  return out;
}

/** A consignment shop with no customer or supplier card: its name comes from the shop's own record. */
export const identityLocked = (p: Pick<Party, "customerId" | "supplierId" | "roles">): boolean =>
  !p.customerId && !p.supplierId && p.roles.includes("consignee");

/** May change the name, VÖEN, phone…: the manage permission of every record they are kept in. */
export function canEditIdentity(p: Pick<Party, "customerId" | "supplierId" | "roles">, may: { customers: boolean; suppliers: boolean }): boolean {
  if (identityLocked(p)) return false;
  if (!p.customerId && !p.supplierId) return may.customers || may.suppliers;
  return (!p.customerId || may.customers) && (!p.supplierId || may.suppliers);
}

export interface PartyForm {
  name: string;
  companyName: string;
  entityType: PartyEntityType;
  voen: string;
  phone: string;
  address: string;
  directorName: string;
  priceTier: PartyPriceTier;
  email: string;
  bankName: string;
  iban: string;
  creditLimit: string;
  paymentTermsDays: string;
}
export type PartyPatch = Partial<PartyForm>;

export function partyForm(p: Party): PartyForm {
  return {
    name: p.fullName ?? p.name,
    companyName: p.companyName ?? "",
    entityType: p.entityType ?? "physical",
    voen: p.voen ?? "",
    phone: p.phone ?? "",
    address: p.address ?? "",
    directorName: p.directorName ?? "",
    priceTier: p.priceTier ?? "retail",
    email: p.email ?? "",
    bankName: p.bankName ?? "",
    iban: p.iban ?? "",
    creditLimit: p.creditLimit ? String(p.creditLimit) : "",
    paymentTermsDays: p.paymentTermsDays ? String(p.paymentTermsDays) : "",
  };
}

/** Only what the user changed: a field left alone never overwrites what another record holds. */
export function partyFormChanges(before: PartyForm, after: PartyForm): PartyPatch {
  const out: Record<string, string> = {};
  for (const key of Object.keys(before) as (keyof PartyForm)[]) {
    if (after[key].trim() !== before[key].trim()) out[key] = after[key].trim();
  }
  return out as PartyPatch;
}

export type PartyFormError = "name" | "creditLimit" | "paymentTermsDays" | "directorName" | "entityType" | "priceTier";

const decimal = (s: string): number => Number(s.replace(/\s/g, "").replace(",", "."));

/** The first wrong field of a change, or null. */
export function partyPatchError(patch: PartyPatch): PartyFormError | null {
  if (patch.name !== undefined && !patch.name.trim()) return "name";
  if (patch.entityType !== undefined && patch.entityType !== "legal" && patch.entityType !== "physical") return "entityType";
  if (patch.priceTier !== undefined && !PARTY_PRICE_TIERS.includes(patch.priceTier)) return "priceTier";
  if ((patch.directorName ?? "").length > 120) return "directorName";
  if (patch.creditLimit) {
    const n = decimal(patch.creditLimit);
    if (!Number.isFinite(n) || n < 0) return "creditLimit";
  }
  if (patch.paymentTermsDays) {
    const n = Number(patch.paymentTermsDays);
    if (!Number.isInteger(n) || n < 0 || n > 3650) return "paymentTermsDays";
  }
  return null;
}

export interface PartyWrites {
  /** Columns of the customer record, of the supplier record and of the party's own card. */
  customers: Record<string, string | null>;
  suppliers: Record<string, string | null>;
  partners: Record<string, string | number | null>;
}

/**
 * Where a change is written. The identity of a customer or supplier lives in its own record and the database
 * copies it to the card (trigger party_sync_from_role), so it is written there; the bank details, e-mail and
 * terms live on the card. Codes and roles are never touched.
 */
export function partyWrites(party: Pick<Party, "customerId" | "supplierId">, patch: PartyPatch): PartyWrites {
  const out: PartyWrites = { customers: {}, suppliers: {}, partners: {} };
  const val = (s: string | undefined) => (s ?? "").trim() || null;
  const identity: Record<string, string | null> = {};
  if (patch.name !== undefined) identity.full_name = val(patch.name);
  if (patch.companyName !== undefined) identity.company_name = val(patch.companyName);
  if (patch.entityType !== undefined) identity.entity_type = patch.entityType;
  if (patch.voen !== undefined) identity.voen = val(patch.voen);
  if (patch.phone !== undefined) identity.phone = val(patch.phone);
  if (patch.address !== undefined) identity.address = val(patch.address);
  const named: Record<string, string | null> = identity.full_name !== undefined ? { name: identity.full_name } : {};
  const customerOnly: Record<string, string | null> = {};
  if (patch.directorName !== undefined) customerOnly.director_name = val(patch.directorName);
  if (patch.priceTier !== undefined) customerOnly.default_price_tier = patch.priceTier;

  if (party.customerId) out.customers = { ...identity, ...named, ...customerOnly };
  if (party.supplierId) out.suppliers = { ...identity };
  if (!party.customerId && !party.supplierId) out.partners = { ...identity, ...named };
  // A supplier record has no director or price type: the card keeps them.
  if (!party.customerId) out.partners = { ...out.partners, ...customerOnly };

  if (patch.email !== undefined) out.partners.email = val(patch.email);
  if (patch.bankName !== undefined) out.partners.bank_name = val(patch.bankName);
  if (patch.iban !== undefined) out.partners.iban = val(patch.iban);
  if (patch.creditLimit !== undefined) out.partners.credit_limit = patch.creditLimit ? decimal(patch.creditLimit) : 0;
  if (patch.paymentTermsDays !== undefined) out.partners.payment_terms_days = patch.paymentTermsDays ? Number(patch.paymentTermsDays) : 0;
  return out;
}

/** The fields kept in the customer / supplier record (or the party's own name fields). */
export const IDENTITY_FIELDS: readonly (keyof PartyForm)[] = ["name", "companyName", "entityType", "voen", "phone", "address", "directorName", "priceTier"];
export const changesIdentity = (patch: PartyPatch): boolean => IDENTITY_FIELDS.some((f) => patch[f] !== undefined);

// ── Documents ────────────────────────────────────────────────────────────────

export type PartyDocKind = "sale" | "purchase" | "import" | "dispatch" | "consignmentReturn" | "production" | "expense";

export interface PartyDoc {
  key: string;
  kind: PartyDocKind;
  id: string;
  date: string | null;
  number: string | null;
  /** Status key of i18n partyScreen.status, or null. */
  status: string | null;
  amount: number | null;
  href: string | null;
}

/** The statuses partyScreen.status has a text for. */
export const PARTY_DOC_STATUSES = [
  "draft", "posted", "cancelled", "confirmed", "cleared", "partially_received", "received", "closed", "pending", "delivered",
  "returned", "initial_balance", "submitted", "approved", "active", "completed", "paid", "overdue",
] as const;

export type ChipToneName = "neutral" | "success" | "warning" | "danger" | "info";
export function docStatusTone(status: string): ChipToneName {
  if (["cancelled", "overdue"].includes(status)) return "danger";
  if (["posted", "paid", "received", "closed", "delivered", "completed"].includes(status)) return "success";
  if (["pending", "submitted", "partially_received"].includes(status)) return "warning";
  if (["confirmed", "cleared", "approved", "active"].includes(status)) return "info";
  return "neutral";
}

const day = (v: unknown): string | null => text(v)?.slice(0, 10) ?? null;

type Raw = Record<string, unknown>;

/** One document row; `today` (yyyy-mm-dd) marks a posted, unpaid sale past its due date. */
export function mapPartyDoc(kind: PartyDocKind, raw: Raw, today: string): PartyDoc | null {
  const id = text(raw.id);
  if (!id) return null;
  const path = encodeURIComponent(id);
  const doc = (date: string | null, number: string | null, status: string | null, amount: number | null, href: string | null): PartyDoc => ({ key: `${kind}:${id}`, kind, id, date, number, status, amount, href });
  switch (kind) {
    case "sale": {
      let status: string = normalizeSalesDocumentStatus(text(raw.status));
      const left = num(raw.remaining_balance);
      const due = day(raw.due_date);
      if (status === "posted" && left !== null && left > MONEY_EPSILON && due !== null && due < today) status = "overdue";
      return doc(day(raw.doc_date) ?? day(raw.created_at), text(raw.doc_no) ?? text(raw.invoice_number), status, num(raw.grand_total) ?? num(raw.total_amount), `/sales/${path}`);
    }
    case "purchase":
      return doc(day(raw.doc_date) ?? day(raw.created_at), text(raw.invoice_number), normalizePurchaseDocumentStatus(text(raw.status)), num(raw.grand_total) ?? num(raw.total_amount), `/purchases?record=${path}`);
    case "import":
      return doc(day(raw.invoice_date) ?? day(raw.created_at), text(raw.number), text(raw.status), null, `/imports/${path}`);
    case "dispatch":
      return doc(day(raw.dispatch_date) ?? day(raw.created_at), text(raw.dispatch_no), text(raw.status), null, "/consignments");
    case "consignmentReturn":
      return doc(day(raw.return_date) ?? day(raw.created_at), text(raw.return_no), null, null, "/consignments");
    case "production":
      return doc(day(raw.contract_date) ?? day(raw.created_at), text(raw.document_no) ?? text(raw.order_no) ?? text(raw.code), text(raw.status), num(raw.total_project_price), `/production/${path}`);
    case "expense":
      return doc(day(raw.expense_date) ?? day(raw.created_at), text(raw.code) ?? text(raw.reference_no), text(raw.status), num(raw.amount), "/expenses");
  }
}

/** Newest first; a document with no date last. A document found twice (by party and by customer) once. */
export function sortPartyDocs(docs: readonly PartyDoc[]): PartyDoc[] {
  const seen = new Set<string>();
  return docs
    .filter((d) => (seen.has(d.key) ? false : (seen.add(d.key), true)))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || (b.number ?? "").localeCompare(a.number ?? ""));
}

// ── Old links ────────────────────────────────────────────────────────────────

/** Where /customers and /suppliers go while PARTY_SCREEN is on. */
export function partyListHref(role: "customer" | "supplier", partyId?: string | null): string {
  return partyId ? `/partners/${encodeURIComponent(partyId)}` : `/partners?role=${role}`;
}
