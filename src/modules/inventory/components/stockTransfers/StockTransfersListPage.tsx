"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, Plus } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import DocumentPageHeader from "@/components/documents/DocumentPageHeader";
import { EntityLookup, LookupScope } from "@/components/lookups";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { Button, Chip, Combobox, DateField, ErrorState, Field, Toolbar } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatGridDate, formatQuantity } from "@/lib/dates/localeDate";
import { fetchStockTransfersAction, type StockTransferListRow } from "../../actions/stockTransferDocs";
import { EMPTY_TRANSFER_FILTER, filterStockTransfers, stockTransferHref, stockTransferTotals, type TransferListFilter } from "../../lib/stockTransferList";

export const STOCK_TRANSFER_KEYS = {
  list: ["stock-transfers"] as const,
  one: (id: string) => ["stock-transfers", id] as const,
};

const TONE = { completed: "success", cancelled: "neutral", pending: "warning" } as const;

/** STK-1: stock transfers between warehouses (/inventory/transfers). */
export default function StockTransfersListPage() {
  return (
    <PageLayout>
      <LookupScope className="flex flex-1 flex-col">
        <Body />
      </LookupScope>
    </PageLayout>
  );
}

function Body() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const { can } = useAuth();
  const states = stateLabels(t);
  const g = (key: string, p?: Record<string, string | number>) => t(`stockTransfers.${key}`, p);
  const [filter, setFilter] = useState<TransferListFilter>(EMPTY_TRANSFER_FILTER);

  const list = useQuery({
    queryKey: STOCK_TRANSFER_KEYS.list,
    queryFn: async () => {
      const r = await fetchStockTransfersAction();
      if (!r.success) throw new Error(r.error.startsWith("stockTransfers.") ? t(r.error) : r.error);
      return r.data;
    },
  });
  const rows = useMemo(() => filterStockTransfers(list.data ?? [], filter), [list.data, filter]);
  const totals = stockTransferTotals(rows);
  const creators = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of list.data ?? []) if (r.createdBy && r.createdByName) seen.set(r.createdBy, r.createdByName);
    return [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [list.data]);

  const columns: StandardColumn<StockTransferListRow>[] = [
    { key: "no", header: g("colNo"), type: "code", width: 160, cell: (r) => <span className="ds-mono">{r.referenceNumber}</span>, sortValue: (r) => r.referenceNumber },
    { key: "date", header: g("colDate"), type: "date", cell: (r) => formatGridDate(r.transferDate), sortValue: (r) => r.transferDate },
    { key: "from", header: g("from"), width: 180, cell: (r) => r.fromWarehouseName, sortValue: (r) => r.fromWarehouseName },
    { key: "to", header: g("to"), width: 180, cell: (r) => r.toWarehouseName, sortValue: (r) => r.toWarehouseName },
    { key: "lines", header: g("colLines"), type: "number", cell: (r) => String(r.lineCount), sortValue: (r) => r.lineCount },
    { key: "qty", header: g("colQuantity"), type: "number", cell: (r) => formatQuantity(r.totalQuantity, locale), sortValue: (r) => r.totalQuantity },
    {
      key: "status",
      header: g("colStatus"),
      type: "status",
      samples: [g("status_completed"), g("status_cancelled")],
      cell: (r) => <Chip tone={TONE[r.status]}>{g(`status_${r.status}`)}</Chip>,
      sortValue: (r) => r.status,
    },
    { key: "by", header: g("colCreatedBy"), width: 160, cell: (r) => r.createdByName ?? "—", sortValue: (r) => r.createdByName ?? "" },
  ];
  const comboLabels = comboboxLabels(t);
  const dateLabels = dateFieldLabels(t);

  return (
    <>
      <DocumentPageHeader
        icon={<ArrowRightLeft className="h-6 w-6 text-app-accent" />}
        title={g("title")}
        description={g("description")}
        extraActions={
          can("can_manage_warehouses") ? (
            <Button variant="primary" icon={Plus} asChild>
              <Link href="/inventory/transfers/new">{g("new")}</Link>
            </Button>
          ) : null
        }
      />
      <main className="app-page-content flex-1 space-y-3">
        <Toolbar
          label={g("filters")}
          start={
            <div className="grid w-full grid-cols-2 gap-2 lg:grid-cols-4">
              <Field label={g("search")}>
                {({ id }) => <input id={id} className="ds-input w-full" value={filter.search} placeholder={g("searchPlaceholder")} onChange={(e) => setFilter({ ...filter, search: e.target.value })} />}
              </Field>
              <Field label={g("from")}>
                {({ id }) => <EntityLookup id={id} entity="warehouse" value={filter.fromWarehouseId} allowCreate={false} clearable onChange={(v) => setFilter({ ...filter, fromWarehouseId: v })} />}
              </Field>
              <Field label={g("to")}>
                {({ id }) => <EntityLookup id={id} entity="warehouse" value={filter.toWarehouseId} allowCreate={false} clearable onChange={(v) => setFilter({ ...filter, toWarehouseId: v })} />}
              </Field>
              <Field label={g("colStatus")}>
                {({ id }) => (
                  <Combobox
                    id={id}
                    width="full"
                    value={filter.status}
                    labels={comboLabels}
                    options={(["all", "completed", "cancelled"] as const).map((s) => ({ value: s, label: s === "all" ? g("statusAll") : g(`status_${s}`) }))}
                    onChange={(v) => setFilter({ ...filter, status: (v as TransferListFilter["status"]) ?? "all" })}
                  />
                )}
              </Field>
              <Field label={g("colCreatedBy")}>
                {({ id }) => <Combobox id={id} width="full" value={filter.createdBy} clearable labels={{ ...comboLabels, placeholder: g("anyone") }} options={creators} onChange={(v) => setFilter({ ...filter, createdBy: v ?? null })} />}
              </Field>
              <Field label={g("dateFrom")}>{({ id }) => <DateField id={id} width="full" value={filter.from ?? ""} locale={locale} labels={dateLabels} onChange={(v) => setFilter({ ...filter, from: v || null })} />}</Field>
              <Field label={g("dateTo")}>{({ id }) => <DateField id={id} width="full" value={filter.to ?? ""} locale={locale} labels={dateLabels} onChange={(v) => setFilter({ ...filter, to: v || null })} />}</Field>
            </div>
          }
        />
        {list.isError ? (
          <ErrorState title={states.errorTitle} description={list.error instanceof Error ? list.error.message : undefined} retryLabel={states.retry} onRetry={() => void list.refetch()} />
        ) : (
          <StandardGrid<StockTransferListRow>
            id="stock-transfers"
            label={g("title")}
            rows={rows}
            rowKey={(r) => r.id}
            loading={list.isLoading}
            empty={g("empty")}
            columns={columns}
            rowHref={(r) => stockTransferHref(r.id)}
            onOpen={(r) => router.push(stockTransferHref(r.id))}
            totals={rows.length ? { no: g("total", { count: totals.count }), qty: formatQuantity(totals.quantity, locale) } : null}
          />
        )}
      </main>
    </>
  );
}
