"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import PermissionGuard from "@/components/auth/PermissionGuard";
import SettingsTabs from "@/components/settings/SettingsTabs";
import { SettingsV2Page, useSettingsV2 } from "@/components/settings/v2/SettingsV2Page";
import { useAuth } from "@/components/auth/AuthProvider";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { Button, Chip, Combobox, ConfirmDialog, DateField, Dialog, ErrorState, Field, PageHeader, RowActionsMenu, ToastProvider, useToast } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { formatGridDate, formatQuantity } from "@/lib/dates/localeDate";
import { bakuToday } from "@/lib/documents/dateChange";
import { CBAR_CURRENCIES, parseQuotedRate, quotedRate, quoteUnits, RATE_CURRENCIES, rateProblem } from "@/lib/currency/rates";
import { RevaluationSection } from "./RevaluationSection";
import { deleteManualRateAction, fetchRatesNowAction, loadExchangeRatesAction, saveManualRateAction, type ExchangeRateRow } from "../../actions/exchangeRates";

const KEY = ["exchange-rates"] as const;

/**
 * CUR-1 (MULTI_CURRENCY): /settings/exchange-rates. Today's rates, the history, a typed rate per currency
 * and day, and (admins) the official rates on demand. Finance managers; the actions check again.
 */
export default function ExchangeRatesPage() {
  const { t } = useI18n();
  const settingsV2 = useSettingsV2();
  const body = (
    <ToastProvider closeLabel={t("common.close")}>
      <Body />
    </ToastProvider>
  );
  if (settingsV2) {
    return (
      <SettingsV2Page id="exchange-rates" permission="can_manage_finance">
        {body}
      </SettingsV2Page>
    );
  }
  return (
    <PageLayout>
      <PermissionGuard permission="can_manage_finance">
        <SettingsTabs activeTab="exchange-rates" />
        <div className="space-y-5 p-6">
          <PageHeader title={t("settingsNav.exchangeRates.title")} description={t("settingsNav.exchangeRates.description")} />
          {body}
        </div>
      </PermissionGuard>
    </PageLayout>
  );
}

type Draft = { currency: string; date: string; rate: string; editing: boolean };

