"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Plus } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import DocumentPageHeader from "@/components/documents/DocumentPageHeader";
import { LookupScope, EntityLookup } from "@/components/lookups";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { Button, Chip, Combobox, DateField, ErrorState, Field, ToastProvider, Toolbar } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatGridDate, formatMoney } from "@/lib/dates/localeDate";
import { cashTransferHref, filterTransfers, transferTotals, type TransferFilter } from "@/lib/finance/cashTransfer";
import { fetchAccountLedgerBalancesAction } from "@/lib/actions/finance";
import { fetchCashTransfersAction, type CashTransferRow } from "../../actions/cashTransfers";
import CashTransferDialog from "./CashTransferDialog";

export const CASH_TRANSFER_KEYS = {
  list: ["cash-transfers"] as const,
  one: (id: string) => ["cash-transfers", id] as const,
  accounts: ["cash-transfers", "accounts"] as const,
};

/** TR-1: the list of transfers between cash and bank accounts (/cash-bank/transfers). */
export default function CashTransfersPage() {
  const { t } = useI18n();
  return (
    <PageLayout>
      <LookupScope className="flex flex-1 flex-col">
        <ToastProvider closeLabel={t("common.close")}>
          <Body />
        </ToastProvider>
      </LookupScope>
    </PageLayout>
  );
}

export function useTransferAccounts() {
  return useQuery({
    queryKey: CASH_TRANSFER_KEYS.accounts,
    queryFn: async () => {
      const r = await fetchAccountLedgerBalancesAction();
      if (!r.success || !r.data) return [];
      return r.data.accounts.map((a) => ({ id: a.account_id, name: a.name, balance: a.ledger_balance, currency: a.currency }));
    },
  });
}

