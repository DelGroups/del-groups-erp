"use client";

import { usePiecesGeneral } from "@/components/products/PiecesGeneral";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { ArrowLeftRight, ArrowRightLeft, BarChart3, Landmark, Percent, PiggyBank, CalendarDays, ChartColumn, FileBarChart, FileCheck2, FolderOpen, Inbox, Layers, ListTodo, Scale, Ship, ShieldCheck, SlidersHorizontal, Tags, Users, type LucideIcon } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { useNewUi } from "@/components/shell/NewUiProvider";
import { usePartnerLedgers } from "@/components/reports/PartnerLedgersFlag";
import { useLotTracking } from "@/modules/inventory";
import { usePartyScreen } from "@/components/partners/PartyScreenFlag";
import { useAccountingGuard } from "@/components/guard/AccountingGuardFlag";
import { useBudgetMenu, useCashTransfersFlag, useOwnerFundsFlag, useVatGlFlag } from "@/modules/accounting";
import { useStockTransfersV2 } from "@/modules/inventory";
import { useEnabledModules } from "@/hooks/useEnabledModules";
import { useSettingsItems } from "@/components/settings/useSettingsItems";
import { SETTINGS_HOME } from "@/lib/settings/items";
import type { ModuleId } from "@/modules/types";
import { useI18n } from "@/i18n/I18nProvider";
import { getNavItemPermission, getRequiredPermission } from "@/lib/auth/routePermissions";
import { NAV_SECTIONS, type NavItem, type NavSection } from "@/lib/navigation/navConfig";
import { buildBreadcrumbsFromPath } from "@/lib/navigation/breadcrumbs";
import {
  appCrumbs,
  appForPath,
  bestItem,
  nextTrail,
  parseTrail,
  trailCrumbs,
  withoutNewForm,
  SHELL_EXTRA_ITEMS,
  extraItemsFor,
  replaceSectionItems,
  TRAIL_STORAGE_KEY,
  visibleSections,
  withExtraItems,
  type Crumb,
  type TrailEntry,
} from "@/lib/shell/shell";

const EXTRA_ICONS: Record<string, LucideIcon> = { "/polywood": Layers, "/comissions/report": FileBarChart, "/calendar": CalendarDays, "/todo": ListTodo, "/documents": FolderOpen, "/crm/leads": Inbox, "/crm/reports": ChartColumn, "/crm/config": SlidersHorizontal, "/imports": Ship, "/settings/imports": Ship, "/imports/reports": BarChart3, "/dashboard/reports/partner-statement": FileCheck2, "/dashboard/reports/debtors": Scale, "/inventory/lots": Tags, "/finance/guard": ShieldCheck, "/cash-bank/transfers": ArrowLeftRight, "/finance/owner-funds": Landmark, "/finance/vat": Percent, "/budget": PiggyBank, "/inventory/transfers": ArrowRightLeft, "/partners": Users };

export interface ShellApp {
  id: string;
  title: string;
  icon: LucideIcon;
  /** Where the tile opens: the app's first menu item. */
  href: string;
  /** `group`: the settings list's group (Settings); other apps are grouped by path (appMenu.ts). */
  items: { path: string; title: string; icon: LucideIcon; group?: string }[];
}

