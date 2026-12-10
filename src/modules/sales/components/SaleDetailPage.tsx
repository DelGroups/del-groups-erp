"use client";

import { documentTotalText } from "@/lib/currency/documentCurrency";
import { unitPriceText } from "@/lib/finance/unitPrice";
import DocumentFindingsChip from "@/components/guard/DocumentFindingsChip";
import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Printer } from "lucide-react";
import PageLayout from "@/components/layout/PageLayout";
import { InvoicePrintSystem, useInvoicePrintSystem } from "@/components/print/InvoicePrintSystem";
import { fetchSaleById, getSaleRemaining, type SaleRecord } from "../lib/fetchSales";
import { mapSaleToInvoicePrint } from "../lib/mapSaleToInvoicePrint";
import { DateChangeButton, useDocumentDateChange } from "@/components/documents/DocumentDateChange";
import { isSalesPosted } from "@/lib/invoices/invoiceStatus";
import { useInvoiceExport } from "@/components/invoices/useInvoiceExport";
import { InvoiceExportButtons } from "@/components/invoices/invoiceExportActions";
import { useI18n } from "@/i18n/I18nProvider";
import { useUiStandard } from "@/design-system/components";
import { DocumentLinesGrid } from "@/components/lists/DocumentLinesGrid";
import { useCompanyBranding } from "@/hooks/useCompanyBranding";
import { useToast } from "@/hooks/useToast";
import ToastMessage from "@/components/ui/ToastMessage";
import EQaimeExportButton from "@/components/tax/EQaimeExportButton";
import { exportSaleEQaime } from "@/lib/tax/eQaimeDocuments";
import { usePartyDocuments } from "@/components/partners/PartyDocumentsFlag";
import { useAuth } from "@/components/auth/AuthProvider";
import { DeliveryActButton } from "@/components/deliveryAct/DeliveryActButton";
import { canDelegateInvoiceIssuer } from "@/types/database.types";
import { DocumentLotChips, getLotPrintOnInvoice, lotsOfLine, useDocumentLots, useLotTracking } from "@/modules/inventory";

interface SaleDetailPageClientProps {
  saleId: string;
}

