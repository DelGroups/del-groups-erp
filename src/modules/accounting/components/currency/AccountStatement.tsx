"use client";

import { useQuery } from "@tanstack/react-query";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { ErrorState } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { fetchAccountStatementAction } from "@/lib/actions/finance";
import type { StatementRow } from "@/lib/currency/fx";
import { quotedRate, quoteUnits } from "@/lib/currency/rates";
import { formatGridDate, formatMoney } from "@/lib/dates/localeDate";

/** An account's movements (CUR-2): in its own currency and in AZN, with the balance after each. */
export function AccountStatement({ accountId }: { accountId: string }) {
  const { t, locale } = useI18n();
  const states = stateLabels(t);
  const q = useQuery({
    queryKey: ["account-statement", accountId],
    queryFn: async () => {
      const r = await fetchAccountStatementAction(accountId);
      if (!r.success || !r.data) throw new Error(r.success ? "" : r.error);
      return r.data;
    },
  });
  if (q.isError) return <ErrorState title={states.errorTitle} description={q.error instanceof Error ? q.error.message : undefined} retryLabel={states.retry} onRetry={() => void q.refetch()} />;
  const currency = q.data?.currency ?? "AZN";
  const foreign = currency !== "AZN";
  const own = (n: number) => formatMoney(n, locale, { currency: foreign ? currency : "AZN" });
  const columns: StandardColumn<StatementRow>[] = [
    { key: "date", header: t("common.date"), type: "date", cell: (r) => formatGridDate(r.date), sortValue: (r) => r.date },
    { key: "category", header: t("finance.columnCategory"), width: 160, cell: (r) => (r.revaluation ? t("currency.revaluation.title") : r.category), sortValue: (r) => r.category },
    { key: "description", header: t("finance.columnDescription"), width: 220, cell: (r) => r.description || "—" },
    { key: "amount", header: t("finance.columnAmount"), type: "money", className: "font-semibold", cell: (r) => (r.revaluation ? "—" : own(r.amount)), sortValue: (r) => r.amount },
    ...(foreign
      ? ([
          {
            key: "rate",
            header: t("currency.rateFor", { units: `${quoteUnits(currency)} ${currency}` }),
            type: "number",
            cell: (r) => (r.rate ? formatMoney(quotedRate(currency, r.rate), locale, { currency: null, decimals: 4 }) : "—"),
          },
          { key: "azn", header: t("currency.account.azn"), type: "money", cell: (r) => formatMoney(r.azn, locale), sortValue: (r) => r.azn },
        ] satisfies StandardColumn<StatementRow>[])
      : []),
    { key: "balance", header: t("currency.statement.balance"), type: "money", cell: (r) => own(r.balance) },
    ...(foreign ? [{ key: "balanceAzn", header: t("currency.statement.balanceAzn"), type: "money" as const, cell: (r: StatementRow) => formatMoney(r.balanceAzn, locale) }] : []),
  ];
  return (
    <StandardGrid<StatementRow>
      id={foreign ? "account-statement-fc" : "account-statement"}
      label={t("currency.statement.title")}
      rows={q.data?.rows ?? []}
      rowKey={(r) => r.id}
      loading={q.isLoading}
      empty={t("currency.statement.empty")}
      columns={columns}
    />
  );
}
