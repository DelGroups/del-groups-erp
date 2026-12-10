"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Scale, Undo2 } from "lucide-react";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import { Button, Chip, DateField, Dialog, ErrorState, Field, RowActionsMenu, useToast } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { dateFieldLabels } from "@/i18n/uiStandardLabels";
import { revaluationTotals, type RevaluationRow } from "@/lib/currency/revaluation";
import { quotedRate, quoteUnits } from "@/lib/currency/rates";
import { formatGridDate, formatMoney, formatQuantity } from "@/lib/dates/localeDate";
import { bakuToday } from "@/lib/documents/dateChange";
import { cancelRevaluationAction, loadRevaluationsAction, postRevaluationAction, previewRevaluationAction, type RevaluationRun } from "../../actions/currencyRevaluation";

const KEY = ["currency-revaluations"] as const;

/** CUR-3: revaluation of foreign-currency accounts (admins): what a day would book, posting it, the history and its reversal. */
export function RevaluationSection() {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const client = useQueryClient();
  const c = (key: string, p?: Record<string, string | number>) => t(`currency.revaluation.${key}`, p);
  const [adding, setAdding] = useState(false);
  const [cancelling, setCancelling] = useState<RevaluationRun | null>(null);
  const q = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const r = await loadRevaluationsAction();
      if (!r.success) throw new Error(r.error.startsWith("currency.") ? t(r.error) : r.error);
      return r.data;
    },
  });
  const done = (text: string) => {
    setAdding(false);
    setCancelling(null);
    toast(text, undefined, "success");
    void client.invalidateQueries({ queryKey: KEY });
  };

  const columns: StandardColumn<RevaluationRun>[] = [
    { key: "date", header: t("currency.date"), type: "date", cell: (r) => formatGridDate(r.date), sortValue: (r) => r.date },
    { key: "accounts", header: c("accounts"), type: "text", width: 180, cell: (r) => r.accounts.join(", ") },
    { key: "gain", header: c("gain"), type: "money", cell: (r) => formatMoney(r.gain, locale), sortValue: (r) => r.gain },
    { key: "loss", header: c("loss"), type: "money", cell: (r) => formatMoney(r.loss, locale), sortValue: (r) => r.loss },
    { key: "by", header: c("by"), type: "text", cell: (r) => r.createdByName ?? c("automatic") },
    { key: "status", header: c("status"), type: "status", cell: (r) => <Chip tone={r.status === "posted" ? "success" : "neutral"}>{c(r.status)}</Chip>, sortValue: (r) => r.status },
    { key: "reason", header: c("reason"), type: "text", cell: (r) => r.cancelReason ?? "—" },
  ];

  return (
    <section className="flex flex-col gap-3" aria-labelledby="revaluation-title">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="revaluation-title" className="font-semibold">
            {c("title")}
          </h2>
          <p className="ds-muted text-[length:var(--ds-text-sm)]">{c("description")}</p>
        </div>
        <Button variant="secondary" icon={Scale} onClick={() => setAdding(true)} disabled={!q.data}>
          {c("start")}
        </Button>
      </div>
      {q.error ? (
        <ErrorState title={c("errors.notLoaded")} description={q.error.message} />
      ) : (
        <StandardGrid<RevaluationRun>
          id="currency-revaluations"
          label={c("title")}
          columns={columns}
          rows={q.data?.runs ?? []}
          rowKey={(r) => r.id}
          loading={q.isLoading}
          empty={c("empty")}
          rowActions={(r) =>
            r.status === "posted" ? (
              <RowActionsMenu
                label={t("common.actions")}
                items={[{ key: "cancel", label: c("cancel"), icon: <Undo2 className="h-4 w-4" aria-hidden />, destructive: true, onSelect: () => setCancelling(r) }]}
              />
            ) : null
          }
        />
      )}
      {adding && q.data ? <PostDialog date={q.data.defaultDate} onClose={() => setAdding(false)} onDone={() => done(c("saved"))} /> : null}
      {cancelling ? <CancelDialog run={cancelling} onClose={() => setCancelling(null)} onDone={() => done(c("cancelledDone"))} /> : null}
    </section>
  );
}

function ErrorText({ text }: { text: string }) {
  return (
    <p role="alert" style={{ color: "var(--ds-danger-strong)" }}>
      {text}
    </p>
  );
}

