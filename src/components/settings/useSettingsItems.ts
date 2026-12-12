"use client";

import { useDocDateChangeFlag } from "@/components/documents/DocDateChangeFlag";
import { useLotTracking } from "@/modules/inventory";
import { useCoaSettingsFlag, useCostCentersFlag } from "@/modules/accounting";
import { useMultiCurrency } from "@/components/currency/MultiCurrencyFlag";
import { useMemo } from "react";
import {
  Barcode,
  Blocks,
  Boxes,
  Brain,
  Building2,
  CalendarClock,
  ClipboardCheck,
  Coins,
  CreditCard,
  Database,
  KanbanSquare,
  Landmark,
  Layers,
  ListTree,
  Percent,
  Scale,
  ScrollText,
  Settings,
  ShieldCheck,
  Ship,
  ShoppingBag,
  Sparkles,
  Split,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { useAssistantUi } from "@/components/assistant/AssistantProvider";
import { useNewUi } from "@/components/shell/NewUiProvider";
import { useEnabledModules } from "@/hooks/useEnabledModules";
import { useI18n } from "@/i18n/I18nProvider";
import { isBarcodeModuleEnabled } from "@/lib/features/barcodeModule";
import { billingPageEnabled } from "@/lib/billing/overview";
import { SETTINGS_GROUPS, visibleSettingsItems, type SettingsGroupId, type SettingsItem } from "@/lib/settings/items";
import type { ModuleId } from "@/modules/types";
import type { PermissionKey } from "@/types/database.types";

const ICONS: Record<string, LucideIcon> = {
  Barcode,
  Blocks,
  Boxes,
  Brain,
  Building2,
  CalendarClock,
  ClipboardCheck,
  Coins,
  CreditCard,
  Database,
  KanbanSquare,
  Landmark,
  Layers,
  ListTree,
  Percent,
  Scale,
  ScrollText,
  ShieldCheck,
  Ship,
  ShoppingBag,
  Sparkles,
  Split,
  Users,
};

export function settingsIcon(name: string): LucideIcon {
  return ICONS[name] ?? Settings;
}

// Next inlines NEXT_PUBLIC_* only when referenced by name. Off unless "true" (prompt 13).
const BILLING_PAGE = billingPageEnabled({ NEXT_PUBLIC_BILLING_PAGE_ENABLED: process.env.NEXT_PUBLIC_BILLING_PAGE_ENABLED });

export interface SettingsNavItem extends SettingsItem {
  title: string;
  description: string;
  groupTitle: string;
  Icon: LucideIcon;
}

/**
 * The settings pages this user may open (SET-1), translated: one list for the shell's Settings
 * app, the command palette and the SETTINGS_V2 hub and side menu.
 * `v2` is true while SETTINGS_V2 is on for this user (server flag).
 */
export function useSettingsItems(): { items: SettingsNavItem[]; v2: boolean } {
  const { can, isAdmin } = useAuth();
  const { isEnabled } = useEnabledModules();
  const { newImports, settingsV2: v2 } = useNewUi();
  const docDateChange = useDocDateChangeFlag();
  const lotTracking = useLotTracking();
  const assistantV2 = useAssistantUi().active;
  const coaSettings = useCoaSettingsFlag();
  const multiCurrency = useMultiCurrency();
  const costCenters = useCostCentersFlag();
  const { t } = useI18n();

  const items = useMemo(() => {
    const groupTitle = new Map<SettingsGroupId, string>(SETTINGS_GROUPS.map((g) => [g.id, t(g.titleKey)]));
    return visibleSettingsItems({
      can: (p) => can(p as PermissionKey),
      isAdmin,
      isEnabled: (m) => isEnabled(m as ModuleId | undefined),
      flags: { barcode: isBarcodeModuleEnabled(), billing: BILLING_PAGE, newImports, docDateChange, lotTracking, assistantV2, coaSettings, multiCurrency, costCenters },
      v2,
    }).map((item) => ({
      ...item,
      title: t(item.titleKey),
      description: t(item.descriptionKey),
      groupTitle: groupTitle.get(item.group) ?? "",
      Icon: settingsIcon(item.icon),
    }));
  }, [can, isAdmin, isEnabled, newImports, docDateChange, lotTracking, assistantV2, coaSettings, multiCurrency, costCenters, v2, t]);

  return { items, v2 };
}