/** The apps this user may open (same rule as the classic sidebar) and the app of the current page. */
export function useShellApps(): {
  apps: ShellApp[];
  current: ShellApp | null;
  currentItemPath: string | null;
  /** Unified UI (UI-7): App › Page › Record crumbs of any path, from the same page list. */
  crumbsFor: (path: string) => Crumb[];
} {
  const { t } = useI18n();
  const { can, isAdmin } = useAuth();
  const { isEnabled } = useEnabledModules();
  const pathname = usePathname();
  const { newCrm, newImports } = useNewUi();
  const partnerLedgers = usePartnerLedgers();
  const lotTracking = useLotTracking();
  const accountingGuard = useAccountingGuard();
  const cashTransfers = useCashTransfersFlag();
  const ownerFunds = useOwnerFundsFlag();
  const vatGl = useVatGlFlag();
  const budget = useBudgetMenu();
  const piecesGeneral = usePiecesGeneral();
  const stockTransfersV2 = useStockTransfersV2();
  // Any one of three permissions opens the counterparty list; a route rule holds only one.
  const partyScreen = usePartyScreen() && (isAdmin || can("can_view_customers") || can("can_view_suppliers") || can("can_view_consignments"));

  const { items: settingsItems, v2: settingsV2 } = useSettingsItems();

  const sections = useMemo(
    () => {
      const visible = visibleSections<NavItem, NavSection>(
        withExtraItems<NavItem, NavSection>(NAV_SECTIONS, extraItemsFor(SHELL_EXTRA_ITEMS, { newCrm, newImports, partnerLedgers, lotTracking, accountingGuard, cashTransfers, ownerFunds, stockTransfersV2, vatGl, partyScreen, budget }), (e) => ({
          path: e.path,
          titleKey: e.path === "/polywood" && piecesGeneral ? "pieces.pageTitle" : e.titleKey,
          module: e.module as NavItem["module"],
          icon: EXTRA_ICONS[e.path] ?? Layers,
        })),
        {
        isEnabled: (m) => isEnabled(m as Parameters<typeof isEnabled>[0]),
        isAdmin,
        // Menu items: their menu permission; extra pages: the page's route permission.
          permissionFor: (path) => getNavItemPermission(path) ?? getRequiredPermission(path),
          can: (p) => can(p as Parameters<typeof can>[0]),
        }
      );
      // SET-1: the Settings app lists the one settings list (same pages, names and rules as
      // the SETTINGS_V2 menu), not the module menus. With SETTINGS_V2 the hub
      // comes first, so the launcher tile and the palette open it.
      const settings = NAV_SECTIONS.find((s) => s.id === "settings");
      if (!settings) return visible;
      const items: NavItem[] = settingsItems.map((i) => ({ path: i.path, titleKey: i.titleKey, icon: i.Icon, module: (i.module ?? "core") as ModuleId }));
      if (settingsV2 && items.length) items.unshift({ path: SETTINGS_HOME, titleKey: "settingsNav.allSettings", icon: settings.icon, module: "core" as ModuleId });
      return replaceSectionItems<NavItem, NavSection>(visible, NAV_SECTIONS.map((s) => s.id), settings, items);
    },
    [can, isAdmin, isEnabled, newCrm, newImports, partnerLedgers, lotTracking, accountingGuard, cashTransfers, ownerFunds, stockTransfersV2, vatGl, partyScreen, budget, settingsItems, settingsV2]
  );

  const apps = useMemo<ShellApp[]>(() => {
    const settingsGroup = new Map(settingsItems.map((i) => [i.path, i.group as string]));
    return sections.map((s) => ({
      id: s.id,
      title: t(s.titleKey),
      icon: s.icon,
      href: s.items[0].path,
      items: s.items.map((i) => ({ path: i.path, title: t(i.titleKey), icon: i.icon, ...(s.id === "settings" && settingsGroup.has(i.path) ? { group: settingsGroup.get(i.path) } : {}) })),
    }));
  }, [sections, settingsItems, t]);

  const crumbsFor = useCallback(
    (path: string): Crumb[] => {
      const hit = bestItem<NavItem, NavSection>(sections, path);
      const app = hit ? (apps.find((a) => a.id === hit.section.id) ?? null) : null;
      const item = hit && app ? (app.items.find((i) => i.path === hit.item.path) ?? null) : null;
      return appCrumbs({ app, item, pathname: path, t });
    },
    [sections, apps, t]
  );

  const currentSection = appForPath<NavItem, NavSection>(sections, pathname);
  const current = currentSection ? (apps.find((a) => a.id === currentSection.id) ?? null) : null;
  const currentItemPath = bestItem<NavItem, NavSection>(sections, pathname)?.item.path ?? null;
  return { apps, current, currentItemPath, crumbsFor };
}

