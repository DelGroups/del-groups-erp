"use client";

import React, { useMemo } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { FileText, HandCoins } from "lucide-react";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { useNewUi } from "@/components/shell/NewUiProvider";
import { Chip, EmptyState, ErrorState, MoneyCell } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { formatGridDate } from "@/lib/dates/localeDate";
import { docStatusTone, PARTY_DOC_STATUSES, type Party, type PartyDoc } from "@/lib/partners/partyScreen";
import { RecordChatter } from "@/views/chatter/RecordChatter";
import { DOC_LIMIT, fetchPartyContracts, fetchPartyPayments, partyKeys, type PartyContractRow, type PartyDocs, type PartyPaymentRow } from "./data";

const LINK = "underline-offset-2 hover:underline";
const date = (v: string | null) => formatGridDate(v, { empty: "—" });

function TabError({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return <ErrorState title={t("partyScreen.errors.load")} retryLabel={t("views.retry")} onRetry={onRetry} />;
}

function StatusChip({ status }: { status: string | null }) {
  const { t } = useI18n();
  if (!status) return <>—</>;
  const known = (PARTY_DOC_STATUSES as readonly string[]).includes(status);
  return <Chip tone={docStatusTone(status)}>{known ? t(`partyScreen.status.${status}`) : status}</Chip>;
}

export function DocumentsTab({ result, loading, failed, onRetry }: { result: PartyDocs | undefined; loading: boolean; failed: boolean; onRetry: () => void }) {
  const { t, locale } = useI18n();
  const columns = useMemo<StandardColumn<PartyDoc>[]>(
    () => [
      { key: "date", header: t("partyScreen.docs.date"), type: "date", cell: (d) => date(d.date), sortValue: (d) => d.date },
      {
        key: "number",
        header: t("partyScreen.docs.document"),
        width: 150,
        cell: (d) =>
          d.href ? (
            <Link className={LINK} href={d.href}>
              {d.number ?? t(`partyScreen.docs.kinds.${d.kind}`)}
            </Link>
          ) : (
            (d.number ?? "—")
          ),
        sortValue: (d) => d.number,
      },
      { key: "kind", header: t("partyScreen.docs.kind"), width: 140, cell: (d) => t(`partyScreen.docs.kinds.${d.kind}`), sortValue: (d) => t(`partyScreen.docs.kinds.${d.kind}`) },
      { key: "status", header: t("partyScreen.docs.status"), type: "status", width: 160, cell: (d) => <StatusChip status={d.status} />, sortValue: (d) => d.status },
      { key: "amount", header: t("partyScreen.docs.amount"), type: "money", width: 115, cell: (d) => <MoneyCell value={d.amount} locale={locale} currency={null} />, sortValue: (d) => d.amount },
    ],
    [t, locale]
  );
  if (failed) return <TabError onRetry={onRetry} />;
  return (
    <div className="flex flex-col gap-2">
      <StandardGrid<PartyDoc>
        id="party-documents"
        label={t("partyScreen.tabs.documents")}
        columns={columns}
        rows={result?.docs ?? []}
        rowKey={(d) => d.key}
        loading={loading}
        empty={<EmptyState icon={FileText} title={t("partyScreen.docs.empty")} />}
      />
      {result?.limited ? <p className="ds-muted text-[length:var(--ds-text-xs)]">{t("partyScreen.docs.limited", { count: DOC_LIMIT })}</p> : null}
    </div>
  );
}

export function PaymentsTab({ partyId }: { partyId: string }) {
  const { t, locale } = useI18n();
  const payments = useQuery({ queryKey: partyKeys.payments(partyId), queryFn: () => fetchPartyPayments(partyId) });
  const columns: StandardColumn<PartyPaymentRow>[] = [
    { key: "date", header: t("partyScreen.docs.date"), type: "date", cell: (p) => date(p.date), sortValue: (p) => p.date },
    { key: "type", header: t("partyScreen.docs.kind"), type: "status", width: 130, cell: (p) => <Chip tone={p.type === "in" ? "success" : "neutral"}>{t(`partyScreen.payments.${p.type}`)}</Chip>, sortValue: (p) => p.type },
    { key: "method", header: t("partyScreen.payments.method"), width: 130, cell: (p) => (p.method === "cash" || p.method === "bank" ? t(`partyScreen.payments.methods.${p.method}`) : (p.method ?? "—")) },
    { key: "note", header: t("partyScreen.payments.note"), width: 180, cell: (p) => p.note ?? "—" },
    { key: "amount", header: t("partyScreen.docs.amount"), type: "money", width: 115, cell: (p) => <MoneyCell value={p.amount} locale={locale} currency={null} />, sortValue: (p) => p.amount },
  ];
  if (payments.isError) return <TabError onRetry={() => void payments.refetch()} />;
  return (
    <StandardGrid<PartyPaymentRow>
      id="party-payments"
      label={t("partyScreen.tabs.payments")}
      columns={columns}
      rows={payments.data ?? []}
      rowKey={(p) => p.id}
      loading={payments.isLoading}
      empty={<EmptyState icon={HandCoins} title={t("partyScreen.payments.empty")} />}
    />
  );
}

export function ContractsTab({ partyId }: { partyId: string }) {
  const { t, locale } = useI18n();
  const contracts = useQuery({ queryKey: partyKeys.contracts(partyId), queryFn: () => fetchPartyContracts(partyId) });
  const columns: StandardColumn<PartyContractRow>[] = [
    { key: "date", header: t("partyScreen.docs.date"), type: "date", cell: (c) => date(c.date), sortValue: (c) => c.date },
    {
      key: "number",
      header: t("partyScreen.contracts.number"),
      width: 100,
      cell: (c) => (
        <Link className={LINK} href="/contracts">
          {c.number ?? "—"}
        </Link>
      ),
      sortValue: (c) => c.number,
    },
    { key: "title", header: t("partyScreen.contracts.title"), width: 130, cell: (c) => c.title ?? "—", sortValue: (c) => c.title },
    { key: "expiry", header: t("partyScreen.contracts.expiry"), type: "date", cell: (c) => date(c.expiry), sortValue: (c) => c.expiry },
    { key: "status", header: t("partyScreen.docs.status"), type: "status", width: 105, cell: (c) => <StatusChip status={c.status} />, sortValue: (c) => c.status },
    { key: "amount", header: t("partyScreen.docs.amount"), type: "money", width: 115, cell: (c) => <MoneyCell value={c.amount} locale={locale} currency={null} />, sortValue: (c) => c.amount },
  ];
  if (contracts.isError) return <TabError onRetry={() => void contracts.refetch()} />;
  return (
    <StandardGrid<PartyContractRow>
      id="party-contracts"
      label={t("partyScreen.tabs.contracts")}
      columns={columns}
      rows={contracts.data ?? []}
      rowKey={(c) => c.id}
      loading={contracts.isLoading}
      empty={<EmptyState icon={FileText} title={t("partyScreen.contracts.empty")} />}
    />
  );
}

/** The notes of the customer and supplier records the card is made of (the card has none of its own). */
export function NotesTab({ party }: { party: Party }) {
  const { t } = useI18n();
  const { active } = useNewUi();
  if (!active || (!party.customerId && !party.supplierId)) return <EmptyState icon={FileText} title={t("partyScreen.notesOff")} />;
  const both = party.customerId !== null && party.supplierId !== null;
  return (
    <div className="flex flex-col gap-6">
      {party.customerId ? (
        <div>
          {both ? <h2 className="ds-section-title mb-2">{t("partyScreen.roles.customer")}</h2> : null}
          <RecordChatter model="customers" recordId={party.customerId} />
        </div>
      ) : null}
      {party.supplierId ? (
        <div>
          {both ? <h2 className="ds-section-title mb-2">{t("partyScreen.roles.supplier")}</h2> : null}
          <RecordChatter model="suppliers" recordId={party.supplierId} />
        </div>
      ) : null}
    </div>
  );
}
