"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { NAV_SECTIONS } from "@/lib/navigation/navConfig";
import { useShellStore } from "@/stores/shellStore";
import { useAuth } from "@/components/auth/AuthProvider";
import { getNavItemPermission } from "@/lib/auth/routePermissions";
import { useEnabledModules } from "@/hooks/useEnabledModules";
import { useI18n } from "@/i18n/I18nProvider";
import { FilePlus, Receipt, UserPlus } from "lucide-react";
import { GLOBAL_SEARCH_ICONS, useGlobalSearch } from "@/components/search/GlobalSearch";

const QUICK_ACTIONS = [
  { key: "createInvoice", path: "/sales/new", icon: FilePlus },
  { key: "addCustomer", path: "/customers", icon: UserPlus },
  { key: "addExpense", path: "/expenses", icon: Receipt },
] as const;

export default function CommandPalette() {
  const router = useRouter();
  const { t } = useI18n();
  const { can, isAdmin } = useAuth();
  const open = useShellStore((s) => s.commandPaletteOpen);
  const setOpen = useShellStore((s) => s.setCommandPaletteOpen);
  // SEARCH-1: documents by number, partners and products from the database (GLOBAL_SEARCH).
  const [query, setQuery] = useState("");
  const search = useGlobalSearch(open ? query : "");

  const { isEnabled } = useEnabledModules();
  const visibleSections = useMemo(() => {
    return NAV_SECTIONS.map((section) => ({
      ...section,
      items: section.items.filter((item) => {
        if (!isEnabled(item.module)) return false;
        if (isAdmin) return true;
        const permission = getNavItemPermission(item.path);
        if (!permission) return true;
        return can(permission);
      }),
    })).filter((section) => section.items.length > 0);
  }, [can, isAdmin, isEnabled]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen(true);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [setOpen]);

  const navigate = (path: string) => {
    setOpen(false);
    router.push(path);
  };

  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <CommandInput placeholder={t("shell.searchPlaceholder")} value={query} onValueChange={setQuery} />
      <CommandList>
        <CommandEmpty>{search.searching ? t("globalSearch.searching") : t("shell.noResults")}</CommandEmpty>

        {search.groups.map((group) => {
          const Icon = GLOBAL_SEARCH_ICONS[group.kind];
          return (
            <CommandGroup key={`search:${group.kind}`} heading={group.heading}>
              {group.items.map((item) => (
                <CommandItem
                  key={`${group.kind}:${item.hit.id}`}
                  // The database matched the text (folded, no dashes); the query keeps the item visible.
                  value={`${query} ${item.label} ${item.hit.id}`}
                  onSelect={() => navigate(item.href)}
                >
                  <Icon className="h-4 w-4 text-app-muted" />
                  <span>{item.label}</span>
                  {item.detail ? <span className="ml-auto truncate text-xs text-app-muted">{item.detail}</span> : null}
                </CommandItem>
              ))}
            </CommandGroup>
          );
        })}

        <CommandGroup heading={t("shell.quickActions")}>
          {QUICK_ACTIONS.map((action) => {
            const Icon = action.icon;
            return (
              <CommandItem
                key={action.key}
                value={`${t(`shell.${action.key}`)} ${action.path}`}
                onSelect={() => navigate(action.path)}
              >
                <Icon className="h-4 w-4 text-app-muted" />
                <span>{t(`shell.${action.key}`)}</span>
              </CommandItem>
            );
          })}
        </CommandGroup>

        <CommandSeparator />

        {visibleSections.map((section) => (
          <CommandGroup key={section.id} heading={t(section.titleKey)}>
            {section.items.map((item) => {
              const Icon = item.icon;
              const label = t(item.titleKey);
              const value = [label, item.path, ...(item.keywords ?? [])].join(" ");
              return (
                <CommandItem key={item.path} value={value} onSelect={() => navigate(item.path)}>
                  <Icon className="h-4 w-4 text-app-muted" />
                  <span>{label}</span>
                  <span className="ml-auto text-xs text-app-muted">{item.path}</span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}

      </CommandList>
    </CommandDialog>
  );
}
