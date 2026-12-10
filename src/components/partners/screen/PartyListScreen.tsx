"use client";

import React, { useDeferredValue, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, FileCheck2, FileSpreadsheet, Plus, Truck, Users } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { QuickCreateDialog } from "@/components/lookups/QuickCreateDialog";
import { usePartnerLedgers } from "@/components/reports/PartnerLedgersFlag";
import { EmptyState, ErrorState, MoneyCell, PageFrame, PageHeader, RowActionsMenu, Switch, useToast, type HeaderAction } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchPartyReportAction } from "@/lib/actions/partyReport";
import { formatMoney } from "@/lib/dates/localeDate";
import { exportXlsx, xlsxFileName } from "@/lib/export/exportXlsx";
import { partyReportCounts } from "@/lib/partners/partyReport";
import { amountOrNull, canSeeParty, filterParties, partyTotals, ROLE_FILTERS, roleCounts, withBalances, type PartyListRow, type RoleFilter } from "@/lib/partners/partyScreen";
import { partnerStatementHref } from "@/lib/reports/partnerStatement";
import { KpiCards, ViewScope } from "@/views";
import { fetchParties, fetchPartyBalances, partyIdOfRecord, partyKeys } from "./data";
import { MenuButton, PartyGuard, PhoneKpis, RoleChips, usePartyAccess, type MenuAction } from "./parts";

interface Props {
  initialRole: RoleFilter;
  initialDebtors: boolean;
}

/** PARTY_SCREEN: every counterparty in one list, with its roles and its ledger balance. */
export default function PartyListScreen(props: Props) {
  return (
    <ViewScope>
      <PartyGuard>
        <PartyList {...props} />
      </PartyGuard>
    </ViewScope>
  );
}