function Body() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const canManage = can("can_manage_finance");
  const states = stateLabels(t);
  const g = (key: string, p?: Record<string, string | number>) => t(`cashTransfers.${key}`, p);
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState<TransferFilter>({ search: "", status: "all", accountId: null, from: null, to: null });
  const accounts = useTransferAccounts();

  const list = useQuery({
    queryKey: CASH_TRANSFER_KEYS.list,
    queryFn: async () => {
      const r = await fetchCashTransfersAction();
      if (!r.success) throw new Error(r.error.startsWith("cashTransfers.") ? t(r.error) : r.error);
      return r.data;
    },
  });

  const rows = useMemo(() => filterTransfers(list.data ?? [], filter), [list.data, filter]);
  const totals = transferTotals(rows);

  const columns: StandardColumn<CashTransferRow>[] = [
    { key: "no", header: g("colNo"), type: "code", width: 150, cell: (r) => <span className="ds-mono">{r.transferNo}</span>, sortValue: (r) => r.transferNo },
    { key: "date", header: g("colDate"), type: "date", cell: (r) => formatGridDate(r.transferDate), sortValue: (r) => r.transferDate },
    { key: "from", header: g("from"), width: 200, cell: (r) => r.fromAccountName, sortValue: (r) => r.fromAccountName },
    { key: "to", header: g("to"), width: 200, cell: (r) => r.toAccountName, sortValue: (r) => r.toAccountName },
    { key: "amount", header: g("amount"), type: "money", className: "font-semibold", cell: (r) => formatMoney(r.amount, locale), sortValue: (r) => r.amount },
    // CUR-2: the amounts in the accounts' currencies, when a transfer has a foreign one (amount and fee are AZN).
    ...(rows.some((r) => r.fx)
      ? [{ key: "fx", header: g("inCurrency"), width: 260, cell: (r: CashTransferRow) => (r.fx ? `${formatMoney(r.fx.amountFrom, locale, { currency: r.fx.fromCurrency })} → ${formatMoney(r.fx.amountTo, locale, { currency: r.fx.toCurrency })}` : "—") }]
      : []),
    { key: "fee", header: g("fee"), type: "money", cell: (r) => (r.fee ? formatMoney(r.fee, locale) : "—"), sortValue: (r) => r.fee },
    {
      key: "status",
      header: g("colStatus"),
      type: "status",
      samples: [g("status_posted"), g("status_cancelled")],
      cell: (r) => <Chip tone={r.status === "posted" ? "success" : "neutral"}>{g(`status_${r.status}`)}</Chip>,
      sortValue: (r) => r.status,
    },
    { key: "by", header: g("colCreatedBy"), width: 160, cell: (r) => r.createdByName ?? "—", sortValue: (r) => r.createdByName ?? "" },
  ];

  const comboLabels = comboboxLabels(t);
  const dateLabels = dateFieldLabels(t);

  return (
    <>
      <DocumentPageHeader
        icon={<ArrowLeftRight className="h-6 w-6 text-app-accent" />}
        title={t("nav.items.cashTransfers")}
        description={g("pageDescription")}
        extraActions={
          canManage ? (
            <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>
              {g("new")}
            </Button>
          ) : null
        }
      />
      <main className="app-page-content flex-1 space-y-3">
        <Toolbar
          label={g("filters")}
          start={
            <div className="flex flex-wrap items-end gap-2">
              <Field label={g("search")} className="min-w-[12rem]">
                {({ id }) => <input id={id} className="ds-input w-full" value={filter.search} placeholder={g("searchPlaceholder")} onChange={(e) => setFilter({ ...filter, search: e.target.value })} />}
              </Field>
              <Field label={g("account")}>
                {({ id }) => <EntityLookup id={id} entity="account" allowForeign value={filter.accountId} allowCreate={false} clearable onChange={(v) => setFilter({ ...filter, accountId: v })} />}
              </Field>
              <Field label={g("colStatus")}>
                {({ id }) => (
                  <Combobox
                    id={id}
                    width="sm"
                    value={filter.status}
                    labels={comboLabels}
                    options={(["all", "posted", "cancelled"] as const).map((s) => ({ value: s, label: s === "all" ? g("statusAll") : g(`status_${s}`) }))}
                    onChange={(v) => setFilter({ ...filter, status: (v as TransferFilter["status"]) ?? "all" })}
                  />
                )}
              </Field>
              <Field label={g("dateFrom")}>{({ id }) => <DateField id={id} value={filter.from ?? ""} locale={locale} labels={dateLabels} onChange={(v) => setFilter({ ...filter, from: v || null })} />}</Field>
              <Field label={g("dateTo")}>{({ id }) => <DateField id={id} value={filter.to ?? ""} locale={locale} labels={dateLabels} onChange={(v) => setFilter({ ...filter, to: v || null })} />}</Field>
            </div>
          }
        />
        {list.isError ? (
          <ErrorState title={states.errorTitle} description={list.error instanceof Error ? list.error.message : undefined} retryLabel={states.retry} onRetry={() => void list.refetch()} />
        ) : (
          <StandardGrid<CashTransferRow>
            id="cash-transfers"
            label={t("nav.items.cashTransfers")}
            rows={rows}
            rowKey={(r) => r.id}
            loading={list.isLoading}
            empty={g("empty")}
            columns={columns}
            rowHref={(r) => cashTransferHref(r.id)}
            onOpen={(r) => router.push(cashTransferHref(r.id))}
            totals={rows.length ? { no: g("total", { count: totals.count }), amount: formatMoney(totals.amount, locale), fee: formatMoney(totals.fee, locale) } : null}
          />
        )}
      </main>
      {creating ? (
        <CashTransferDialog
          open
          accounts={accounts.data ?? []}
          onClose={() => setCreating(false)}
          onDone={(id) => {
            setCreating(false);
            void queryClient.invalidateQueries({ queryKey: CASH_TRANSFER_KEYS.list });
            void queryClient.invalidateQueries({ queryKey: CASH_TRANSFER_KEYS.accounts });
            router.push(cashTransferHref(id));
          }}
        />
      ) : null}
    </>
  );
}
