"use client";

import { useQuery } from "@tanstack/react-query";
import { MoneyCell } from "@/design-system/components";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchPartyBalanceDifferencesAction } from "@/lib/actions/partyBalances";
import type { PartyBalanceDifference } from "@/lib/partners/partyBalances";

/**
 * PARTY-8 (PARTY_BALANCES flag, admins): counterparties whose stored customer / supplier balance differs from
 * the partner ledger. Read-only; to be reviewed before the lists show ledger balances for everyone.
 */
export function BalanceDifferencesSection({ refreshKey }: { refreshKey: number }) {
  const { t, locale } = useI18n();
  const query = useQuery({
    queryKey: ["party_balance_differences", refreshKey],
    queryFn: async (): Promise<PartyBalanceDifference[]> => {
      const result = await fetchPartyBalanceDifferencesAction();
      if (!result.success) throw new Error(result.error);
      return result.data;
    },
  });
  const rows = query.data ?? [];
  const error = query.error instanceof Error ? query.error.message : null;
  const money = (value: number | null) => (value === null ? "—" : <MoneyCell value={value} locale={locale} />);

  const columns: StandardColumn<PartyBalanceDifference>[] = [
    { key: "name", header: t("partyReport.balances.columns.name"), type: "text", width: 240, cell: (r) => r.name || "—", sortValue: (r) => r.name },
    { key: "ledgerReceivable", header: t("partyReport.balances.columns.ledgerReceivable"), type: "money", cell: (r) => money(r.ledgerReceivable), sortValue: (r) => r.ledgerReceivable ?? 0 },
    { key: "storedReceivable", header: t("partyReport.balances.columns.storedReceivable"), type: "money", cell: (r) => money(r.storedReceivable), sortValue: (r) => r.storedReceivable ?? 0 },
    { key: "deltaReceivable", header: t("partyReport.balances.columns.deltaReceivable"), type: "money", cell: (r) => money(r.deltaReceivable), sortValue: (r) => Math.abs(r.deltaReceivable) },
    { key: "ledgerPayable", header: t("partyReport.balances.columns.ledgerPayable"), type: "money", cell: (r) => money(r.ledgerPayable), sortValue: (r) => r.ledgerPayable ?? 0 },
    { key: "storedPayable", header: t("partyReport.balances.columns.storedPayable"), type: "money", cell: (r) => money(r.storedPayable), sortValue: (r) => r.storedPayable ?? 0 },
    { key: "deltaPayable", header: t("partyReport.balances.columns.deltaPayable"), type: "money", cell: (r) => money(r.deltaPayable), sortValue: (r) => Math.abs(r.deltaPayable) },
  ];

  return (
    <section aria-labelledby="party-balance-differences" className="flex flex-col gap-2" data-party-balance-differences="">
      <h2 id="party-balance-differences" className="font-semibold">{t("partyReport.balances.title")}</h2>
      <p className="ds-muted text-[length:var(--ds-text-xs)]">{t("partyReport.balances.hint")}</p>
      {error ? (
        <p role="alert" style={{ color: "var(--ds-danger-strong)" }}>
          {error}
        </p>
      ) : null}
      <StandardGrid<PartyBalanceDifference>
        id="settings-party-balance-differences"
        label={t("partyReport.balances.title")}
        columns={columns}
        rows={rows}
        rowKey={(r) => r.partyId}
        loading={query.isFetching}
        empty={t("partyReport.balances.none")}
        defaultDensity="compact"
      />
    </section>
  );
}
