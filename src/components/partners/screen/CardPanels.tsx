"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Star, Trash2 } from "lucide-react";
import { useMultiCurrency } from "@/components/currency/MultiCurrencyFlag";
import { usePartnerLedgers } from "@/components/reports/PartnerLedgersFlag";
import { Button, ConfirmDialog, LoadingState, RowActionsMenu, Section, useToast } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { confirmDialogLabels } from "@/i18n/uiUnifiedLabels";
import { listPartyMergeRunsAction } from "@/lib/actions/partyMerge";
import { partyAgingAction } from "@/lib/actions/partyScreen";
import { formatGridDate, formatMoney } from "@/lib/dates/localeDate";
import { foreignBalanceText, type PartyBalanceRow } from "@/lib/partners/partyBalances";
import { isRunUndone } from "@/lib/partners/partyMerge";
import { identityLocked, MONEY_EPSILON, type Party } from "@/lib/partners/partyScreen";
import { KpiCards } from "@/views";
import { deletePartyContact, fetchPartyContacts, fetchPartyCurrencies, makePrimaryContact, partyKeys, type PartyContact } from "./data";
import { AddContactDialog } from "./PartyDialogs";

/** What they owe, what we owe and the net, from the ledger; a side the user may not see is left out. */
export function BalanceTiles({ party, balance, loading, today }: { party: Party; balance: PartyBalanceRow | null; loading: boolean; today: string }) {
  const { t, locale } = useI18n();
  const ledgers = usePartnerLedgers();
  const aging = useQuery({
    queryKey: ["party-screen", "aging", party.id, today],
    enabled: ledgers && balance !== null && party.roles.includes("customer"),
    staleTime: 60_000,
    queryFn: async () => {
      const r = await partyAgingAction(party.id, today);
      return r.success ? r.data : null;
    },
  });
  const multi = useMultiCurrency();
  const currencies = useQuery({ queryKey: partyKeys.currencies(party.id), enabled: multi && balance !== null, staleTime: 30_000, queryFn: () => fetchPartyCurrencies(party.id) });
  if (!loading && !balance) return null;
  const foreign = (side: "receivableFc" | "payableFc") => {
    const amounts = foreignBalanceText(currencies.data ?? [], side, (n, currency) => formatMoney(n, locale, { currency }));
    return amounts ? t("partyScreen.card.inCurrency", { amounts }) : undefined;
  };
  const money = (n: number | null | undefined) => (loading ? "…" : formatMoney(n, locale));
  const overdue = aging.data?.overdue ?? 0;
  const dso = aging.data?.dso ?? null;
  const owed = [
    overdue > MONEY_EPSILON ? t("partyScreen.card.overdue", { amount: formatMoney(overdue, locale) }) : null,
    dso !== null ? t("partyScreen.card.paymentDays", { days: Math.round(dso) }) : null,
  ].filter(Boolean);
  const shows = (n: number | null | undefined) => loading || (n !== null && n !== undefined);
  const kpis = [
    ...(shows(balance?.receivable)
      ? [{ key: "receivable", label: t("partyScreen.card.receivable"), value: money(balance?.receivable), detail: foreign("receivableFc"), hint: owed.join(" · ") || undefined, tone: overdue > MONEY_EPSILON ? ("attention" as const) : undefined }]
      : []),
    ...(shows(balance?.payable) ? [{ key: "payable", label: t("partyScreen.card.payable"), value: money(balance?.payable), detail: foreign("payableFc"), hint: t("partyScreen.card.importsIncluded") }] : []),
    ...(shows(balance?.net) ? [{ key: "net", label: t("partyScreen.card.net"), value: money(balance?.net), hint: t("partyScreen.card.source", { date: formatGridDate(balance?.asOf ?? today) }) }] : []),
  ];
  return <KpiCards kpis={kpis} label={t("partyScreen.card.balances")} />;
}

