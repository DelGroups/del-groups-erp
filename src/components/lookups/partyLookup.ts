/**
 * PARTY-7 (PARTY_LOOKUP): the customer and supplier lookups also list counterparties that lack the role
 * ("Other counterparties", public.party_lookup_others); picking one adds the role (public.party_add_role)
 * and selects the new customer / supplier record. Pure, so `node --test` covers it.
 */
import { joinHint } from "./logic";
import type { LookupEntity } from "./registry";

export type PartyLookupRole = "customer" | "supplier";

/** Option values of other counterparties carry this prefix, so they never collide with record ids. */
export const OTHER_PARTY_PREFIX = "party:";

/** The role a lookup asks for, or null when the entity has no Tərəfdaş role. */
export function partyRoleOf(entity: LookupEntity): PartyLookupRole | null {
  return entity === "customer" ? "customer" : entity === "supplier" ? "supplier" : null;
}

export const otherPartyValue = (partnerId: string): string => `${OTHER_PARTY_PREFIX}${partnerId}`;

export function parseOtherPartyValue(value: string | null | undefined): string | null {
  if (!value || !value.startsWith(OTHER_PARTY_PREFIX)) return null;
  const id = value.slice(OTHER_PARTY_PREFIX.length);
  return id ? id : null;
}

export interface OtherParty {
  partnerId: string;
  name: string;
  companyName: string | null;
  voen: string | null;
  phone: string | null;
  code: string | null;
  roles: string[];
}

const text = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s ? s : null;
};

export function mapOtherParty(raw: Record<string, unknown>): OtherParty | null {
  const partnerId = text(raw.partner_id);
  if (!partnerId) return null;
  return {
    partnerId,
    name: text(raw.name) ?? text(raw.company_name) ?? "",
    companyName: text(raw.company_name),
    voen: text(raw.voen),
    phone: text(raw.phone),
    code: text(raw.code),
    roles: Array.isArray(raw.roles) ? raw.roles.map(String) : [],
  };
}

/** Typed text long enough to look for other counterparties (the database asks for 2 characters too). */
export const searchesOtherParties = (query: string): boolean => query.trim().length >= 2;

export interface OtherPartyLabels {
  /** "Other counterparty" */
  other: string;
  /** Role names by role key ("Supplier", "Consignment", ...). */
  role: (role: string) => string;
  /** "Add as customer" */
  addAs: string;
}

/** One option of the lookup list for an other counterparty. */
export function otherPartyOption(party: OtherParty, labels: OtherPartyLabels): { value: string; label: string; hint?: string; meta: string } {
  const roles = party.roles.map(labels.role).join(", ");
  const name = party.companyName && party.companyName !== party.name ? `${party.name} (${party.companyName})` : party.name;
  return {
    value: otherPartyValue(party.partnerId),
    label: name || "—",
    hint: joinHint([labels.other + (roles ? `: ${roles}` : ""), party.phone ?? "", party.voen ? `VÖEN ${party.voen}` : ""]),
    meta: labels.addAs,
  };
}