// ── Breadcrumb trail ─────────────────────────────────────────────────────────

let shellNavigationPending = false;

/** Call before navigating from the shell's own navigation: the next page starts a new trail. */
export function markShellNavigation(): void {
  shellNavigationPending = true;
}

function readTrail(): TrailEntry[] {
  try {
    return parseTrail(sessionStorage.getItem(TRAIL_STORAGE_KEY));
  } catch {
    return [];
  }
}

// The trail as a small external store: the server (and hydration) see an empty trail, the
// browser the stored one once the page has mounted.
const EMPTY: TrailEntry[] = [];
let trailSnapshot: TrailEntry[] = EMPTY;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
function publish(next: TrailEntry[]) {
  trailSnapshot = next;
  for (const fn of listeners) fn();
}

// Names of record pages ("/crm/<id>" → the deal's title), set by the page once it has loaded
// the record, so crumbs show the name instead of an id.
const recordLabels = new Map<string, string>();

/** The name a record page gave itself ("/sales/<id>" → "SS-2026-00123"), or null; the assistant panel shows it as its context. */
export function recordLabelFor(path: string): string | null {
  return recordLabels.get(path) ?? null;
}

/** The name a record page gave `path`, kept current (the classic top bar uses it for its last crumb). */
export function useRecordLabel(path: string): string | null {
  return useSyncExternalStore(subscribe, () => recordLabels.get(path) ?? null, () => null);
}

/** A record page names its crumb (view engine forms, prompt 17). */
export function useRecordCrumb(label: string | null | undefined): void {
  const pathname = usePathname();
  useEffect(() => {
    if (!label) return;
    recordLabels.set(pathname, label);
    const trail = readTrail();
    const next = trail.map((e) => (e.path === pathname ? { ...e, label } : e));
    try {
      sessionStorage.setItem(TRAIL_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable: the trail lives only in memory
    }
    publish(trail.length ? next : [...trailSnapshot]);
  }, [label, pathname]);
}

function withRecordLabel(crumbs: Crumb[], path: string): Crumb[] {
  const label = recordLabels.get(path);
  if (!label || !crumbs.length) return crumbs;
  return [...crumbs.slice(0, -1), { ...crumbs[crumbs.length - 1], label }];
}

/**
 * Crumbs of the current page that keep the path between related records: opening invoice B
 * from customer A shows "Customers › A › B"; going back to A cuts the trail at A; anything
 * opened from the launcher, app tabs, palette or drawer starts fresh.
 */
export function useBreadcrumbTrail(baseFor?: (path: string) => Crumb[]): Crumb[] {
  const pathname = usePathname();
  const { t } = useI18n();
  const trail = useSyncExternalStore(subscribe, () => trailSnapshot, () => EMPTY);
  // Unified UI (UI-7): App › Page › Record from the shell's page list; otherwise the path crumbs.
  const crumbsOf = useCallback((path: string) => (baseFor ? baseFor(path) : buildBreadcrumbsFromPath(path, t)), [baseFor, t]);

  useEffect(() => {
    const base = crumbsOf(pathname);
    const label = recordLabels.get(pathname) ?? base.at(-1)?.label ?? document.title ?? pathname;
    const from = baseFor ? withoutNewForm(readTrail(), pathname) : readTrail();
    const next = nextTrail(from, { path: pathname, label }, shellNavigationPending);
    shellNavigationPending = false;
    try {
      sessionStorage.setItem(TRAIL_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable: the trail lives only in memory
    }
    publish(next);
  }, [pathname, crumbsOf, baseFor]);

  return useMemo(() => {
    if (!trail.length || trail.at(-1)?.path !== pathname) return withRecordLabel(crumbsOf(pathname), pathname);
    return trailCrumbs(trail, withRecordLabel(crumbsOf(trail[0].path), trail[0].path));
  }, [trail, pathname, crumbsOf]);
}