function Body() {
  const { t, locale } = useI18n();
  const { isAdmin } = useAuth();
  const { toast } = useToast();
  const client = useQueryClient();
  const c = (key: string, p?: Record<string, string | number>) => t(`currency.${key}`, p);
  const errText = (e: string) => (e.startsWith("currency.") ? t(e) : e);
  const today = bakuToday();
  const [filter, setFilter] = useState("all");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<ExchangeRateRow | null>(null);
  const [fetching, setFetching] = useState(false);

  const q = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const r = await loadExchangeRatesAction();
      if (!r.success) throw new Error(errText(r.error));
      return r.data;
    },
  });
  const reload = () => void client.invalidateQueries({ queryKey: KEY });
  const rows = (q.data?.rows ?? []).filter((r) => filter === "all" || r.currency_code === filter);
  const units = (currency: string) => `${formatQuantity(quoteUnits(currency), locale)} ${currency}`;
  const quoted = (currency: string, rate: number) => `${formatQuantity(quotedRate(currency, rate), locale, 6)} AZN`;
  const sourceName = (source: string) => c(source === "manual" ? "manual" : "cbar");

  const fetchNow = async () => {
    setFetching(true);
    const r = await fetchRatesNowAction();
    setFetching(false);
    if (!r.success) {
      toast(t("common.error"), errText(r.error), "error");
      return;
    }
    toast(c("fetched", { date: formatGridDate(r.data.date), list: r.data.saved.join(", ") }), undefined, "success");
    reload();
  };

  const columns: StandardColumn<ExchangeRateRow>[] = [
    { key: "date", header: c("date"), type: "date", cell: (r) => formatGridDate(r.rate_date), sortValue: (r) => r.rate_date },
    { key: "currency", header: c("currency"), type: "text", cell: (r) => `${r.currency_code} (${c(`names.${r.currency_code}`)})`, sortValue: (r) => r.currency_code },
    { key: "units", header: c("units"), type: "number", cell: (r) => units(r.currency_code) },
    { key: "rate", header: c("rateInAzn"), type: "number", cell: (r) => formatQuantity(quotedRate(r.currency_code, r.rate_to_azn), locale, 6) },
    { key: "source", header: c("source"), type: "status", cell: (r) => <Chip tone={r.source === "manual" ? "info" : "neutral"}>{sourceName(r.source)}</Chip>, sortValue: (r) => r.source },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label={c("currency")}>
          {({ id }) => (
            <Combobox
              id={id}
              value={filter}
              onChange={(v) => setFilter(v ?? "all")}
              options={[{ value: "all", label: c("allCurrencies") }, ...RATE_CURRENCIES.map((x) => ({ value: x as string, label: `${x} (${c(`names.${x}`)})` }))]}
              labels={comboboxLabels(t)}
              locale={locale}
              clearable={false}
              width="md"
            />
          )}
        </Field>
        <div className="flex flex-wrap gap-2">
          {isAdmin ? (
            <Button variant="secondary" icon={Download} loading={fetching} onClick={() => void fetchNow()}>
              {c("fetchNow")}
            </Button>
          ) : null}
          <Button variant="primary" icon={Plus} onClick={() => setDraft({ currency: filter === "all" ? "USD" : filter, date: today, rate: "", editing: false })}>
            {c("addRate")}
          </Button>
        </div>
      </div>
      {q.error ? <ErrorState title={c("errors.notLoaded")} description={q.error.message} /> : null}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5" aria-label={c("todayRates")}>
        {RATE_CURRENCIES.map((x) => {
          const r = q.data?.today.find((y) => y.currency === x);
          return (
            <div key={x} className="ds-card ds-card-pad flex flex-col gap-1">
              <span className="ds-muted text-[length:var(--ds-text-sm)]">{units(x)}</span>
              <span className="ds-mono font-semibold tabular-nums">{r ? quoted(x, r.rate) : c("noRate")}</span>
              <span className="ds-muted text-[length:var(--ds-text-xs)]">{r ? `${formatGridDate(r.date)}, ${sourceName(r.source)}` : CBAR_CURRENCIES.includes(x) ? "" : c("manualOnly")}</span>
            </div>
          );
        })}
      </section>
      <StandardGrid<ExchangeRateRow>
        id="exchange-rates"
        label={t("settingsNav.exchangeRates.title")}
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={q.isLoading}
        empty={c("empty")}
        rowActions={(r) =>
          r.source === "manual" ? (
            <RowActionsMenu
              label={t("common.actions")}
              items={[
                { key: "edit", label: t("common.edit"), icon: <Pencil className="h-4 w-4" aria-hidden />, onSelect: () => setDraft({ currency: r.currency_code, date: r.rate_date, rate: String(quotedRate(r.currency_code, r.rate_to_azn)), editing: true }) },
                { key: "delete", label: t("common.delete"), icon: <Trash2 className="h-4 w-4" aria-hidden />, destructive: true, onSelect: () => setRemoving(r) },
              ]}
            />
          ) : null
        }
      />
      {isAdmin ? <RevaluationSection /> : null}
      {draft ? (
        <RateDialog
          draft={draft}
          today={today}
          onClose={() => setDraft(null)}
          onSaved={() => {
            setDraft(null);
            toast(c("saved"), undefined, "success");
            reload();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => (next ? undefined : setRemoving(null))}
        title={removing ? c("deleteTitle", { currency: removing.currency_code, date: formatGridDate(removing.rate_date) }) : ""}
        description={c("deleteText")}
        labels={{ close: t("common.close"), cancel: t("common.cancel"), confirm: c("deleteConfirm"), working: t("common.loading") }}
        onConfirm={async () => {
          if (!removing) return;
          const r = await deleteManualRateAction(removing.id);
          if (!r.success) toast(t("common.error"), errText(r.error), "error");
          reload();
        }}
      />
    </div>
  );
}

function RateDialog({ draft, today, onClose, onSaved }: { draft: Draft; today: string; onClose: () => void; onSaved: () => void }) {
  const { t, locale } = useI18n();
  const [values, setValues] = useState(draft);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rate = parseQuotedRate(values.currency, values.rate);
  const problem = rateProblem({ currency: values.currency, date: values.date, rate }, today);
  const dateError = tried && (problem === "currency.errors.date" || problem === "currency.errors.future") ? t(problem) : null;
  const rateError = tried && problem === "currency.errors.rate" ? t(problem) : null;
  const units = `${formatQuantity(quoteUnits(values.currency), locale)} ${values.currency}`;

  const save = async () => {
    setTried(true);
    if (busy || problem || rate === null) return;
    setBusy(true);
    const r = await saveManualRateAction({ currency: values.currency, date: values.date, rate });
    setBusy(false);
    if (r.success) onSaved();
    else setError(r.error.startsWith("currency.") ? t(r.error) : r.error);
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="sm"
      title={t(draft.editing ? "currency.editRate" : "currency.addRate")}
      description={t("currency.dialogText")}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={busy}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={t("currency.currency")} required>
          {({ id }) => (
            <Combobox
              id={id}
              value={values.currency}
              onChange={(v) => setValues((s) => ({ ...s, currency: v ?? s.currency }))}
              options={RATE_CURRENCIES.map((x) => ({ value: x, label: `${x} (${t(`currency.names.${x}`)})` }))}
              labels={comboboxLabels(t)}
              locale={locale}
              clearable={false}
              disabled={draft.editing}
            />
          )}
        </Field>
        <Field label={t("currency.date")} required error={dateError}>
          {({ id }) => <DateField id={id} value={values.date} onChange={(v) => setValues((s) => ({ ...s, date: v ?? "" }))} locale={locale} labels={dateFieldLabels(t)} disabled={draft.editing} />}
        </Field>
        <Field label={t("currency.rateFor", { units })} required error={rateError}>
          {({ id, describedBy, invalid }) => (
            <input
              id={id}
              className="ds-input ds-mono w-full tabular-nums"
              inputMode="decimal"
              value={values.rate}
              aria-describedby={describedBy}
              aria-invalid={invalid || undefined}
              aria-required
              onChange={(e) => setValues((s) => ({ ...s, rate: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === "Enter") void save();
              }}
            />
          )}
        </Field>
        {error ? (
          <p role="alert" style={{ color: "var(--ds-danger-strong)" }}>
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
