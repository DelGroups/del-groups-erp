/**
 * DUP-1: what the create forms send to public.find_duplicate_candidates() and how they read the answer.
 * The keys mirror the database (supabase/migrations/20261226100000_duplicate_warning.sql) so the form can
 * tell, without a round trip, whether there is enough to look for.
 */
import { partnerCardHref } from "../partners/partnerCardHref";

export type DuplicateEntity = "product" | "customer" | "supplier" | "partner";

export type DuplicateMatch = "exact" | "voen" | "phone" | "similar";

export const DUPLICATE_MATCHES: readonly DuplicateMatch[] = ["exact", "voen", "phone", "similar"];

export interface DuplicateCandidate {
  id: string;
  code: string | null;
  name: string;
  /** Products: the unit; parties: "VÖEN · phone". */
  detail: string | null;
  /** Products: stock; customers / suppliers: balance; partners: null. */
  amount: number | null;
  match: DuplicateMatch;
  score: number;
}

export interface DuplicateInput {
  name?: string | null;
  voen?: string | null;
  phone?: string | null;
}

/** Wait this long after the last keystroke before asking the database. */
export const DUPLICATE_DEBOUNCE_MS = 300;
export const DUPLICATE_LIMIT = 5;

const AZ_FOLD: Record<string, string> = {
  ə: "e", Ə: "e", ı: "i", I: "i", İ: "i", ö: "o", Ö: "o", ü: "u", Ü: "u", ş: "s", Ş: "s", ç: "c", Ç: "c", ğ: "g", Ğ: "g",
};
// Cyrillic letters that look like Latin ones (guard_normalize_name maps them too).
const CYRILLIC_FOLD: Record<string, string> = {
  а: "a", в: "b", е: "e", ё: "e", і: "i", ј: "j", к: "k", м: "m", н: "h", о: "o", р: "p", с: "c", т: "t", у: "y", х: "x", ѕ: "s",
};

/** duplicate_name_key(): lower case, Azerbaijani letters and Cyrillic look-alikes to Latin, letters and digits only. */
export function duplicateNameKey(name: string | null | undefined): string {
  let out = "";
  for (const ch of name ?? "") {
    const folded = AZ_FOLD[ch] ?? ch.toLowerCase();
    out += CYRILLIC_FOLD[folded] ?? folded;
  }
  return out.replace(/[^a-z0-9а-яё]/g, "");
}

export function duplicateDigits(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

/** The fields worth sending: a name key of 3+ characters, a VÖEN of 7+ digits, a phone of 7+ digits. */
export function duplicateLookupInput(entity: DuplicateEntity, input: DuplicateInput): DuplicateInput | null {
  const name = (input.name ?? "").trim();
  const nameOk = duplicateNameKey(name).length >= 3;
  if (entity === "product") return nameOk ? { name } : null;
  const voen = duplicateDigits(input.voen).length >= 7 ? (input.voen ?? "").trim() : "";
  const phone = duplicateDigits(input.phone).length >= 7 ? (input.phone ?? "").trim() : "";
  if (!nameOk && !voen && !phone) return null;
  return { name: nameOk ? name : "", voen: voen || null, phone: phone || null };
}

export function duplicateQueryKey(entity: DuplicateEntity, input: DuplicateInput | null, excludeId?: string | null) {
  return [
    "duplicates",
    entity,
    duplicateNameKey(input?.name),
    duplicateDigits(input?.voen),
    duplicateDigits(input?.phone),
    excludeId ?? null,
  ] as const;
}

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** The rows of a find_duplicate_candidates() answer, malformed ones dropped. */
export function parseDuplicateCandidates(data: unknown): DuplicateCandidate[] {
  if (!Array.isArray(data)) return [];
  const out: DuplicateCandidate[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const match = r.match as DuplicateMatch;
    if (typeof r.id !== "string" || !DUPLICATE_MATCHES.includes(match)) continue;
    out.push({
      id: r.id,
      code: typeof r.code === "string" && r.code ? r.code : null,
      name: String(r.name ?? ""),
      detail: typeof r.detail === "string" && r.detail ? r.detail : null,
      amount: num(r.amount),
      match,
      score: num(r.score) ?? 0,
    });
  }
  return out;
}

/** Same name, VÖEN or phone: almost surely the same record. A similar name may be a different one. */
export function isStrongDuplicate(candidate: Pick<DuplicateCandidate, "match">): boolean {
  return candidate.match !== "similar";
}

export function hasStrongDuplicate(candidates: readonly DuplicateCandidate[]): boolean {
  return candidates.some(isStrongDuplicate);
}

/** "Create anyway" hides the panel for what was typed; typing something else shows it again. */
export function duplicateDismissKey(entity: DuplicateEntity, input: DuplicateInput | null): string {
  return duplicateQueryKey(entity, input).join("|");
}

/** Where an existing record opens (a new tab); suppliers have no page of their own to open. */
export function duplicateCandidateHref(entity: DuplicateEntity, id: string, partyScreen = false): string | null {
  const ref = encodeURIComponent(id);
  switch (entity) {
    case "product":
      return `/products?highlight=${ref}`;
    case "customer":
      return `/customers?record=${ref}`;
    case "partner":
      return partnerCardHref(id, partyScreen);
    default:
      return null;
  }
}

/** Stock and balances: at most three decimals, no trailing zeros. */
export function formatDuplicateAmount(amount: number | null): string | null {
  if (amount === null) return null;
  return String(Math.round(amount * 1000) / 1000);
}

/**
 * What a quick-create form compares: the product name; for a company customer / supplier its company
 * name, else the person's name; plus VÖEN and phone.
 */
export function quickCreateDuplicateInput(entity: DuplicateEntity, values: Readonly<Record<string, unknown>>): DuplicateInput {
  const str = (key: string) => String(values[key] ?? "").trim();
  if (entity === "product") return { name: str("name") };
  const company = entity !== "partner" && Boolean(values.legal) ? str("companyName") : "";
  return { name: company || str("fullName"), voen: str("voen"), phone: str("phone") };
}
