"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Ban } from "lucide-react";
import { LookupScope } from "@/components/lookups/LookupScope";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import PageLayout from "@/components/layout/PageLayout";
import DocumentPageHeader from "@/components/documents/DocumentPageHeader";
import { Button, Chip, Dialog, ErrorState, Field, LoadingState, RowActionsMenu, ToastProvider, useToast } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { useRecordCrumb } from "@/components/shell/useShell";
import { useI18n } from "@/i18n/I18nProvider";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatGridDate, formatGridDateTime, formatMoney } from "@/lib/dates/localeDate";
import { StandardGrid } from "@/components/lists/StandardGrid";
import { cancelCashTransferAction, fetchCashTransferAction, type CashTransferJournalLine, type CashTransferLeg } from "../../actions/cashTransfers";
import { CASH_TRANSFER_KEYS } from "./CashTransfersPage";

/** TR-1: one transfer: both legs, the journal lines, the history; Cancel with a required reason. */
export default function CashTransferDetailPage({ id }: { id: string }) {
  const { t } = useI18n();
  return (
    <PageLayout>
      <ToastProvider closeLabel={t("common.close")}>
        <Body id={id} />
      </ToastProvider>
    </PageLayout>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="ds-muted text-[length:var(--ds-text-xs)]">{label}</dt>
      <dd className="text-[length:var(--ds-text-sm)]">{children}</dd>
    </div>
  );
}

