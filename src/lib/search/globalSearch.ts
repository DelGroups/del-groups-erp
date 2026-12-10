/**
 * SEARCH-1 (GLOBAL_SEARCH): what the command palette finds in the database — documents by number,
 * partners and products — and where each hit opens. The search itself is public.global_search()
 * (supabase/migrations/20261221100000_global_search.sql); searchKey mirrors public.search_key there.
 */
import { partnerCardHref } from "../partners/partnerCardHref";

export const GLOBAL_SEARCH_KINDS = [
  "sale",
  "purchase",
  "import",
  "inventory_count",
  "stock_transfer",
  "cash_transfer",
  "quotation",
  "contract",
  "expense",
  "payment",
  "journal_entry",
  "partner",
  "product",
] as const;

export type GlobalSearchKind = (typeof GLOBAL_SEARCH_KINDS)[number];

/** Found only with GLOBAL_SEARCH_DOCS. */
export const GLOBAL_SEARCH_DOC_KINDS: readonly GlobalSearchKind[] = ["quotation", "contract", "expense", "payment", "journal_entry"];

export interface GlobalSearchHit {
  kind: GlobalSearchKind;
  id: string;
  title: string;
  subtitle: string | null;
  /** yyyy-mm-dd, documents only. */
  date: string | null;
  status: string | null;
  /** The record to open instead of the hit itself: a quotation's deal, a journal entry's document. */
  openKind?: GlobalSearchKind;
  openId?: string;
}

/** Wait after the last keystroke before asking the database. */
export const GLOBAL_SEARCH_DEBOUNCE_MS = 250;
/** Hits per group. */
export const GLOBAL_SEARCH_LIMIT = 5;

const FOLD: Record<string, string> = {
  Ə: "e", ə: "e", İ: "i", I: "i", ı: "i", Ö: "o", ö: "o", Ü: "u", ü: "u", Ğ: "g", ğ: "g", Ş: "s", ş: "s", Ç: "c", ç: "c",
};

/** Lower case, Azerbaijani letters to Latin, only letters and digits ("SS-2026-00039" → "ss202600039"). */
export function searchKey(text: string | null | undefined): string {
  return (text ?? "")
    .replace(/[ƏəİIıÖöÜüĞğŞşÇç]/g, (c) => FOLD[c] ?? c)
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]/g, "");
}

/** The text to send, or null when it is too short to search (fewer than 2 letters or digits). */
export function globalSearchTerm(raw: string | null | undefined): string | null {
  const text = (raw ?? "").trim().slice(0, 80);
  return searchKey(text).length >= 2 ? text : null;
}

/** Where a hit opens; `partyScreen`: PARTY_SCREEN is on, so a partner opens its new card. */
export function globalSearchHref(hit: Pick<GlobalSearchHit, "kind" | "id" | "openKind" | "openId">, partyScreen = false): string {
  const id = encodeURIComponent(hit.id);
  switch (hit.kind) {
    case "sale":
      return `/sales/${id}`;
    case "purchase":
      return `/purchases?record=${id}`;
    case "import":
      return `/imports/${id}`;
    case "inventory_count":
      return `/inventory/counts/${id}`;
    case "stock_transfer":
      return `/inventory/transfers/${id}`;
    case "cash_transfer":
      return `/cash-bank/transfers/${id}`;
    case "quotation":
      return hit.openId ? `/crm/${encodeURIComponent(hit.openId)}` : "/crm";
    case "contract":
      return `/contracts?record=${id}`;
    case "expense":
      return `/expenses?record=${id}`;
    case "payment":
      return `/dashboard/payments?record=${id}`;
    case "journal_entry":
      // No screen of its own: the document it was posted for, else the general ledger reports.
      return hit.openKind && hit.openKind !== "journal_entry" && hit.openId
        ? globalSearchHref({ kind: hit.openKind, id: hit.openId }, partyScreen)
        : "/dashboard/reports/financial";
    case "partner":
      return partnerCardHref(hit.id, partyScreen);
    case "product":
      return `/products?highlight=${id}`;
  }
}

/** The hits of a global_search() answer that the app knows, malformed rows dropped. */
export function parseGlobalSearchHits(data: unknown): GlobalSearchHit[] {
  if (!Array.isArray(data)) return [];
  const out: GlobalSearchHit[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const kind = r.kind as GlobalSearchKind;
    if (!GLOBAL_SEARCH_KINDS.includes(kind) || typeof r.id !== "string" || !r.title) continue;
    out.push({
      kind,
      id: r.id,
      title: String(r.title),
      subtitle: r.subtitle ? String(r.subtitle) : null,
      date: typeof r.date === "string" ? r.date.slice(0, 10) : null,
      status: typeof r.status === "string" ? r.status : null,
      ...(GLOBAL_SEARCH_KINDS.includes(r.open_kind as GlobalSearchKind) ? { openKind: r.open_kind as GlobalSearchKind } : {}),
      ...(typeof r.open_id === "string" ? { openId: r.open_id } : {}),
    });
  }
  return out;
}

/** Hits grouped by kind, in GLOBAL_SEARCH_KINDS order, each group keeping the database order. */
export function groupGlobalSearchHits(hits: readonly GlobalSearchHit[]): { kind: GlobalSearchKind; hits: GlobalSearchHit[] }[] {
  return GLOBAL_SEARCH_KINDS.map((kind) => ({ kind, hits: hits.filter((h) => h.kind === kind) })).filter((g) => g.hits.length);
}
