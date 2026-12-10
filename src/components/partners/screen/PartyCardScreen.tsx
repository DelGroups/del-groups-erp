"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileCheck2, HandCoins, Pencil, Plus, ShoppingCart, Truck, Users } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import PaymentFormModal from "@/components/payments/PaymentFormModal";
import { usePartnerLedgers } from "@/components/reports/PartnerLedgersFlag";
import { useRecordCrumb } from "@/components/shell/useShell";
import { ConfirmDialog, EmptyState, ErrorState, LoadingState, PageFrame, PageHeader, Tabs, useToast, type HeaderAction } from "@/design-system/components";
import { useEnabledModules } from "@/hooks/useEnabledModules";
import { useI18n } from "@/i18n/I18nProvider";
import { confirmDialogLabels } from "@/i18n/uiUnifiedLabels";
import { bakuToday } from "@/lib/documents/dateChange";
import { addableRoles, canSeeParty, partyInitials, type Party } from "@/lib/partners/partyScreen";
import { partnerStatementHref } from "@/lib/reports/partnerStatement";
import { PartnerStatementPanel } from "@/modules/accounting/pages";
import { ViewScope } from "@/views";
import { BalanceTiles, ContactsPanel, DetailsPanel, HistoryPanel } from "./CardPanels";
import { ContractsTab, DocumentsTab, NotesTab, PaymentsTab } from "./CardTabs";
import { addPartyRole, fetchParty, fetchPartyBalances, fetchPartyDocs, partyKeys } from "./data";
import { EditPartyDrawer } from "./PartyDialogs";
import { MenuButton, PartyGuard, PhoneKpis, RoleChips, usePartyAccess, type MenuAction } from "./parts";

type TabId = "documents" | "statement" | "payments" | "contracts" | "notes";

/** PARTY_SCREEN: one counterparty with everything about it. */
export default function PartyCardScreen({ id }: { id: string }) {
  return (
    <ViewScope>
      <PartyGuard>
        <Loader id={id} />
      </PartyGuard>
    </ViewScope>
  );
}