function PartyList({ initialRole, initialDebtors }: Props) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const { isAdmin } = useAuth();
  const router = useRouter();
  const client = useQueryClient();
  const access = usePartyAccess();
  const ledgers = usePartnerLedgers();
  const [role, setRole] = useState<RoleFilter>(initialRole);
  const [debtorsOnly, setDebtorsOnly] = useState(initialDebtors);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<"customer" | "supplier" | null>(null);
  const search = useDeferredValue(query);

  const parties = useQuery({ queryKey: partyKeys.list, queryFn: fetchParties });
  const seesBalances = access.customers || access.suppliers;
  const balances = useQuery({ queryKey: partyKeys.balances, queryFn: fetchPartyBalances, enabled: seesBalances, staleTime: 30_000 });
  // The duplicate check is the admins' report (Settings > Counterparty check).
  const duplicates = useQuery({
    queryKey: ["party-screen", "duplicates"],
    enabled: isAdmin,
    staleTime: 300_000,
    queryFn: async () => {
      const r = await fetchPartyReportAction();
      if (!r.success) throw new Error(r.error);
      return partyReportCounts(r.data).counterparties;
    },
  });

  // The filter is in the address, so a link and Back keep it.
  useEffect(() => {
    const params = new URLSearchParams();
    if (role !== "all") params.set("role", role);
    if (debtorsOnly) params.set("debtors", "1");
    const qs = params.toString();
    window.history.replaceState(window.history.state, "", `/partners${qs ? `?${qs}` : ""}`);
  }, [role, debtorsOnly]);

  const { customers, suppliers, consignments } = access;
  const visible = useMemo(
    () => withBalances((parties.data ?? []).filter((p) => canSeeParty(p, { customers, suppliers, consignments })), balances.data ?? []),
    [parties.data, balances.data, customers, suppliers, consignments]
  );
  const counts = useMemo(() => roleCounts(visible), [visible]);
  const totals = useMemo(() => partyTotals(visible), [visible]);
  const rows = useMemo(() => filterParties(visible, { role, query: search, debtorsOnly }), [visible, role, search, debtorsOnly]);

  const money = (n: number | null) => (balances.isLoading ? "…" : formatMoney(n, locale));
  const asOf = balances.data?.[0]?.asOf ?? null;

  const exportExcel = async () => {
    try {
      await exportXlsx(xlsxFileName(t("partyScreen.title"), new Date()), {
        sheetName: t("partyScreen.title"),
        columns: [
          { header: t("partyScreen.columns.code"), value: (r: PartyListRow) => r.code ?? "" },
          { header: t("partyScreen.columns.name"), value: (r: PartyListRow) => r.name },
          { header: t("partyScreen.columns.type"), value: (r: PartyListRow) => (r.entityType ? t(`partyScreen.types.${r.entityType}`) : "") },
          { header: t("partyScreen.columns.roles"), value: (r: PartyListRow) => r.roles.map((x) => t(`partyScreen.roles.${x}`)).join(", ") },
          { header: t("partyScreen.columns.voen"), value: (r: PartyListRow) => r.voen ?? "" },
          { header: t("partyScreen.columns.phone"), value: (r: PartyListRow) => r.phone ?? "" },
          { header: t("partyScreen.columns.receivable"), type: "money", value: (r: PartyListRow) => r.receivable },
          { header: t("partyScreen.columns.payable"), type: "money", value: (r: PartyListRow) => r.payable },
          { header: t("partyScreen.columns.net"), type: "money", value: (r: PartyListRow) => r.net },
        ],
        rows,
      });
    } catch (err) {
      toast(t("partyScreen.errors.export"), err instanceof Error ? err.message : undefined, "error");
    }
  };

  const columns = useMemo<StandardColumn<PartyListRow>[]>(
    () => [
      { key: "code", header: t("partyScreen.columns.code"), width: 95, cell: (r) => r.code ?? "—", sortValue: (r) => r.code },
      {
        key: "name",
        header: t("partyScreen.columns.name"),
        width: 225,
        cell: (r) => (
          <>
            <span className="font-medium">{r.name}</span>
            {r.entityType ? <span className="ds-muted"> · {t(`partyScreen.types.${r.entityType}`)}</span> : null}
          </>
        ),
        sortValue: (r) => r.name,
      },
      { key: "roles", header: t("partyScreen.columns.roles"), width: 170, cell: (r) => <RoleChips roles={r.roles} />, sortValue: (r) => r.roles.join(" ") },
      { key: "voen", header: t("partyScreen.columns.voen"), width: 105, cell: (r) => r.voen ?? "—", sortValue: (r) => r.voen },
      { key: "phone", header: t("partyScreen.columns.phone"), width: 140, cell: (r) => r.phone ?? "—", sortValue: (r) => r.phone },
      { key: "receivable", header: t("partyScreen.columns.receivable"), type: "money", width: 100, cell: (r) => <MoneyCell value={amountOrNull(r.receivable)} locale={locale} currency={null} />, sortValue: (r) => r.receivable },
      { key: "payable", header: t("partyScreen.columns.payable"), type: "money", width: 100, cell: (r) => <MoneyCell value={amountOrNull(r.payable)} locale={locale} currency={null} />, sortValue: (r) => r.payable },
      {
        key: "net",
        header: t("partyScreen.columns.net"),
        type: "money",
        width: 100,
        cell: (r) => <MoneyCell value={amountOrNull(r.net)} locale={locale} currency={null} className={(r.net ?? 0) < 0 ? "text-[var(--ds-danger)]" : undefined} />,
        sortValue: (r) => r.net,
      },
    ],
    [t, locale]
  );

  const create: MenuAction[] = [
    ...(access.manageCustomers ? [{ key: "customer", label: t("partyScreen.newCustomer"), icon: Users, onSelect: () => setCreating("customer") }] : []),
    ...(access.manageSuppliers ? [{ key: "supplier", label: t("partyScreen.newSupplier"), icon: Truck, onSelect: () => setCreating("supplier") }] : []),
  ];
  const secondary: HeaderAction[] = [{ id: "export", label: t("partyScreen.export"), icon: FileSpreadsheet, onSelect: () => void exportExcel(), disabled: !rows.length }];

  const kpis = [
    ...(access.customers || balances.data?.some((b) => b.receivable !== null)
      ? [{ key: "receivable", label: t("partyScreen.kpi.receivable"), value: money(totals.receivable), hint: t("partyScreen.kpi.parties", { count: totals.debtors }), tone: (totals.receivable ?? 0) > 0 ? ("attention" as const) : undefined }]
      : []),
    ...(access.suppliers || balances.data?.some((b) => b.payable !== null)
      ? [{ key: "payable", label: t("partyScreen.kpi.payable"), value: money(totals.payable), hint: t("partyScreen.kpi.parties", { count: totals.creditors }) }]
      : []),
    ...(seesBalances ? [{ key: "source", label: t("partyScreen.kpi.source"), value: t("partyScreen.kpi.ledger"), hint: asOf ? t("partyScreen.kpi.asOf", { date: asOf.split("-").reverse().join(".") }) : undefined }] : []),
    ...(isAdmin
      ? [{
          key: "duplicates",
          label: t("partyScreen.kpi.duplicates"),
          value: duplicates.isError ? "—" : duplicates.data === undefined ? "…" : t("partyScreen.kpi.cards", { count: duplicates.data }),
          hint: t("partyScreen.kpi.check"),
          filters: ["duplicates"],
          filterLabel: t("partyScreen.kpi.checkLabel"),
        }]
      : []),
  ];

  if (parties.isError) {
    return <ErrorState title={t("partyScreen.errors.load")} description={parties.error.message} retryLabel={t("views.retry")} onRetry={() => void parties.refetch()} />;
  }

  return (
    <>
      <PageFrame
        header={
          <PageHeader
            title={t("partyScreen.title")}
            description={t("partyScreen.subtitle")}
            secondary={secondary}
            primary={<MenuButton label={t("partyScreen.new")} icon={Plus} actions={create} />}
          />
        }
        kpis={
          kpis.length ? (
            <PhoneKpis>
              <KpiCards kpis={kpis} label={t("partyScreen.kpi.label")} onFilter={() => router.push("/settings/party-report")} />
            </PhoneKpis>
          ) : undefined
        }
      >
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("partyScreen.filterByRole")}>
          {ROLE_FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className="ds-btn ds-btn-sm"
              aria-pressed={role === f}
              style={role === f ? { borderColor: "var(--ds-brand)", background: "var(--ds-brand-soft)" } : undefined}
              onClick={() => setRole(f)}
            >
              {t(`partyScreen.filters.${f}`)}
              <span className="ds-muted tabular-nums">{parties.data ? counts[f] : "…"}</span>
            </button>
          ))}
        </div>
        <StandardGrid<PartyListRow>
          id="parties"
          label={t("partyScreen.title")}
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          rowHref={(r) => `/partners/${r.id}`}
          onOpen={(r) => router.push(`/partners/${r.id}`)}
          loading={parties.isLoading}
          showCount
          toolbarStart={
            <>
              <input
                type="search"
                className="ds-input w-full sm:w-72"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("partyScreen.search")}
                aria-label={t("partyScreen.search")}
              />
              {access.customers ? <Switch label={t("partyScreen.debtorsOnly")} checked={debtorsOnly} onCheckedChange={setDebtorsOnly} /> : null}
            </>
          }
          empty={<EmptyState icon={Users} title={t("partyScreen.empty")} description={visible.length ? t("partyScreen.emptyHint") : undefined} />}
          rowActions={(r) => (
            <RowActionsMenu
              label={t("partyScreen.rowActions")}
              items={[
                { key: "view", label: t("partyScreen.view"), icon: <Eye className="h-4 w-4" />, onSelect: () => router.push(`/partners/${r.id}`) },
                ...(ledgers ? [{ key: "statement", label: t("partyScreen.statement"), icon: <FileCheck2 className="h-4 w-4" />, onSelect: () => router.push(partnerStatementHref(r.id)) }] : []),
              ]}
            />
          )}
        />
        {balances.isError ? <p className="ds-muted" role="status">{t("partyScreen.errors.balances")}</p> : null}
        <p className="ds-muted text-[length:var(--ds-text-xs)]">{t("partyScreen.oldMenusNote")}</p>
      </PageFrame>
      {creating ? (
        <QuickCreateDialog
          entity={creating}
          open
          onOpenChange={(o) => (o ? undefined : setCreating(null))}
          query=""
          onCreated={(record) => {
            const kind = creating;
            void (async () => {
              await client.invalidateQueries({ queryKey: partyKeys.all });
              const id = await partyIdOfRecord(kind, record.id);
              if (id) router.push(`/partners/${id}`);
            })();
          }}
        />
      ) : null}
    </>
  );
}