export function DetailsPanel({ party }: { party: Party }) {
  const { t, locale } = useI18n();
  const items: [label: string, value: string | null][] = [
    [t("partyScreen.edit.companyName"), party.companyName && party.companyName !== party.name ? party.companyName : null],
    [t("partyScreen.edit.directorName"), party.directorName],
    [t("partyScreen.edit.phone"), party.phone],
    [t("partyScreen.edit.email"), party.email],
    [t("partyScreen.edit.address"), party.address],
    [t("partyScreen.details.bank"), [party.bankName, party.iban].filter(Boolean).join(" · ") || null],
    [t("partyScreen.edit.priceTier"), party.roles.includes("customer") && party.priceTier ? t(`partyScreen.priceTiers.${party.priceTier}`) : null],
    [t("partyScreen.edit.paymentTermsDays"), party.paymentTermsDays ? t("partyScreen.details.days", { count: party.paymentTermsDays }) : null],
    [t("partyScreen.edit.creditLimit"), party.creditLimit ? formatMoney(party.creditLimit, locale) : null],
  ];
  const shown = items.filter((i) => i[1]);
  return (
    <Section title={t("partyScreen.details.title")}>
      {shown.length ? (
        <dl className="flex flex-col gap-3">
          {shown.map(([label, value]) => (
            <div key={label} className="flex min-w-0 flex-col gap-0.5">
              <dt className="ds-label">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="ds-muted">{t("partyScreen.details.empty")}</p>
      )}
      {identityLocked(party) ? <p className="ds-muted mt-3 text-[length:var(--ds-text-xs)]">{t("partyScreen.edit.locked")}</p> : null}
    </Section>
  );
}

function ContactValue({ contact }: { contact: PartyContact }) {
  if (contact.kind === "phone") return <a href={`tel:${contact.value.replace(/[^\d+]/g, "")}`}>{contact.value}</a>;
  if (contact.kind === "email") return <a href={`mailto:${contact.value}`}>{contact.value}</a>;
  return <>{contact.value}</>;
}

export function ContactsPanel({ partyId, canManage }: { partyId: string; canManage: boolean }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<PartyContact | null>(null);
  const contacts = useQuery({ queryKey: partyKeys.contacts(partyId), queryFn: () => fetchPartyContacts(partyId) });
  const refresh = () => client.invalidateQueries({ queryKey: partyKeys.contacts(partyId) });
  const run = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch {
      toast(t("partyScreen.contacts.failed"), undefined, "error");
    }
    await refresh();
  };
  return (
    <Section
      title={t("partyScreen.contacts.title")}
      actions={
        canManage ? (
          <Button variant="ghost" size="sm" icon={Plus} onClick={() => setAdding(true)}>
            {t("partyScreen.contacts.add")}
          </Button>
        ) : undefined
      }
    >
      {contacts.isLoading ? (
        <LoadingState label={t("common.loading")} rows={2} />
      ) : contacts.isError ? (
        <p className="ds-muted">{t("partyScreen.errors.load")}</p>
      ) : contacts.data?.length ? (
        <ul className="flex flex-col gap-3">
          {contacts.data.map((c) => (
            <li key={c.id} className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="break-words font-medium">
                  <ContactValue contact={c} />
                  {c.isPrimary ? <span className="ds-muted font-normal"> · {t("partyScreen.contacts.main")}</span> : null}
                </p>
                <p className="ds-muted text-[length:var(--ds-text-xs)]">{[t(`partyScreen.contacts.kinds.${c.kind}`), c.label].filter(Boolean).join(" · ")}</p>
              </div>
              {canManage ? (
                <RowActionsMenu
                  label={t("partyScreen.rowActions")}
                  items={[
                    ...(c.isPrimary ? [] : [{ key: "primary", label: t("partyScreen.contacts.makePrimary"), icon: <Star className="h-4 w-4" />, onSelect: () => void run(() => makePrimaryContact(partyId, c)) }]),
                    { key: "delete", label: t("common.delete"), icon: <Trash2 className="h-4 w-4" />, destructive: true, onSelect: () => setDeleting(c) },
                  ]}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="ds-muted">{t("partyScreen.contacts.empty")}</p>
      )}
      {adding ? (
        <AddContactDialog
          partyId={partyId}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            void refresh();
          }}
        />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          open
          onOpenChange={(o) => (o ? undefined : setDeleting(null))}
          title={t("partyScreen.contacts.deleteTitle", { value: deleting.value })}
          labels={confirmDialogLabels(t, t("partyScreen.contacts.deleteConfirm"))}
          onConfirm={() => run(() => deletePartyContact(deleting.id))}
        />
      ) : null}
    </Section>
  );
}

/** Cards merged into this one (PARTY-5, admins); nothing while PARTY_MERGE is off or there is none. */
export function HistoryPanel({ partyId }: { partyId: string }) {
  const { t } = useI18n();
  const runs = useQuery({
    queryKey: ["party-screen", "merges"],
    staleTime: 60_000,
    queryFn: async () => {
      const r = await listPartyMergeRunsAction();
      return r.success ? r.data : [];
    },
  });
  const merged = (runs.data ?? []).filter((r) => r.targetId === partyId && !isRunUndone(r));
  if (!merged.length) return null;
  return (
    <Section title={t("partyScreen.history.title")}>
      <p>{t("partyScreen.history.merged", { count: merged.length })}</p>
      <ul className="ds-muted mt-2 flex flex-col gap-1 text-[length:var(--ds-text-xs)]">
        {merged.map((r) => (
          <li key={r.runId}>{[r.sourceName, r.mergedAt ? formatGridDate(r.mergedAt) : null].filter(Boolean).join(" · ")}</li>
        ))}
      </ul>
      <Link className="mt-2 inline-block underline underline-offset-2" href="/settings/party-report">
        {t("partyScreen.history.undo")}
      </Link>
    </Section>
  );
}