function Loader({ id }: { id: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const access = usePartyAccess();
  const party = useQuery({ queryKey: partyKeys.card(id), queryFn: () => fetchParty(id) });
  // A card merged into another one: old links open the one that was kept.
  const mergedInto = party.data?.mergedIntoId ?? null;
  useEffect(() => {
    if (mergedInto) router.replace(`/partners/${mergedInto}`);
  }, [mergedInto, router]);

  if (party.isError) return <ErrorState title={t("partyScreen.errors.load")} description={party.error.message} retryLabel={t("views.retry")} onRetry={() => void party.refetch()} />;
  if (party.isLoading || mergedInto) return <LoadingState label={t("common.loading")} variant="form" />;
  if (!party.data || party.data.isDeleted || !canSeeParty(party.data, access)) return <EmptyState icon={Users} title={t("partners.notFound")} />;
  return <PartyCard key={party.data.id} party={party.data} />;
}

function PartyCard({ party }: { party: Party }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const { can, isAdmin } = useAuth();
  const { isEnabled } = useEnabledModules();
  const client = useQueryClient();
  const access = usePartyAccess();
  const ledgers = usePartnerLedgers();
  const [tab, setTab] = useState<TabId>("documents");
  const [editOpen, setEditOpen] = useState(false);
  const [paying, setPaying] = useState(false);
  const [addingRole, setAddingRole] = useState<"customer" | "supplier" | null>(null);
  useRecordCrumb(party.name);

  const may = { customers: access.manageCustomers, suppliers: access.manageSuppliers };
  const today = bakuToday();
  const refresh = () => client.invalidateQueries({ queryKey: partyKeys.all });

  const balances = useQuery({ queryKey: partyKeys.balances, queryFn: fetchPartyBalances, enabled: access.customers || access.suppliers, staleTime: 30_000 });
  const balance = balances.data?.find((b) => b.partyId === party.id) ?? null;
  const docs = useQuery({ queryKey: [...partyKeys.docs(party.id), party.customerId, party.supplierId], queryFn: () => fetchPartyDocs(party, today) });

  const finance = isAdmin || can("can_manage_finance");
  const newDocs: MenuAction[] = [
    ...(party.customerId && (isAdmin || can("can_create_invoice")) ? [{ key: "sale", label: t("partyScreen.newDoc.sale"), icon: ShoppingCart, href: "/sales/new" }] : []),
    ...(party.supplierId && (isAdmin || can("can_create_purchase")) ? [{ key: "purchase", label: t("partyScreen.newDoc.purchase"), icon: Truck, href: "/purchases/new" }] : []),
    ...(finance && isEnabled("accounting") ? [{ key: "payment", label: t("partyScreen.newDoc.payment"), icon: HandCoins, onSelect: () => setPaying(true) }] : []),
  ];
  const secondary: HeaderAction[] = [
    ...(ledgers ? [{ id: "statement", label: t("partyScreen.statement"), icon: FileCheck2, href: partnerStatementHref(party.id) }] : []),
    ...(may.customers || may.suppliers ? [{ id: "edit", label: t("partyScreen.edit.action"), icon: Pencil, onSelect: () => setEditOpen(true) }] : []),
  ];
  // The old pages keep what this card does not do yet: deleting, the opening balance, custom fields.
  const more: HeaderAction[] = [
    ...(party.customerId && may.customers ? [{ id: "oldCustomer", label: t("partyScreen.oldCustomer"), icon: Users, href: `/customers?view=old&record=${party.customerId}` }] : []),
    ...(party.supplierId && may.suppliers ? [{ id: "oldSupplier", label: t("partyScreen.oldSupplier"), icon: Truck, href: `/suppliers?view=old&record=${party.supplierId}` }] : []),
  ];
  const type = party.entityType ? t(`partyScreen.types.${party.entityType}`) : null;

  const addRole = async (role: "customer" | "supplier") => {
    try {
      await addPartyRole(party.id, role);
      toast(t("partyScreen.addRole.done"), undefined, "success");
    } catch (err) {
      toast(t("partyScreen.addRole.failed"), err instanceof Error ? err.message : undefined, "error");
    }
    await refresh();
  };

  return (
    <>
      <PageFrame
        header={
          <div className="flex min-w-0 items-center gap-4">
            <span
              className="hidden h-14 w-14 shrink-0 place-items-center rounded-full text-[length:var(--ds-text-lg)] font-semibold sm:grid"
              style={{ background: "var(--ds-brand-soft)", color: "var(--ds-brand)" }}
              aria-hidden
            >
              {partyInitials(party.name)}
            </span>
            <div className="min-w-0 flex-1">
              <PageHeader
                title={party.name}
                description={[party.code, type, party.voen ? `${t("partyScreen.columns.voen")} ${party.voen}` : null].filter(Boolean).join(" · ")}
                secondary={secondary}
                more={more}
                primary={newDocs.length ? <MenuButton label={t("partyScreen.newDoc.action")} icon={Plus} actions={newDocs} /> : undefined}
              />
              <div className="mt-2 flex flex-wrap items-center gap-1">
                <RoleChips roles={party.roles} wrap />
                <MenuButton
                  label={t("partyScreen.addRole.action")}
                  icon={Plus}
                  variant="ghost"
                  size="sm"
                  actions={addableRoles(party, may).map((r) => ({ key: r, label: t(`partyScreen.roles.${r}`), onSelect: () => setAddingRole(r) }))}
                />
              </div>
            </div>
          </div>
        }
        kpis={
          <PhoneKpis>
            <BalanceTiles party={party} balance={balance} loading={balances.isLoading} today={today} />
          </PhoneKpis>
        }
      >
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0">
            <Tabs
              label={t("partyScreen.tabs.label")}
              value={tab}
              onValueChange={(v) => setTab(v as TabId)}
              items={[
                { id: "documents", label: t("partyScreen.tabs.documents"), count: docs.data?.docs.length },
                { id: "statement", label: t("partyScreen.tabs.statement") },
                { id: "payments", label: t("partyScreen.tabs.payments") },
                { id: "contracts", label: t("partyScreen.tabs.contracts") },
                { id: "notes", label: t("partyScreen.tabs.notes") },
              ]}
            >
              <div className="pt-4">
                {tab === "documents" ? <DocumentsTab result={docs.data} loading={docs.isLoading} failed={docs.isError} onRetry={() => void docs.refetch()} /> : null}
                {tab === "statement" ? ledgers ? <PartnerStatementPanel partnerId={party.id} /> : <EmptyState icon={FileCheck2} title={t("partyScreen.statementOff")} /> : null}
                {tab === "payments" ? <PaymentsTab partyId={party.id} /> : null}
                {tab === "contracts" ? <ContractsTab partyId={party.id} /> : null}
                {tab === "notes" ? <NotesTab party={party} /> : null}
              </div>
            </Tabs>
          </div>
          <aside className="flex min-w-0 flex-col gap-6" aria-label={t("partyScreen.details.title")}>
            <DetailsPanel party={party} />
            <ContactsPanel partyId={party.id} canManage={may.customers || may.suppliers || finance} />
            {isAdmin ? <HistoryPanel partyId={party.id} /> : null}
          </aside>
        </div>
      </PageFrame>

      {editOpen ? (
        <EditPartyDrawer
          party={party}
          may={may}
          onClose={() => setEditOpen(false)}
          onSaved={() => {
            setEditOpen(false);
            toast(t("partyScreen.edit.saved"), undefined, "success");
            void refresh();
          }}
        />
      ) : null}
      {addingRole ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => (o ? undefined : setAddingRole(null))}
          title={t("partyScreen.addRole.title", { name: party.name, role: t(`partyScreen.roles.${addingRole}`) })}
          description={t(`partyScreen.addRole.${addingRole}`)}
          danger={false}
          labels={confirmDialogLabels(t, t("partyScreen.addRole.confirm"))}
          onConfirm={() => addRole(addingRole)}
        />
      ) : null}
      {paying ? (
        <PaymentFormModal
          open
          defaultPartnerId={party.id}
          defaultPaymentType={party.customerId ? "in" : "out"}
          onClose={() => setPaying(false)}
          onSaved={() => {
            setPaying(false);
            void refresh();
          }}
        />
      ) : null}
    </>
  );
}