function PostDialog({ date: start, onClose, onDone }: { date: string; onClose: () => void; onDone: () => void }) {
  const { t, locale } = useI18n();
  const c = (key: string, p?: Record<string, string | number>) => t(`currency.revaluation.${key}`, p);
  const errText = (e: string) => (e.startsWith("currency.") ? t(e) : e);
  const [date, setDate] = useState(start);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = bakuToday();
  const dateError = !date ? t("currency.errors.date") : date > today ? c("errors.future") : null;
  const q = useQuery({
    queryKey: [...KEY, "preview", date],
    enabled: dateError === null,
    retry: false,
    // What is posted is what was just read.
    gcTime: 0,
    staleTime: 0,
    queryFn: async () => {
      const r = await previewRevaluationAction(date);
      if (!r.success) throw new Error(errText(r.error));
      return r.data;
    },
  });
  const rows = dateError ? [] : (q.data ?? []);
  const totals = revaluationTotals(rows);

  const post = async () => {
    if (busy || totals.accounts === 0 || q.isFetching) return;
    setBusy(true);
    setError(null);
    const r = await postRevaluationAction(date, totals.net);
    setBusy(false);
    if (r.success) {
      onDone();
      return;
    }
    setError(errText(r.error));
    void q.refetch();
  };

  const azn = (n: number | null) => formatMoney(n, locale, { currency: null });
  // Per 1, 100 or 1 000 000 units, with the rate's own day when it is an earlier one.
  const rateText = (r: RevaluationRow) => {
    if (!r.rate) return "—";
    const units = quoteUnits(r.currency);
    const day = r.rateDate && r.rateDate !== date ? ` (${formatGridDate(r.rateDate)})` : "";
    return `${formatQuantity(quotedRate(r.currency, r.rate), locale, 6)}${units > 1 ? ` / ${formatQuantity(units, locale)}` : ""}${day}`;
  };
  const columns: StandardColumn<RevaluationRow>[] = [
    { key: "account", header: c("account"), type: "text", width: 108, cell: (r) => r.accountName },
    { key: "balance", header: c("balance"), type: "money", width: 146, cell: (r) => formatMoney(r.balanceFc, locale, { currency: r.currency }) },
    { key: "rate", header: c("rate"), type: "number", width: 132, cell: rateText },
    { key: "before", header: c("before"), type: "money", width: 80, cell: (r) => azn(r.before) },
    { key: "after", header: c("after"), type: "money", width: 80, cell: (r) => azn(r.after) },
    { key: "difference", header: c("difference"), type: "money", width: 78, className: "font-semibold", cell: (r) => azn(r.difference) },
    { key: "state", header: c("status"), type: "status", width: 128, cell: (r) => <Chip tone={r.state === "ok" ? "info" : r.state === "no_rate" ? "warning" : "neutral"}>{c(`states.${r.state}`)}</Chip> },
  ];

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="lg"
      title={c("title")}
      description={c("dialogText")}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void post()} loading={busy} disabled={totals.accounts === 0 || q.isFetching}>
            {c("post")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="w-48">
          <Field label={t("currency.date")} required error={dateError}>
            {({ id }) => (
              <DateField
                id={id}
                value={date}
                onChange={(v) => {
                  setDate(v ?? "");
                  setError(null);
                }}
                locale={locale}
                labels={dateFieldLabels(t)}
                disabled={busy}
              />
            )}
          </Field>
        </div>
        {q.error && !dateError ? (
          <ErrorText text={q.error.message} />
        ) : (
          <>
            <StandardGrid<RevaluationRow>
              id="currency-revaluation-preview"
              label={c("title")}
              columns={columns}
              rows={rows}
              rowKey={(r) => r.accountId}
              loading={q.isLoading}
              showCount={false}
              empty={c("noAccounts")}
            />
            <p aria-live="polite" className="font-semibold tabular-nums">
              {totals.accounts > 0
                ? c("summary", { gain: formatMoney(totals.gain, locale), loss: formatMoney(totals.loss, locale), net: formatMoney(totals.net, locale) })
                : q.data
                  ? c("nothing")
                  : ""}
            </p>
          </>
        )}
        {error ? <ErrorText text={error} /> : null}
      </div>
    </Dialog>
  );
}

function CancelDialog({ run, onClose, onDone }: { run: RevaluationRun; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const c = (key: string, p?: Record<string, string | number>) => t(`currency.revaluation.${key}`, p);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const short = reason.trim().length < 3;

  const cancel = async () => {
    setTried(true);
    if (busy || short) return;
    setBusy(true);
    const r = await cancelRevaluationAction(run.id, reason);
    setBusy(false);
    if (r.success) onDone();
    else setError(r.error.startsWith("currency.") ? t(r.error) : r.error);
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="sm"
      title={c("cancelTitle", { date: formatGridDate(run.date) })}
      description={c("cancelText")}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.close")}
          </Button>
          <Button variant="danger" icon={Undo2} onClick={() => void cancel()} loading={busy}>
            {c("cancel")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={c("reason")} required error={tried && short ? c("errors.reason") : null}>
          {({ id, describedBy, invalid }) => (
            <textarea id={id} className="ds-input w-full" rows={3} maxLength={500} value={reason} aria-describedby={describedBy} aria-invalid={invalid || undefined} onChange={(e) => setReason(e.target.value)} />
          )}
        </Field>
        {error ? <ErrorText text={error} /> : null}
      </div>
    </Dialog>
  );
}
