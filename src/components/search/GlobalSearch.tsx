"use client";

import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Banknote,
  BookOpen,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  Package,
  Receipt,
  ScrollText,
  Ship,
  ShoppingCart,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { getRequiredPermission } from "@/lib/auth/routePermissions";
import { usePartyScreen } from "@/components/partners/PartyScreenFlag";
import { canSeeParties } from "@/lib/partners/partyScreen";
import { formatGridDate } from "@/lib/dates/localeDate";
import type { PaletteAction } from "@/design-system/components";
import type { PaletteGroup } from "@/design-system/logic";
import {
  GLOBAL_SEARCH_DEBOUNCE_MS,
  GLOBAL_SEARCH_DOC_KINDS,
  GLOBAL_SEARCH_LIMIT,
  globalSearchHref,
  globalSearchTerm,
  groupGlobalSearchHits,
  parseGlobalSearchHits,
  type GlobalSearchHit,
  type GlobalSearchKind,
} from "@/lib/search/globalSearch";

const GlobalSearchContext = createContext({ enabled: false, docs: false });

/** Carries GLOBAL_SEARCH and GLOBAL_SEARCH_DOCS (server env) to the command palettes. */
export function GlobalSearchProvider({ enabled, docs, children }: { enabled: boolean; docs: boolean; children: React.ReactNode }) {
  const value = useMemo(() => ({ enabled, docs }), [enabled, docs]);
  return <GlobalSearchContext.Provider value={value}>{children}</GlobalSearchContext.Provider>;
}

export const GLOBAL_SEARCH_ICONS: Record<GlobalSearchKind, LucideIcon> = {
  sale: FileText,
  purchase: ShoppingCart,
  import: Ship,
  inventory_count: ClipboardList,
  stock_transfer: ArrowLeftRight,
  cash_transfer: Banknote,
  quotation: FileSpreadsheet,
  contract: ScrollText,
  expense: Receipt,
  payment: Wallet,
  journal_entry: BookOpen,
  partner: Users,
  product: Package,
};

export interface GlobalSearchResultGroup {
  kind: GlobalSearchKind;
  heading: string;
  items: { hit: GlobalSearchHit; href: string; label: string; detail: string }[];
}

/**
 * SEARCH-1: database hits for the typed text (2+ letters or digits, 250 ms after the last keystroke),
 * grouped, with where each opens. Only hits whose screen the user may open are kept; the database already
 * filtered by row level security. Empty while GLOBAL_SEARCH is off.
 */
export function useGlobalSearch(query: string): { groups: GlobalSearchResultGroup[]; searching: boolean } {
  const { enabled, docs } = useContext(GlobalSearchContext);
  const { t } = useI18n();
  const { can, isAdmin } = useAuth();
  const partyScreen = usePartyScreen();
  const term = enabled ? globalSearchTerm(query) : null;
  const [found, setFound] = useState<{ term: string; hits: GlobalSearchHit[] } | null>(null);

  useEffect(() => {
    if (!term) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        const { data, error } = await supabase.rpc("global_search", { p_query: term, p_limit: GLOBAL_SEARCH_LIMIT });
        if (alive) setFound({ term, hits: error ? [] : parseGlobalSearchHits(data) });
      })();
    }, GLOBAL_SEARCH_DEBOUNCE_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [term]);

  const groups = useMemo<GlobalSearchResultGroup[]>(() => {
    if (!term || !found || found.term !== term) return [];
    const mayOpen = (hit: GlobalSearchHit, href: string) => {
      if (isAdmin) return true;
      // The new card opens with any of three permissions, which the route rules (one permission each) cannot say.
      if (hit.kind === "partner" && partyScreen) {
        return canSeeParties({ customers: can("can_view_customers"), suppliers: can("can_view_suppliers"), consignments: can("can_view_consignments") });
      }
      const permission = getRequiredPermission(href.split("?")[0]);
      return !permission || can(permission);
    };
    return groupGlobalSearchHits(docs ? found.hits : found.hits.filter((h) => !GLOBAL_SEARCH_DOC_KINDS.includes(h.kind)))
      .map((g) => ({
        kind: g.kind,
        heading: t(`globalSearch.groups.${g.kind}`),
        items: g.hits
          .map((hit) => ({
            hit,
            href: globalSearchHref(hit, partyScreen),
            label: hit.title,
            detail: [hit.subtitle, hit.date ? formatGridDate(hit.date) : null].filter(Boolean).join(" · "),
          }))
          .filter((item) => mayOpen(item.hit, item.href)),
      }))
      .filter((g) => g.items.length);
  }, [term, found, docs, t, can, isAdmin, partyScreen]);

  return { groups, searching: Boolean(term) && (!found || found.term !== term) };
}

/** The same hits as command palette groups (NewShell palette, like LOT-4's lots). */
export function useGlobalSearchPaletteGroups(query: string, navigate: (href: string) => void): PaletteGroup<PaletteAction>[] {
  const { groups } = useGlobalSearch(query);
  return useMemo(
    () =>
      groups.map((g) => ({
        id: `search:${g.kind}`,
        heading: g.heading,
        commands: g.items.map((item) => ({
          id: `search:${g.kind}:${item.hit.id}`,
          label: item.detail ? `${item.label} · ${item.detail}` : item.label,
          // The palette filters by the typed words; the database already matched them (folded, no dashes).
          keywords: [query, item.hit.title, item.hit.subtitle ?? ""],
          icon: GLOBAL_SEARCH_ICONS[g.kind],
          onSelect: () => navigate(item.href),
        })),
      })),
    [groups, query, navigate]
  );
}