function Body({ id }: { id: string }) {
  const { t, locale } = useI18n();
  // UI_UNIFIED: the status next to the number, cancelling in the "⋯" menu.
  const unified = useUiUnified();
  const { toast } = useToast();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const states = stateLabels(t);
  const g = (key: string, p?: Record<string, string | number>) => t(`cashTransfers.${key}`, p);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const q = useQuery({
    queryKey: CASH_TRANSFER_KEYS.one(id),
    queryFn: async () => {
      const r = await fetchCashTransferAction(id);
      if (!r.success) throw new Error(r.error.startsWith("cashTransfers.") ? t(r.error) : r.error);
      return r.data;
    },
  });
  // NAV-2: the crumb shows the document number (KT-…), not the record id.
  useRecordCrumb(q.data?.transfer.transferNo);

  const cancel = async () => {
    if (reason.trim().length < 3) {
      setReasonError(g("errors.reasonRequired"));
      return;
    }
    setBusy(true);
    const r = await cancelCashTransferAction(id, reason);
    setBusy(false);
    if (!r.success) {
      setReasonError(r.error.startsWith("cashTransfers.") ? t(r.error) : r.error);
      return;
    }
    setAsking(false);
    toast(g("cancelled"), undefined, "success");
    void queryClient.invalidateQueries({ queryKey: CASH_TRANSFER_KEYS.list });
    void queryClient.invalidateQueries({ queryKey: CASH_TRANSFER_KEYS.one(id) });
  };

  if (q.isError) return <ErrorState title={states.errorTitle} description={q.error instanceof Error ? q.error.message : undefined} retryLabel={states.retry} onRetry={() => void q.refetch()} />;
  if (!q.data) return <LoadingState label={states.loading} rows={6} />;
  const { transfer: tr, legs, journal } = q.data;
  const statusChip = <Chip tone={tr.status === "posted" ? "success" : "neutral"}>{g(`status_${tr.status}`)}</Chip>;

  return (
    <>
      <DocumentPageHeader
        icon={<ArrowLeftRight className="h-6 w-6 text-app-accent" />}
        title={`${g("documentTitle")} ${tr.transferNo}`}
        badges={unified ? <LookupScope>{statusChip}</LookupScope> : undefined}
        description={`${tr.fromAccountName} → ${tr.toAccountName}`}
        extraActions={
          <div className="flex items-center gap-2">
            {/* TR-2 adds the date change button here. */}
            {tr.status !== "posted" || !can("can_manage_finance") ? null : unified ? (
              <LookupScope>
                <RowActionsMenu label={t("tradeUi.moreActions")} items={[{ key: "cancel", label: g("cancel"), icon: <Ban className="h-4 w-4" />, destructive: true, onSelect: () => setAsking(true) }]} />
              </LookupScope>
            ) : (
              <Button variant="secondary" icon={Ban} onClick={() => setAsking(true)}>
                {g("cancel")}
              </Button>
            )}
          </div>
        }
      />
      <main className="app-page-content flex-1 space-y-4">
        <section aria-label={g("details")} className="app-card p-4">
          <div className="mb-3 flex items-center gap-2">
            {unified ? null : statusChip}
            <Link href="/cash-bank/transfers" className="text-[length:var(--ds-text-sm)] hover:underline">
              {g("backToList")}
            </Link>
          </div>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Fact label={g("colDate")}>{formatGridDate(tr.transferDate)}</Fact>
            <Fact label={g("from")}>{tr.fromAccountName}</Fact>
            <Fact label={g("to")}>{tr.toAccountName}</Fact>
            {tr.fx ? (
              <>
                <Fact label={g("amountOut", { currency: tr.fx.fromCurrency })}>{formatMoney(tr.fx.amountFrom, locale, { currency: tr.fx.fromCurrency })}</Fact>
                <Fact label={g("amountIn", { currency: tr.fx.toCurrency })}>{formatMoney(tr.fx.amountTo, locale, { currency: tr.fx.toCurrency })}</Fact>
                <Fact label={g("valueAzn")}>{`${formatMoney(tr.amount, locale, { currency: null })} → ${formatMoney(tr.fx.aznIn, locale)}`}</Fact>
                {tr.fx.aznIn !== tr.amount ? (
                  <Fact label={tr.fx.aznIn > tr.amount ? t("paymentDialog.fxGain") : t("paymentDialog.fxLoss")}>{formatMoney(Math.abs(tr.fx.aznIn - tr.amount), locale)}</Fact>
                ) : null}
                <Fact label={g("fee")}>{tr.fx.feeFrom ? formatMoney(tr.fx.feeFrom, locale, { currency: tr.fx.fromCurrency }) : "—"}</Fact>
              </>
            ) : (
              <>
                <Fact label={g("amount")}>{formatMoney(tr.amount, locale)}</Fact>
                <Fact label={g("fee")}>{tr.fee ? formatMoney(tr.fee, locale) : "—"}</Fact>
              </>
            )}
            <Fact label={g("colCreatedBy")}>{tr.createdByName ?? "—"}</Fact>
            <Fact label={g("createdAt")}>{formatGridDateTime(tr.createdAt)}</Fact>
            <Fact label={g("notes")}>{tr.notes ?? "—"}</Fact>
          </dl>
          {tr.status === "cancelled" ? (
            <p className="mt-3 text-[length:var(--ds-text-sm)]" role="note">
              {g("cancelledInfo", { when: tr.cancelledAt ? formatGridDateTime(tr.cancelledAt) : "—", who: tr.cancelledByName ?? "—", reason: tr.cancelReason ?? "—" })}
            </p>
          ) : null}
        </section>

        <section aria-label={g("legs")} className="app-card p-4">
          <h2 className="mb-2 text-[length:var(--ds-text-md)] font-semibold">{g("legs")}</h2>
          <StandardGrid<CashTransferLeg>
            id="cash-transfer-legs"
            label={g("legs")}
            rows={legs}
            rowKey={(l) => l.id}
            showCount={false}
            columns={[
              { key: "account", header: g("account"), width: 220, cell: (l) => l.accountName },
              { key: "direction", header: g("direction"), width: 140, cell: (l) => (l.isStorno ? g("storno") : l.type === "Mədaxil" ? g("dirIn") : g("dirOut")) },
              { key: "amount", header: g("amount"), type: "money", cell: (l) => formatMoney(l.amount, locale) },
              ...(tr.fx ? [{ key: "fx", header: g("inCurrency"), width: 160, cell: (l: CashTransferLeg) => (l.amountFc === null ? "—" : formatMoney(l.amountFc, locale, { currency: l.currency })) }] : []),
              { key: "category", header: g("category"), width: 200, cell: (l) => l.category },
              { key: "date", header: g("colDate"), type: "date", cell: (l) => formatGridDate(l.date) },
            ]}
          />
        </section>

        <section aria-label={g("journal")} className="app-card p-4">
          <h2 className="mb-2 text-[length:var(--ds-text-md)] font-semibold">{g("journal")}</h2>
          {journal.length === 0 ? (
            <p className="ds-muted text-[length:var(--ds-text-sm)]">{g("noJournal")}</p>
          ) : (
            <StandardGrid<CashTransferJournalLine & { key: string }>
              id="cash-transfer-journal"
              label={g("journal")}
              rows={journal.map((j, i) => ({ ...j, key: String(i) }))}
              rowKey={(j) => j.key}
              showCount={false}
              columns={[
                { key: "entry", header: g("entryNo"), type: "code", width: 220, cell: (j) => <span className="ds-mono">{`${j.entryNo ?? "—"}${j.isReversal ? ` (${g("reversal")})` : ""}`}</span> },
                { key: "coa", header: g("coa"), type: "code", width: 110, cell: (j) => <span className="ds-mono">{j.coaCode}</span> },
                { key: "account", header: g("account"), width: 200, cell: (j) => j.accountName ?? "—" },
                { key: "debit", header: g("debit"), type: "money", cell: (j) => (j.debit ? formatMoney(j.debit, locale) : "") },
                { key: "credit", header: g("credit"), type: "money", cell: (j) => (j.credit ? formatMoney(j.credit, locale) : "") },
              ]}
            />
          )}
        </section>
      </main>

      <Dialog
        open={asking}
        onOpenChange={(next) => (next ? undefined : setAsking(false))}
        size="sm"
        title={g("cancelTitle", { no: tr.transferNo })}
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
          {({ id: fid, describedBy, invalid }) => (
            <textarea
              id={fid}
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
