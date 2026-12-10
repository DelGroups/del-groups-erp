/**
 * PARTY-1: the rows of public.party_unification_report() (supabase/migrations/20261229100000_party_unification_report.sql)
 * as the admin page shows them. Pure, so `node --test` covers it.
 *
 * - duplicate: two or more different counterparties with the same VÖEN, name (without legal form) or phone;
 * - link: a customer or supplier without a partner, a partner whose details differ from its customer or
 *   supplier, a consignment shop without a customer.
 */
import { partnerCardHref } from "./partnerCardHref";

export const PARTY_DUPLICATE_KINDS = ["same_voen", "same_name", "same_phone"] as const;
export const PARTY_LINK_KINDS = ["customer_no_partner", "supplier_no_partner", "partner_out_of_date", "consignee_unlinked"] as const;
export const PARTY_ROLES = ["customer", "supplier", "consignee", "owner"] as const;
export const PARTY_FIELDS = ["name", "company", "voen", "phone"] as const;

export type PartyDuplicateKind = (typeof PARTY_DUPLICATE_KINDS)[number];
export type PartyLinkKind = (typeof PARTY_LINK_KINDS)[number];
export type PartyRole = (typeof PARTY_ROLES)[number];
export type PartyField = (typeof PARTY_FIELDS)[number];

export interface PartyReportRow {
  section: "duplicate" | "link";
  kind: PartyDuplicateKind | PartyLinkKind;
  /** Rows of one duplicate group share it ("same_voen:1234567890"); a link row has its kind. */
  groupKey: string;
  /** The counterparty: "p:<partner>", "c:<customer>", "s:<supplier>" or "k:<consignment shop>". */
  entityKey: string;
  partnerId: string | null;
  customerId: string | null;
  supplierId: string | null;
  consigneeIds: string[];
  roles: PartyRole[];
  name: string;
  voen: string | null;
  phone: string | null;
  documents: number;
  /** Stored balances (customers.balance, suppliers.balance); null when the role is missing. */
  receivable: number | null;
  payable: number | null;
  /** partner_out_of_date: the fields that differ; customer/supplier_no_partner: "deleted_partner". */
  details: string | null;
}

export interface PartyDuplicateGroup {
  key: string;
  kind: PartyDuplicateKind;
  /** The matched value (VÖEN digits, name key, last 9 digits of the phone). */
  match: string;
  rows: PartyReportRow[];
}

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s : null;
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** One database row → PartyReportRow; null for a row of an unknown section or kind (newer database). */
export function mapPartyReportRow(raw: Record<string, unknown>): PartyReportRow | null {
  const section = raw.section;
  const kind = raw.kind;
  if (section === "duplicate" ? !isOneOf(PARTY_DUPLICATE_KINDS, kind) : section === "link" ? !isOneOf(PARTY_LINK_KINDS, kind) : true) {
    return null;
  }
  const ids = Array.isArray(raw.consignee_ids) ? raw.consignee_ids.map(String) : [];
  const roles = Array.isArray(raw.roles) ? raw.roles.filter((r): r is PartyRole => isOneOf(PARTY_ROLES, r)) : [];
  return {
    section: section as PartyReportRow["section"],
    kind: kind as PartyReportRow["kind"],
    groupKey: text(raw.group_key) ?? String(kind),
    entityKey: text(raw.entity_key) ?? "",
    partnerId: text(raw.partner_id),
    customerId: text(raw.customer_id),
    supplierId: text(raw.supplier_id),
    consigneeIds: ids,
    roles,
    name: text(raw.name) ?? "",
    voen: text(raw.voen),
    phone: text(raw.phone),
    documents: num(raw.documents) ?? 0,
    receivable: num(raw.receivable),
    payable: num(raw.payable),
    details: text(raw.details),
  };
}

/** Duplicate rows by group, VÖEN groups first (surest), then name, then phone; largest groups first. */
export function groupPartyDuplicates(rows: readonly PartyReportRow[]): PartyDuplicateGroup[] {
  const byKey = new Map<string, PartyDuplicateGroup>();
  for (const row of rows) {
    if (row.section !== "duplicate") continue;
    let group = byKey.get(row.groupKey);
    if (!group) {
      const kind = row.kind as PartyDuplicateKind;
      group = { key: row.groupKey, kind, match: row.groupKey.slice(kind.length + 1), rows: [] };
      byKey.set(row.groupKey, group);
    }
    group.rows.push(row);
  }
  const order = (kind: PartyDuplicateKind) => PARTY_DUPLICATE_KINDS.indexOf(kind);
  return [...byKey.values()]
    .map((g) => ({ ...g, rows: [...g.rows].sort((a, b) => b.documents - a.documents || a.name.localeCompare(b.name)) }))
    .sort((a, b) => order(a.kind) - order(b.kind) || b.rows.length - a.rows.length || a.match.localeCompare(b.match));
}

/** Link rows by kind, in the order of PARTY_LINK_KINDS. */
export function groupPartyLinks(rows: readonly PartyReportRow[]): { kind: PartyLinkKind; rows: PartyReportRow[] }[] {
  return PARTY_LINK_KINDS.map((kind) => ({ kind, rows: rows.filter((r) => r.section === "link" && r.kind === kind) })).filter(
    (g) => g.rows.length > 0
  );
}

/** The fields of a partner_out_of_date row ("name,phone" → ["name", "phone"]). */
export function partyDetailFields(details: string | null): PartyField[] {
  return (details ?? "").split(",").filter((f): f is PartyField => isOneOf(PARTY_FIELDS, f));
}

/** Where the counterparty opens: its partner card, else the customer, supplier or consignment list. */
export function partyHref(row: Pick<PartyReportRow, "partnerId" | "customerId" | "supplierId" | "consigneeIds">, partyScreen = false): string {
  if (row.partnerId) return partnerCardHref(row.partnerId, partyScreen);
  if (row.customerId) return "/customers";
  if (row.supplierId) return "/suppliers";
  return "/consignments";
}

/** Counts for the summary line. */
export function partyReportCounts(rows: readonly PartyReportRow[]): { groups: number; counterparties: number; links: number } {
  const groups = new Set<string>();
  const entities = new Set<string>();
  let links = 0;
  for (const row of rows) {
    if (row.section === "duplicate") {
      groups.add(row.groupKey);
      entities.add(row.entityKey);
    } else links++;
  }
  return { groups: groups.size, counterparties: entities.size, links };
}
