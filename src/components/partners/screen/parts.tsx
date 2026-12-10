"use client";

import React from "react";
import Link from "next/link";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { ChevronDown, ShieldAlert, type LucideIcon } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { Button, Chip, EmptyState, LoadingState, useDesignScope, type ChipTone } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { canSeeParties, type PartyAccess, type PartyRole } from "@/lib/partners/partyScreen";

const ROLE_TONE: Record<PartyRole, ChipTone> = {
  customer: "info",
  supplier: "warning",
  consignee: "brand",
  owner: "neutral",
  carrier: "neutral",
  broker: "neutral",
};

/** The roles of a party as chips: on one line in the list, wrapping on the card. */
export function RoleChips({ roles, wrap = false }: { roles: readonly PartyRole[]; wrap?: boolean }) {
  const { t } = useI18n();
  if (!roles.length) return <span className="ds-muted">—</span>;
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 ${wrap ? "flex-wrap" : ""}`}>
      {roles.map((r) => (
        <Chip key={r} tone={ROLE_TONE[r]}>
          {t(`partyScreen.roles.${r}`)}
        </Chip>
      ))}
    </span>
  );
}

export function usePartyAccess(): PartyAccess & { manageCustomers: boolean; manageSuppliers: boolean } {
  const { can, isAdmin } = useAuth();
  return {
    customers: isAdmin || can("can_view_customers"),
    suppliers: isAdmin || can("can_view_suppliers"),
    consignments: isAdmin || can("can_view_consignments"),
    manageCustomers: isAdmin || can("can_manage_customers"),
    manageSuppliers: isAdmin || can("can_manage_suppliers"),
  };
}

/** The screen opens with any of three permissions, which the one-permission route rules cannot say. */
export function PartyGuard({ children }: { children: React.ReactNode }) {
  const { ready, loading, user } = useAuth();
  const { t } = useI18n();
  const access = usePartyAccess();
  if (loading || !ready) return <LoadingState label={t("permission.checking")} variant="list" rows={6} />;
  if (!user) return null;
  if (!canSeeParties(access)) return <EmptyState icon={ShieldAlert} title={t("permission.deniedTitle")} description={t("permission.deniedBody")} />;
  return <>{children}</>;
}

export interface MenuAction {
  key: string;
  label: string;
  icon?: LucideIcon;
  href?: string;
  onSelect?: () => void;
}

/** A button that opens a menu; with one action it is that action's own button. */
export function MenuButton({ label, icon: Icon, actions, variant = "primary", size, className }: { label: string; icon?: LucideIcon; actions: readonly MenuAction[]; variant?: "primary" | "ghost"; size?: "sm"; className?: string }) {
  const { portalContainer } = useDesignScope();
  if (!actions.length) return null;
  const only = actions.length === 1 ? actions[0] : null;
  if (only && !only.href) {
    return (
      <Button variant={variant} size={size} icon={Icon} className={className} onClick={() => only.onSelect?.()}>
        {label}
      </Button>
    );
  }
  return (
    <Dropdown.Root modal={false}>
      <Dropdown.Trigger asChild>
        <Button variant={variant} size={size} icon={Icon} className={className}>
          {label}
          <ChevronDown className="h-4 w-4" aria-hidden />
        </Button>
      </Dropdown.Trigger>
      <Dropdown.Portal container={portalContainer ?? undefined}>
        <Dropdown.Content align="end" sideOffset={4} collisionPadding={8} className="ds-menu min-w-44">
          {actions.map((a) => {
            const body = (
              <>
                {a.icon ? <a.icon className="h-4 w-4" aria-hidden /> : null}
                <span className="truncate">{a.label}</span>
              </>
            );
            return a.href ? (
              <Dropdown.Item key={a.key} asChild className="ds-menu-item">
                <Link href={a.href}>{body}</Link>
              </Dropdown.Item>
            ) : (
              <Dropdown.Item key={a.key} className="ds-menu-item" onSelect={() => a.onSelect?.()}>
                {body}
              </Dropdown.Item>
            );
          })}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

/** Phones show at most two key figures above the content (PAGE-3). */
export function PhoneKpis({ children }: { children: React.ReactNode }) {
  return <div className="col-span-full max-sm:[&_.ds-kpi-grid>:nth-child(n+3)]:hidden">{children}</div>;
}
