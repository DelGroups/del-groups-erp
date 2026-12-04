"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Ban, Landmark, Receipt, RefreshCw } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import PermissionGuard from "@/components/auth/PermissionGuard";
import DocumentPageHeader from "@/components/documents/DocumentPageHeader";
import { StandardGrid, type StandardColumn } from "@/components/lists/StandardGrid";
import {
  Button,
  Chip,
  Combobox,
  DateField,
  Dialog,
  Drawer,
  ErrorState,
  Field,
  RowActionsMenu,
  ToastProvider,
  useToast,
  type RowMenuItem,
} from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatDate, formatGridDate, formatGridDateTime, formatMoney } from "@/lib/dates/localeDate";
import { bakuToday } from "@/lib/documents/dateChange";
import {
  parseVatMoney,
  sortVatMonths,
  validateVatSettlementForm,
  vatMonthTotals,
  vatSettlementDefault,
  vatSettlementLines,
  type VatFieldErrors,
  type VatJournalLine,
  type VatMonth,
  type VatSettlementKind,
  type VatSettlementRow,
} from "@/lib/finance/vatSettlement";
import {
  cancelVatSettlementAction,
  fetchVatPageAction,
  fetchVatPreviewAction,
  postVatSettlementAction,
  type VatHistoryGapRow,
} from "../../actions/vatSettlement";

const KEY = ["vat-settlement"] as const;

type Translate = (key: string, p?: Record<string, string | number>) => string;

/**
 * VAT-2: VAT settlement (/finance/vat, app flag VAT_GL): VAT per month from the ledger, the monthly input VAT
 * offset and VAT paid to the budget from the ƏDV deposit account, the operations with cancel, and the VAT-1
 * history gap. Admins and can_manage_finance only; the database checks everything again.
 */
export default function VatSettlementPage() {
  const { t } = useI18n();
  return (
    <PageLayout>
      <PermissionGuard permission="can_manage_finance">
        <ToastProvider closeLabel={t("common.close")}>
          <Body />
        </ToastProvider>
      </PermissionGuard>
    </PageLayout>
  );
}

function errorText(t: Translate, error: string): string {
  return error.startsWith("vatSettlement.") ? t(error) : error;
}

function useMonthLabel() {
  const { locale } = useI18n();
  return (month: string) => formatDate(locale, month, { year: "numeric", month: "long" });
}

