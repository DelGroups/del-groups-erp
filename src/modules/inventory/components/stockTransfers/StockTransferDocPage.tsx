"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, Ban, Printer } from "lucide-react";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { LookupScope } from "@/components/lookups/LookupScope";
import PageLayout from "@/components/layout/PageLayout";
import DocumentPageHeader from "@/components/documents/DocumentPageHeader";
import { StandardGrid } from "@/components/lists/StandardGrid";
import { Button, Chip, Dialog, ErrorState, Field, LoadingState, RowActionsMenu, ToastProvider, useToast } from "@/design-system/components";
import { useAuth } from "@/components/auth/AuthProvider";
import { useRecordCrumb } from "@/components/shell/useShell";
import { useI18n } from "@/i18n/I18nProvider";
import { stateLabels } from "@/i18n/uiUnifiedLabels";
import { formatGridDate, formatGridDateTime, formatQuantity } from "@/lib/dates/localeDate";
import { cancelStockTransferAction, fetchStockTransferAction, type StockTransferDocLine, type StockTransferDocMovement } from "../../actions/stockTransferDocs";
import StockTransferPrintTemplate from "../StockTransferPrintTemplate";
import { STOCK_TRANSFER_KEYS } from "./StockTransfersListPage";

const TONE = { completed: "success", cancelled: "neutral", pending: "warning" } as const;

/** STK-1: one stock transfer: lines, stock movements, history, Print and Cancel. */
export default function StockTransferDocPage({ id }: { id: string }) {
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
  const g = (key: string, p?: Record<string, string | number>) => t(`stockTransfers.${key}`, p);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState(false);

  const q = useQuery({
    queryKey: STOCK_TRANSFER_KEYS.one(id),
    queryFn: async () => {
      const r = await fetchStockTransferAction(id);
      if (!r.success) throw new Error(r.error.startsWith("stockTransfers.") ? t(r.error) : r.error);
      return r.data;
    },
  });

  // NAV-2: the crumb shows the document number (TRN-…), not the record id.
  useRecordCrumb(q.data?.transfer.referenceNumber);

  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done, { once: true });
    const timer = window.setTimeout(() => window.print(), 50);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("afterprint", done);
    };
  }, [printing]);

  const cancel = async () => {
    if (reason.trim().length < 3) {
      setReasonError(g("errors.reasonRequired"));
      return;
    }
    setBusy(true);
    const r = await cancelStockTransferAction(id, reason);
    setBusy(false);
    if (!r.success) {
      setReasonError(r.error.startsWith("stockTransfers.") ? t(r.error) : r.error);
      return;
    }
    setAsking(false);
    toast(g("cancelled"), undefined, "success");
    void queryClient.invalidateQueries({ queryKey: STOCK_TRANSFER_KEYS.list });
    void queryClient.invalidateQueries({ queryKey: STOCK_TRANSFER_KEYS.one(id) });
  };

  if (q.isError) return <ErrorState title={states.errorTitle} description={q.error instanceof Error ? q.error.message : undefined} retryLabel={states.retry} onRetry={() => void q.refetch()} />;
  if (!q.data) return <LoadingState label={states.loading} rows={6} />;
  const { transfer: tr, lines, movements } = q.data;
  const movementLabel = (m: StockTransferDocMovement) => g(`move_${m.referenceType}`);

  return (
    <>
      <div className="print:hidden">
        <DocumentPageHeader
          icon={<ArrowRightLeft className="h-6 w-6 text-app-accent" />}
          title={`${g("documentTitle")} ${tr.referenceNumber}`}
          badges={unified ? <LookupScope><Chip tone={TONE[tr.status]}>{g(`status_${tr.status}`)}</Chip></LookupScope> : undefined}
          description={`${tr.fromWarehouseName} → ${tr.toWarehouseName}`}
          extraActions={
            <div className="flex items-center gap-2">
              {/* TR-2 adds the date change button here. */}
              <Button variant="secondary" icon={Printer} onClick={() => setPrinting(true)}>
                {g("print")}
              </Button>
              {tr.status !== "completed" || !can("can_manage_warehouses") ? null : unified ? (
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
              {unified ? null : <Chip tone={TONE[tr.status]}>{g(`status_${tr.status}`)}</Chip>}
              <Link href="/inventory/transfers" className="text-[length:var(--ds-text-sm)] hover:underline">
                {g("backToList")}
              </Link>
            </div>
            <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Fact label={g("colDate")}>{formatGridDate(tr.transferDate)}</Fact>
              <Fact label={g("from")}>{tr.fromWarehouseName}</Fact>
              <Fact label={g("to")}>{tr.toWarehouseName}</Fact>
              <Fact label={g("colQuantity")}>{formatQuantity(tr.totalQuantity, locale)}</Fact>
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

          <section aria-label={g("lines")} className="app-card p-4">
            <h2 className="mb-2 text-[length:var(--ds-text-md)] font-semibold">{g("lines")}</h2>
            <StandardGrid<StockTransferDocLine>
              id="stock-transfer-lines"
              label={g("lines")}
              rows={lines}
              rowKey={(l) => l.id}
              columns={[
                { key: "no", header: "#", type: "number", width: 60, cell: (l) => String(l.lineNo ?? "") },
                { key: "code", header: g("colCode"), type: "code", width: 140, cell: (l) => <span className="ds-mono">{l.productCode}</span> },
                { key: "name", header: g("colProduct"), width: 260, cell: (l) => l.productName },
                { key: "unit", header: g("colUnit"), width: 90, cell: (l) => l.unit },
                { key: "qty", header: g("colQuantity"), type: "number", cell: (l) => formatQuantity(l.quantity, locale) },
                { key: "offcut", header: g("colOffcut"), type: "number", cell: (l) => (l.offcutLength != null ? `${formatQuantity(l.offcutLength, locale)} ${l.unit || "m"}` : "—") },
              ]}
            />
          </section>

          <section aria-label={g("movements")} className="app-card p-4">
            <h2 className="mb-2 text-[length:var(--ds-text-md)] font-semibold">{g("movements")}</h2>
            <StandardGrid<StockTransferDocMovement>
              id="stock-transfer-movements"
              label={g("movements")}
              rows={movements}
              rowKey={(m) => m.id}
              empty={g("noMovements")}
              columns={[
                { key: "what", header: g("colMovement"), width: 200, cell: (m) => movementLabel(m) },
                { key: "warehouse", header: g("colWarehouse"), width: 180, cell: (m) => m.warehouseName },
                { key: "product", header: g("colProduct"), width: 240, cell: (m) => m.productName },
                { key: "qty", header: g("colQuantity"), type: "number", cell: (m) => `${m.direction === "in" ? "+" : "−"}${formatQuantity(m.quantity, locale)}` },
                { key: "at", header: g("colTime"), type: "datetime", cell: (m) => formatGridDateTime(m.createdAt) },
              ]}
            />
          </section>
        </main>
      </div>

      {printing ? (
        <div className="hidden print:block">
          <StockTransferPrintTemplate
            transfer={{
              reference_number: tr.referenceNumber,
              transfer_date: tr.transferDate,
              from_warehouse_name: tr.fromWarehouseName,
              to_warehouse_name: tr.toWarehouseName,
              notes: tr.notes,
              items: lines.map((l) => ({ product_code: l.productCode, product_name: l.productName, unit: l.unit, quantity: l.quantity })),
            }}
          />
        </div>
      ) : null}

      <Dialog
        open={asking}
        onOpenChange={(next) => (next ? undefined : setAsking(false))}
        size="sm"
        title={g("cancelTitle", { no: tr.referenceNumber })}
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
