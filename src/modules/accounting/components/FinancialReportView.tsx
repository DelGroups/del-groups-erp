"use client";

import React from "react";
import type { FinancialReportData } from "@/types/database.types";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { Chip, Section, useUiStandard } from "@/design-system/components";
import { StandardGrid } from "@/components/lists/StandardGrid";
import { KpiCards } from "@/views/components/KpiCards";
import { LookupScope } from "@/components/lookups/LookupScope";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { useSentenceLabels } from "@/components/ui/useSentenceLabels";
import { useI18n } from "@/i18n/I18nProvider";
import { formatGridDate, formatMoney } from "@/lib/dates/localeDate";

type CategoryRow = FinancialReportData["summary"]["byCategory"][number];
type LedgerRow = FinancialReportData["ledger"][number];

interface FinancialReportViewProps {
  data: FinancialReportData;
  loading?: boolean;
}

export default function FinancialReportView({ data, loading }: FinancialReportViewProps) {
  const { ledger, summary } = data;
  const { t, locale } = useI18n();
  // UI_STANDARD (UI-6): both tables on the grid (texts through i18n); the old tables with the flag off.
  const standard = useUiStandard();
  const unified = useUiUnified();
  const sentence = useSentenceLabels();
  const k = (key: string) => t(`tablesStd.finReport.${key}`);
  const money = (v: number) => formatMoney(v, locale);
  const tone = (incoming: boolean) => (incoming ? "ds-text-success font-semibold" : "ds-text-danger font-semibold");

  return (
    <div className="space-y-4">
      {unified ? (
        <LookupScope>
          <KpiCards
            label={k("ledger")}
            kpis={sentence([
              { key: "in", label: t("finance.reportView.totalIncome"), value: loading ? "…" : money(summary.totalIncome), tone: "good" as const },
              { key: "out", label: t("finance.reportView.totalExpense"), value: loading ? "…" : money(summary.totalExpense), tone: "attention" as const },
              { key: "net", label: t("finance.reportView.netFlow"), value: loading ? "…" : money(summary.netFlow) },
            ])}
          />
        </LookupScope>
      ) : (
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="rounded-xl alert-success rounded-xl p-4">
          <p className="text-[10px] font-bold uppercase text-emerald-700">{t("finance.reportView.totalIncome")}</p>
          <p className="mt-1 font-mono text-xl font-bold text-emerald-700">
            {loading ? "..." : `${summary.totalIncome.toFixed(2)} AZN`}
          </p>
        </div>
        <div className="rounded-xl alert-danger rounded-xl p-4">
          <p className="text-[10px] font-bold uppercase text-rose-700">{t("finance.reportView.totalExpense")}</p>
          <p className="mt-1 font-mono text-xl font-bold text-rose-700">
            {loading ? "..." : `${summary.totalExpense.toFixed(2)} AZN`}
          </p>
        </div>
        <div className="rounded-xl border border-app app-toolbar p-4">
          <p className="text-[10px] font-bold uppercase opacity-70">{t("finance.reportView.netFlow")}</p>
          <p className="mt-1 font-mono text-xl font-bold">
            {loading ? "..." : `${summary.netFlow.toFixed(2)} AZN`}
          </p>
        </div>
      </div>
      )}

      {standard ? (
        <>
          {summary.byCategory.length > 0 ? (
            <Section title={k("byCategory")}>
              <StandardGrid<CategoryRow>
                id="reports-financial-by-category"
                label={k("byCategory")}
                rows={summary.byCategory}
                rowKey={(r) => `${r.type}-${r.category}`}
                columns={[
                  {
                    key: "type",
                    header: k("type"),
                    type: "status",
                    cell: (r) => (
                      <Chip tone={r.type === "Mədaxil" ? "success" : "danger"} icon={r.type === "Mədaxil" ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}>
                        {r.type}
                      </Chip>
                    ),
                    sortValue: (r) => r.type,
                  },
                  { key: "category", header: k("category"), className: "font-semibold", cell: (r) => r.category, sortValue: (r) => r.category },
                  { key: "total", header: k("total"), type: "money", cell: (r) => <span className={tone(r.type === "Mədaxil")}>{money(r.total)}</span>, sortValue: (r) => r.total },
                ]}
              />
            </Section>
          ) : null}
          <Section title={k("ledger")} description={k("ledgerHint")}>
            <StandardGrid<LedgerRow>
              id="reports-financial-ledger"
              label={k("ledger")}
              rows={ledger}
              rowKey={(r) => r.id}
              loading={loading}
              empty={k("empty")}
              columns={[
                { key: "date", header: k("date"), type: "date", cell: (r) => formatGridDate(r.date), sortValue: (r) => r.date },
                { key: "type", header: k("type"), type: "status", cell: (r) => <Chip tone={r.direction === "in" ? "success" : "danger"}>{r.type}</Chip>, sortValue: (r) => r.type },
                { key: "category", header: k("category"), className: "font-semibold", cell: (r) => r.category, sortValue: (r) => r.category },
                { key: "account", header: k("account"), cell: (r) => r.account_name, sortValue: (r) => r.account_name },
                { key: "notes", header: k("notes"), className: "ds-muted", cell: (r) => r.notes || "—" },
                {
                  key: "amount",
                  header: k("amount"),
                  type: "money",
                  cell: (r) => <span className={tone(r.direction === "in")}>{(r.direction === "in" ? "+" : "-") + money(r.amount)}</span>,
                  sortValue: (r) => (r.direction === "in" ? r.amount : -r.amount),
                },
              ]}
              totals={{ date: k("netTotal"), amount: <span className={tone(summary.netFlow >= 0)}>{money(summary.netFlow)}</span> }}
            />
          </Section>
        </>
      ) : null}

      {!standard && summary.byCategory.length > 0 && (
        <div className="app-table-wrap">
          <div className="border-b border-app px-5 py-4">
            <h3 className="text-sm font-bold text-app">{k("byCategory")}</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-app-card-hover font-bold uppercase text-app-muted">
                <tr>
                  <th className="px-4 py-3">{k("type")}</th>
                  <th className="px-4 py-3">{k("category")}</th>
                  <th className="px-4 py-3 text-right">{k("total")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {summary.byCategory.map((row) => {
                  const isIncome = row.type === "Mədaxil";
                  return (
                    <tr key={`${row.type}-${row.category}`} className="hover:bg-app-card-hover">
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${
                            isIncome
                              ? "bg-[color:var(--app-success-soft)] text-[color:var(--app-success-text)]"
                              : "bg-rose-500/10 text-rose-400"
                          }`}
                        >
                          {isIncome ? (
                            <ArrowUpRight className="h-3 w-3" />
                          ) : (
                            <ArrowDownRight className="h-3 w-3" />
                          )}
                          {row.type}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-semibold">{row.category}</td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums font-bold ${
                          isIncome ? "text-emerald-600" : "text-rose-600"
                        }`}
                      >
                        {row.total.toFixed(2)} AZN
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {standard ? null : <div className="app-table-wrap">
        <div className="border-b border-app px-5 py-4">
          <h3 className="text-sm font-bold text-app">{k("ledger")}</h3>
          <p className="text-[11px] text-app-muted">{k("ledgerHint")}</p>
        </div>

        {ledger.length === 0 ? (
          <div className="px-5 py-12 text-center text-xs text-app-muted">
            {k("empty")}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-app-card-hover font-bold uppercase text-app-muted">
                <tr>
                  <th className="px-4 py-3">{k("date")}</th>
                  <th className="px-4 py-3">{k("type")}</th>
                  <th className="px-4 py-3">{k("category")}</th>
                  <th className="px-4 py-3">{k("account")}</th>
                  <th className="px-4 py-3">{k("notes")}</th>
                  <th className="px-4 py-3 text-right">{k("amount")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-app">
                {ledger.map((row) => {
                  const isIn = row.direction === "in";
                  return (
                    <tr key={row.id} className="hover:bg-app-card-hover">
                      <td className="px-4 py-3">{row.date}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${
                            isIn ? "bg-[color:var(--app-success-soft)] text-[color:var(--app-success-text)]" : "bg-rose-500/10 text-rose-400"
                          }`}
                        >
                          {row.type}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-semibold">{row.category}</td>
                      <td className="px-4 py-3">{row.account_name}</td>
                      <td className="max-w-xs truncate px-4 py-3 text-app-muted">
                        {row.notes || "-"}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono tabular-nums font-bold ${
                          isIn ? "text-emerald-600" : "text-rose-600"
                        }`}
                      >
                        {isIn ? "+" : "-"}
                        {row.amount.toFixed(2)} AZN
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t-2 border-app bg-app-card-hover font-bold">
                <tr>
                  <td className="px-4 py-3" colSpan={5}>
                    {t("finance.reportView.netTotalUpper")}
                  </td>
                  <td
                    className={`px-4 py-3 text-right font-mono tabular-nums ${
                      summary.netFlow >= 0 ? "text-emerald-700" : "text-rose-700"
                    }`}
                  >
                    {summary.netFlow.toFixed(2)} AZN
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>}
    </div>
  );
}