function Body() {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const states = stateLabels(t);
  const g: Translate = (key, p) => t(`vatSettlement.${key}`, p);
  const monthLabel = useMonthLabel();
  const [action, setAction] = useState<{ kind: VatSettlementKind; month: string } | null>(null);
  const [open, setOpen] = useState<VatSettlementRow | null>(null);

  const q = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const r = await fetchVatPageAction();
      if (!r.success) throw new Error(errorText(t, r.error));
      return r.data;
    },
  });
  const months = useMemo(() => sortVatMonths(q.data?.months ?? []), [q.data]);
  const totals = vatMonthTotals(months);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: KEY });
  const money = (v: number) => formatMoney(v, locale);

  const monthColumns: StandardColumn<VatMonth>[] = [
    { key: "month", header: g("month"), width: 170, className: "font-medium", cell: (m) => monthLabel(m.month), sortValue: (m) => m.month },
    { key: "output", header: g("outputVat"), type: "money", cell: (m) => money(m.outputVat), sortValue: (m) => m.outputVat },
    { key: "input", header: g("inputVat"), type: "money", cell: (m) => money(m.inputVat), sortValue: (m) => m.inputVat },
    { key: "offsets", header: g("offsets"), type: "money", cell: (m) => money(m.offsets), sortValue: (m) => m.offsets },
    { key: "paid", header: g("paidToBudget"), type: "money", cell: (m) => money(m.paidToBudget), sortValue: (m) => m.paidToBudget },
    { key: "payable", header: g("openPayable"), type: "money", className: "font-semibold", cell: (m) => money(m.openPayable), sortValue: (m) => m.openPayable },
    { key: "receivable", header: g("openReceivable"), type: "money", cell: (m) => money(m.openReceivable), sortValue: (m) => m.openReceivable },
  ];
  const monthMenu = (m: VatMonth) => {
    const items: RowMenuItem[] = [];
    if (m.openPayable > 0 && m.openReceivable > 0) {
      items.push({ key: "offset", label: g("actionOffset"), icon: <ArrowLeftRight size={16} />, onSelect: () => setAction({ kind: "offset", month: m.month }) });
    }
    if (m.openPayable > 0) {
      items.push({ key: "pay", label: g("actionPay"), icon: <Landmark size={16} />, onSelect: () => setAction({ kind: "pay_budget", month: m.month }) });
    }
    return items.length ? <RowActionsMenu items={items} label={g("monthMenu", { month: monthLabel(m.month) })} /> : null;
  };

  const opColumns: StandardColumn<VatSettlementRow>[] = [
    { key: "no", header: g("colNo"), type: "code", width: 150, cell: (o) => <span className="ds-mono">{o.docNo}</span>, sortValue: (o) => o.docNo },
    { key: "date", header: g("date"), type: "date", cell: (o) => formatGridDate(o.docDate), sortValue: (o) => o.docDate },
    { key: "kind", header: g("kind"), width: 220, cell: (o) => g(`kind_${o.kind}`), sortValue: (o) => o.kind },
    { key: "period", header: g("period"), width: 160, cell: (o) => monthLabel(o.periodMonth), sortValue: (o) => o.periodMonth },
    { key: "account", header: g("account"), width: 180, cell: (o) => o.accountName ?? "—", sortValue: (o) => o.accountName ?? "" },
    { key: "amount", header: g("amount"), type: "money", className: "font-semibold", cell: (o) => money(o.amount), sortValue: (o) => o.amount },
    {
      key: "status",
      header: g("colStatus"),
      type: "status",
      samples: [g("status_posted"), g("status_cancelled")],
      cell: (o) => <Chip tone={o.status === "posted" ? "success" : "neutral"}>{g(`status_${o.status}`)}</Chip>,
      sortValue: (o) => o.status,
    },
  ];

  const historyColumns: StandardColumn<VatHistoryGapRow>[] = [
    { key: "month", header: g("month"), width: 170, cell: (h) => monthLabel(h.month), sortValue: (h) => h.month },
    { key: "docOut", header: g("history.docOutput"), type: "money", cell: (h) => money(h.docOutputVat), sortValue: (h) => h.docOutputVat },
    { key: "glOut", header: g("history.glOutput"), type: "money", cell: (h) => money(h.glOutputVat), sortValue: (h) => h.glOutputVat },
    { key: "gapOut", header: g("history.outputGap"), type: "money", className: "font-semibold", cell: (h) => money(h.outputGap), sortValue: (h) => h.outputGap },
    { key: "docIn", header: g("history.docInput"), type: "money", cell: (h) => money(h.docInputVat), sortValue: (h) => h.docInputVat },
    { key: "glIn", header: g("history.glInput"), type: "money", cell: (h) => money(h.glInputVat), sortValue: (h) => h.glInputVat },
    { key: "gapIn", header: g("history.inputGap"), type: "money", className: "font-semibold", cell: (h) => money(h.inputGap), sortValue: (h) => h.inputGap },
  ];

  return (
    <>
      <DocumentPageHeader
        icon={<Receipt className="h-6 w-6 text-app-accent" />}
        title={g("title")}
        description={g("pageDescription")}
        extraActions={
          <Button variant="secondary" icon={RefreshCw} onClick={refresh} loading={q.isFetching}>
            {g("refresh")}
          </Button>
        }
      />
      <main className="app-page-content flex-1 space-y-6">
        {q.isError ? (
          <ErrorState title={states.errorTitle} description={q.error instanceof Error ? q.error.message : undefined} retryLabel={states.retry} onRetry={() => void q.refetch()} />
        ) : (
          <>
            <section aria-labelledby="vat-months-title" className="space-y-2">
              <h2 id="vat-months-title" className="text-[length:var(--ds-text-md)] font-semibold">{g("monthsTitle")}</h2>
              <p className="ds-muted text-[length:var(--ds-text-sm)]">{g("monthsHelp")}</p>
              <StandardGrid<VatMonth>
                id="vat-months"
                label={g("monthsTitle")}
                rows={months}
                rowKey={(m) => m.month}
                loading={q.isLoading}
                empty={g("noMonths")}
                columns={monthColumns}
                rowActions={monthMenu}
                totals={
                  months.length
                    ? {
                        month: g("total"),
                        output: money(totals.outputVat),
                        input: money(totals.inputVat),
                        offsets: money(totals.offsets),
                        paid: money(totals.paidToBudget),
                        payable: money(totals.openPayable),
                        receivable: money(totals.openReceivable),
                      }
                    : null
                }
              />
            </section>
            <section aria-labelledby="vat-operations-title" className="space-y-2">
              <h2 id="vat-operations-title" className="text-[length:var(--ds-text-md)] font-semibold">{g("operationsTitle")}</h2>
              <StandardGrid<VatSettlementRow>
                id="vat-settlements"
                label={g("operationsTitle")}
                rows={q.data?.operations ?? []}
                rowKey={(o) => o.id}
                loading={q.isLoading}
                empty={g("noOperations")}
                columns={opColumns}
                onOpen={setOpen}
              />
            </section>
            <section aria-labelledby="vat-history-title" className="space-y-2">
              <h2 id="vat-history-title" className="text-[length:var(--ds-text-md)] font-semibold">{g("history.title")}</h2>
              <p className="ds-muted text-[length:var(--ds-text-sm)]">{g("history.help")}</p>
              <StandardGrid<VatHistoryGapRow>
                id="vat-history-gap"
                label={g("history.title")}
                rows={q.data?.history ?? []}
                rowKey={(h) => h.month}
                loading={q.isLoading}
                empty={g("history.empty")}
                columns={historyColumns}
              />
            </section>
          </>
        )}
      </main>

      {action ? (
        <SettlementDialog
          key={`${action.kind}-${action.month}`}
          kind={action.kind}
          month={action.month}
          onClose={() => setAction(null)}
          onDone={() => {
            setAction(null);
            refresh();
          }}
        />
      ) : null}
      <OperationDrawer op={open} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); refresh(); }} />
    </>
  );
}