export default function SaleDetailPage({ saleId }: SaleDetailPageClientProps) {
  const router = useRouter();
  const { t } = useI18n();
  // UI_STANDARD (UI-6): the sale lines on the grid; old table with the flag off.
  const standard = useUiStandard();
  const { profile } = useAuth();
  const canViewProfitability = canDelegateInvoiceIssuer(profile?.role);
  const invoicePrint = useInvoicePrintSystem();
  // INVOICE_TOOLS (INV-2): "Download Excel" / "Download PDF" next to Print.
  const invoiceExport = useInvoiceExport();
  const fromParty = usePartyDocuments();
  const branding = useCompanyBranding();
  const { message: toastMessage, variant: toastVariant, showError, showSuccess } = useToast();
  const [sale, setSale] = useState<SaleRecord | null>(null);
  const [loading, setLoading] = useState(true);
  // DOC_DATE_CHANGE (DATE-1): "Tarixi dəyiş" for admins on a posted invoice.
  const dateChange = useDocumentDateChange(() => void fetchSaleById(saleId).then(setSale));
  // LOT-3 (LOT_TRACKING): the lots the posted sale took, as chips per line and, with the setting
  // lot_tracking.print_on_invoice, under each line of the printed invoice.
  const lotsOn = useLotTracking();
  const saleLots = useDocumentLots("sale", sale?.id, lotsOn && Boolean(sale && isSalesPosted(sale.status)));
  const [printLots, setPrintLots] = useState(false);
  useEffect(() => {
    if (!lotsOn) return;
    let alive = true;
    void getLotPrintOnInvoice().then((v) => alive && setPrintLots(v)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [lotsOn]);

  useEffect(() => {
    void fetchSaleById(saleId).then((row) => {
      setSale(row);
      setLoading(false);
      if (!row) router.replace("/sales");
    });
  }, [saleId, router]);

  const handlePrint = () => {
    if (!sale) return;
    invoicePrint.requestPrint(
      mapSaleToInvoicePrint(
        sale,
        lotsOn && printLots && saleLots.length
          ? { lotNumbers: (lineId, productId) => lotsOfLine(saleLots, { lineId, productId }).map((l) => l.lotNo) }
          : undefined
      )
    );
  };

  return (
    <PageLayout>
      <header className="border-b border-app app-glass px-6 py-4">
        <Link
          href="/sales"
          className="mb-2 inline-flex items-center gap-1 text-xs font-semibold text-app-accent hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          {t("common.back")}
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-app">{t("modals.salesView.title")}</h2>
            <p className="flex flex-wrap items-center gap-2 font-mono text-sm text-app-accent">
              {sale?.doc_no || "-"}
              {/* ACCOUNTING_GUARD (GUARD-3): admins only; renders nothing otherwise. */}
              {sale ? <DocumentFindingsChip entity="sale" id={sale.id} docNo={sale.doc_no} /> : null}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <EQaimeExportButton
              disabled={!sale}
              onExport={async (format) => {
                if (!sale) return;
                try {
                  await exportSaleEQaime(sale, branding, format, fromParty);
                  showSuccess(t("tax.exportSuccess"));
                } catch (err) {
                  showError(err instanceof Error ? err.message : t("common.error"));
                }
              }}
            />
            {invoiceExport.enabled ? (
              <InvoiceExportButtons t={t} disabled={!sale} onExport={(format) => sale && void invoiceExport.exportSale(sale, format)} />
            ) : null}
            {dateChange.allowed && sale && isSalesPosted(sale.status) ? (
              <DateChangeButton onClick={() => dateChange.open({ type: "sale", id: sale.id, label: sale.doc_no ?? sale.id, date: sale.doc_date ?? null })} />
            ) : null}
            {/* DELIVERY_ACT: the delivery act of this invoice (not for a cancelled one). */}
            {sale && sale.status !== "cancelled" ? <DeliveryActButton saleId={sale.id} size="sm" /> : null}
            <button
              type="button"
              disabled={!sale}
              onClick={handlePrint}
              className="flex items-center gap-2 rounded-xl bg-[image:var(--app-gradient)] px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50"
            >
              <Printer className="h-4 w-4" />
              {t("common.print")}
            </button>
          </div>
        </div>
      </header>

      <main className="p-6">
        {loading || !sale ? (
          <div className="app-card p-12 text-center text-sm text-app-muted">{t("common.loading")}</div>
        ) : (
          <div className="app-card space-y-4 p-6 text-sm">
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              <div>
                <p className="text-xs uppercase text-app-muted">{t("common.date")}</p>
                <p className="font-semibold">{sale.doc_date || "-"}</p>
              </div>
              <div>
                <p className="text-xs uppercase text-app-muted">{t("sales.customer")}</p>
                <p className="font-semibold">{sale.customer_name || "-"}</p>
              </div>
              <div>
                <p className="text-xs uppercase text-app-muted">{t("sales.warehouse")}</p>
                <p className="font-semibold">{sale.warehouse_name || "-"}</p>
              </div>
              <div>
                <p className="text-xs uppercase text-app-muted">{t("invoice.issuedBy")}</p>
                <p className="font-semibold">{sale.issued_by_name || sale.seller_name || "-"}</p>
              </div>
            </div>
            {(sale.created_by_name || sale.issued_by_name) &&
            sale.created_by &&
            sale.issued_by &&
            sale.created_by !== sale.issued_by ? (
              <p className="rounded-lg border border-app bg-app-card-hover px-3 py-2 text-xs text-app-muted">
                {t("invoice.auditTrail", {
                  issuedBy: sale.issued_by_name || sale.seller_name || "-",
                  createdBy: sale.created_by_name || "-",
                })}
              </p>
            ) : null}

            {standard ? (
              <DocumentLinesGrid
                id="sales-detail-lines"
                label={t("dashboard.product")}
                lines={(sale.items ?? []).map((item, idx) => ({
                  key: item.id || String(idx),
                  name: item.product_name,
                  quantity: item.quantity,
                  unit: item.unit,
                  price: item.unit_price,
                  total: item.total,
                  lots: lotsOn ? <DocumentLotChips rows={saleLots} lineId={item.id} productId={item.product_id} linkable /> : undefined,
                }))}
                lotsHeader={lotsOn && saleLots.length ? t("lots.picker.column") : undefined}
                headers={{ product: t("dashboard.product"), quantity: t("modals.salesView.quantity"), price: t("modals.salesView.price"), total: t("modals.salesView.lineTotal") }}
              />
            ) : (
            <table className="w-full border-collapse text-xs">
              <thead className="border-b bg-app-card-hover font-bold uppercase">
                <tr>
                  <th className="p-2 text-left">{t("dashboard.product")}</th>
                  <th className="p-2 text-left">{t("modals.salesView.quantity")}</th>
                  <th className="p-2 text-right">{t("modals.salesView.price")}</th>
                  <th className="p-2 text-right">{t("modals.salesView.lineTotal")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-app">
                {(sale.items ?? []).map((item, idx) => (
                  <tr key={item.id || idx}>
                    <td className="p-2">
                      {item.product_name}
                      {lotsOn ? <DocumentLotChips rows={saleLots} lineId={item.id} productId={item.product_id} linkable /> : null}
                    </td>
                    <td className="p-2">{item.quantity} {item.unit}</td>
                    <td className="p-2 text-right font-mono">{unitPriceText(item.unit_price)}</td>
                    <td className="p-2 text-right font-mono font-bold">{item.total.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            )}

            <div className="flex flex-wrap gap-4 border-t border-app pt-4 font-bold">
              <span>{t("modals.salesView.total")}: {sale.total_amount.toFixed(2)} {t("common.currency")}</span>
              {documentTotalText(sale, sale.total_amount) ? <span>{t("currency.document.total")}: {documentTotalText(sale, sale.total_amount)}</span> : null}
              <span className="text-emerald-600">{t("modals.salesView.paid")}: {sale.paid_amount.toFixed(2)}</span>
              <span className="text-rose-600">
                {t("modals.salesView.remaining")}: {getSaleRemaining(sale).toFixed(2)}
              </span>
            </div>

            {canViewProfitability ? (
              <div className="rounded-2xl border border-violet-200 bg-violet-50/80 p-5">
                <h3 className="mb-3 text-sm font-bold text-violet-900">{t("sales.profitability.title")}</h3>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <p className="text-xs uppercase text-violet-700/80">{t("sales.profitability.revenue")}</p>
                    <p className="font-mono text-lg font-bold text-violet-950">
                      {sale.total_amount.toFixed(2)} {t("common.currency")}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs uppercase text-violet-700/80">{t("sales.profitability.cogs")}</p>
                    <p className="font-mono text-lg font-bold text-violet-950">
                      {(sale.total_cogs ?? 0).toFixed(2)} {t("common.currency")}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs uppercase text-violet-700/80">{t("sales.profitability.grossProfit")}</p>
                    <p className="font-mono text-lg font-bold text-emerald-700">
                      {(sale.total_amount - (sale.total_cogs ?? 0)).toFixed(2)} {t("common.currency")}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs uppercase text-violet-700/80">{t("sales.profitability.margin")}</p>
                    <p className="font-mono text-lg font-bold text-violet-950">
                      {sale.total_amount > 0
                        ? (((sale.total_amount - (sale.total_cogs ?? 0)) / sale.total_amount) * 100).toFixed(1)
                        : "0.0"}
                      %
                    </p>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </main>

      <InvoicePrintSystem
        branding={invoicePrint.branding}
        modalOpen={invoicePrint.modalOpen}
        pendingData={invoicePrint.pendingData}
        printPayload={invoicePrint.printPayload}
        closeModal={invoicePrint.closeModal}
        confirmPrint={invoicePrint.confirmPrint}
      />
      {invoiceExport.dialog}
      {dateChange.dialog}
      <ToastMessage message={toastMessage} variant={toastVariant} />
    </PageLayout>
  );
}