function JournalPreview({ lines }: { lines: readonly VatJournalLine[] }) {
  const { t, locale } = useI18n();
  const g: Translate = (key, p) => t(`vatSettlement.${key}`, p);
  const columns: StandardColumn<VatJournalLine>[] = [
    { key: "code", header: g("preview.account"), type: "code", width: 110, cell: (l) => <span className="ds-mono">{l.code}</span> },
    { key: "name", header: g("preview.name"), width: 220, cell: (l) => g(`preview.${l.name}`) },
    { key: "debit", header: g("preview.debit"), type: "money", cell: (l) => (l.debit ? formatMoney(l.debit, locale) : "") },
    { key: "credit", header: g("preview.credit"), type: "money", cell: (l) => (l.credit ? formatMoney(l.credit, locale) : "") },
  ];
  return (
    <section aria-labelledby="vat-preview-title" className="space-y-1">
      <h3 id="vat-preview-title" className="text-[length:var(--ds-text-sm)] font-semibold">{g("preview.title")}</h3>
      <StandardGrid<VatJournalLine>
        id="vat-journal-preview"
        label={g("preview.title")}
        rows={lines}
        rowKey={(l) => `${l.name}-${l.code}`}
        empty={g("preview.empty")}
        columns={columns}
      />
    </section>
  );
}

function SettlementDialog({ kind, month, onClose, onDone }: { kind: VatSettlementKind; month: string; onClose: () => void; onDone: () => void }) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const g: Translate = (key, p) => t(`vatSettlement.${key}`, p);
  const monthLabel = useMonthLabel();
  const [today] = useState(() => bakuToday());
  const [key] = useState(() => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`));
  const [accountId, setAccountId] = useState<string | null>(null);
  const [amount, setAmount] = useState<string | null>(null);
  const [date, setDate] = useState(today);
  const [notes, setNotes] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const p = useQuery({
    queryKey: [...KEY, "preview", month],
    queryFn: async () => {
      const r = await fetchVatPreviewAction(month);
      if (!r.success) throw new Error(errorText(t, r.error));
      return r.data;
    },
  });
  const preview = p.data ?? null;
  const accounts = preview?.depositAccounts ?? [];
  // One deposit account: picked for the user.
  const chosenId = accountId ?? (accounts.length === 1 ? accounts[0].id : null);
  const chosen = accounts.find((a) => a.id === chosenId) ?? null;
  const limits = preview ?? { openPayable: 0, openReceivable: 0 };
  const depositBalance = kind === "pay_budget" ? (chosen?.balance ?? null) : null;
  const suggested = preview ? vatSettlementDefault(kind, limits, depositBalance) : 0;
  const amountText = amount ?? (preview ? suggested.toFixed(2) : "");

  const errors: VatFieldErrors = validateVatSettlementForm({ kind, month, accountId: chosenId, amount: amountText, date }, { month: limits, depositBalance, today });
  const err = (f: keyof VatFieldErrors) => {
    const live = (f === "amount" && amount !== null) || (f === "date" && date !== today);
    const k = touched || live ? errors[f] : undefined;
    return k ? t(k) : undefined;
  };
  const parsed = parseVatMoney(amountText);
  const lines = preview
    ? vatSettlementLines(kind, parsed && !Number.isNaN(parsed) ? parsed : 0, { vatOutput: preview.vatOutputCode, vatInput: preview.vatInputCode, deposit: chosen?.coaCode ?? null })
    : [];

  const submit = async () => {
    setTouched(true);
    setServerError(null);
    if (!preview || Object.keys(errors).length > 0) return;
    setBusy(true);
    const res = await postVatSettlementAction({ kind, month, date, amount: parsed ?? 0, accountId: kind === "pay_budget" ? chosenId : null, notes, idempotencyKey: key });
    setBusy(false);
    if (!res.success) {
      setServerError(errorText(t, res.error));
      return;
    }
    toast(g("saved", { no: res.data.docNo }), undefined, "success");
    onDone();
  };

  const fact = (label: string, value: string) => (
    <div className="flex flex-col gap-0.5">
      <dt className="ds-muted text-[length:var(--ds-text-xs)]">{label}</dt>
      <dd className="ds-mono text-[length:var(--ds-text-sm)] tabular-nums">{value}</dd>
    </div>
  );

  return (
    <Dialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="lg"
      title={g(kind === "offset" ? "dialogOffsetTitle" : "dialogPayTitle", { month: monthLabel(month) })}
      description={g(kind === "offset" ? "dialogOffsetHelp" : "dialogPayHelp")}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={busy || !preview}>
            {g(kind === "offset" ? "submitOffset" : "submitPay")}
          </Button>
        </>
      }
    >
      {p.isError ? (
        <p role="alert" className="ds-text-danger text-[length:var(--ds-text-sm)]">
          {p.error instanceof Error ? p.error.message : g("errors.failed")}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-busy={!preview || undefined}>
            {fact(g("outputVat"), preview ? formatMoney(preview.outputVat, locale) : "…")}
            {fact(g("inputVat"), preview ? formatMoney(preview.inputVat, locale) : "…")}
            {fact(g("openPayable"), preview ? formatMoney(preview.openPayable, locale) : "…")}
            {fact(g("openReceivable"), preview ? formatMoney(preview.openReceivable, locale) : "…")}
          </dl>
          {kind === "pay_budget" ? (
            <Field
              label={g("depositAccount")}
              required
              error={err("account")}
              hint={chosen ? g("available", { amount: formatMoney(chosen.balance, locale) }) : preview && accounts.length === 0 ? g("noDepositAccount") : undefined}
            >
              {({ id, describedBy, invalid }) => (
                <Combobox
                  id={id}
                  value={chosenId}
                  labels={comboboxLabels(t)}
                  invalid={invalid}
                  aria-describedby={describedBy}
                  options={accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.coaCode ?? "—"})` }))}
                  onChange={(v) => setAccountId((v as string | null) ?? null)}
                />
              )}
            </Field>
          ) : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={g("amount")} required error={err("amount")} hint={preview ? g("limit", { amount: formatMoney(suggested, locale) }) : undefined}>
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  className="ds-input ds-mono w-full tabular-nums"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={amountText}
                  aria-describedby={describedBy}
                  aria-invalid={invalid || undefined}
                  onChange={(e) => setAmount(e.target.value)}
                />
              )}
            </Field>
            <Field label={g("date")} required error={err("date")}>
              {({ id, describedBy, invalid }) => (
                <DateField id={id} value={date} locale={locale} labels={dateFieldLabels(t)} invalid={invalid} aria-describedby={describedBy} onChange={(v) => setDate(v || "")} />
              )}
            </Field>
          </div>
          <Field label={g("notes")}>
            {({ id }) => <textarea id={id} className="ds-input w-full" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />}
          </Field>
          <JournalPreview lines={lines} />
          {serverError ? (
            <p role="alert" className="ds-text-danger text-[length:var(--ds-text-sm)]">
              {serverError}
            </p>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function OperationDrawer({ op, onClose, onChanged }: { op: VatSettlementRow | null; onClose: () => void; onChanged: () => void }) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const g: Translate = (key, p) => t(`vatSettlement.${key}`, p);
  const monthLabel = useMonthLabel();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const cancel = async () => {
    if (!op) return;
    if (reason.trim().length < 3) {
      setReasonError(g("errors.vat_reason_required"));
      return;
    }
    setBusy(true);
    const r = await cancelVatSettlementAction(op.id, reason);
    setBusy(false);
    if (!r.success) {
      setReasonError(errorText(t, r.error));
      return;
    }
    setAsking(false);
    setReason("");
    toast(g("cancelled"), undefined, "success");
    onChanged();
  };

  const fact = (label: string, value: React.ReactNode) => (
    <div className="flex flex-col gap-0.5">
      <dt className="ds-muted text-[length:var(--ds-text-xs)]">{label}</dt>
      <dd className="text-[length:var(--ds-text-sm)]">{value}</dd>
    </div>
  );

  return (
    <>
      <Drawer
        open={!!op}
        onOpenChange={(next) => (next ? undefined : onClose())}
        title={op ? `${op.docNo} — ${g(`kind_${op.kind}`)}` : ""}
        labels={{ close: t("common.close") }}
        footer={
          op && op.status === "posted" ? (
            <Button variant="secondary" icon={Ban} onClick={() => setAsking(true)}>
              {g("cancel")}
            </Button>
          ) : undefined
        }
      >
        {op ? (
          <dl className="grid grid-cols-2 gap-3">
            {fact(g("colStatus"), <Chip tone={op.status === "posted" ? "success" : "neutral"}>{g(`status_${op.status}`)}</Chip>)}
            {fact(g("date"), formatGridDate(op.docDate))}
            {fact(g("period"), monthLabel(op.periodMonth))}
            {fact(g("amount"), formatMoney(op.amount, locale))}
            {fact(g("account"), op.accountName ?? "—")}
            {fact(g("ledger"), g(op.kind === "offset" ? "ledger_offset" : "ledger_pay_budget"))}
            {fact(g("createdAt"), formatGridDateTime(op.createdAt))}
            {fact(g("notes"), op.notes ?? "—")}
            {op.status === "cancelled"
              ? fact(g("cancelledLabel"), g("cancelledInfo", { when: op.cancelledAt ? formatGridDateTime(op.cancelledAt) : "—", reason: op.cancelReason ?? "—" }))
              : null}
          </dl>
        ) : null}
      </Drawer>
      <Dialog
        open={asking}
        onOpenChange={(next) => (next ? undefined : setAsking(false))}
        size="sm"
        title={g("cancelTitle", { no: op?.docNo ?? "" })}
        description={g("cancelHelp")}
        labels={{ close: t("common.close") }}
        busy={busy}
        footer={
          <>
            <Button variant="secondary" onClick={() => setAsking(false)} disabled={busy}>
              {t("common.close")}
            </Button>
            <Button variant="danger" icon={Ban} onClick={() => void cancel()} loading={busy}>
              {g("cancel")}
            </Button>
          </>
        }
      >
        <Field label={g("cancelReason")} required error={reasonError ?? undefined}>
          {({ id, describedBy, invalid }) => (
            <textarea
              id={id}
              className="ds-input w-full"
              rows={3}
              maxLength={500}
              value={reason}
              aria-describedby={describedBy}
              aria-invalid={invalid || undefined}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonError(null);
              }}
            />
          )}
        </Field>
      </Dialog>
    </>
  );
}
