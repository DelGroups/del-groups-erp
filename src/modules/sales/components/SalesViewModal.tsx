"use client";

import { documentTotalText } from "@/lib/currency/documentCurrency";
import { unitPriceText } from "@/lib/finance/unitPrice";
import React from "react";
import { Banknote, Printer, X } from "lucide-react";
import type { SaleRecord } from "../lib/fetchSales";
import { useI18n } from "@/i18n/I18nProvider";
import { useUiStandard } from "@/design-system/components";
import { DocumentLinesGrid } from "@/components/lists/DocumentLinesGrid";
import { useCompanyBranding } from "@/hooks/useCompanyBranding";
import EQaimeExportButton from "@/components/tax/EQaimeExportButton";
import { exportSaleEQaime } from "@/lib/tax/eQaimeDocuments";
import { usePartyDocuments } from "@/components/partners/PartyDocumentsFlag";

interface SalesViewModalProps {
  sale: SaleRecord;
  onClose: () => void;
  onPrint?: () => void;
  onPayment?: () => void;
}

export default function SalesViewModal({ sale, onClose, onPrint, onPayment }: SalesViewModalProps) {
  const { t } = useI18n();
  const fromParty = usePartyDocuments();
  // UI_STANDARD (UI-6): the sale lines on the grid; old table with the flag off.
  const standard = useUiStandard();
  const branding = useCompanyBranding();

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center app-scrim p-4">
      <div className="app-modal flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-app px-5 py-4">
          <div>
            <h3 className="text-sm font-bold text-app">{t("modals.salesView.title")}</h3>
            <p className="font-mono text-xs text-app-accent">{sale.doc_no}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-app-muted hover:bg-app-card-hover">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          <div className="grid grid-cols-2 gap-3 rounded-xl bg-app-card-hover p-4 md:grid-cols-4">
            <div>
              <p className="text-[10px] uppercase text-app-muted">{t("common.date")}</p>
              <p className="font-semibold">{sale.doc_date || "-"}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase text-app-muted">{t("sales.customer")}</p>
              <p className="font-semibold">{sale.customer_name || "-"}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase text-app-muted">{t("sales.warehouse")}</p>
              <p className="font-semibold">{sale.warehouse_name || "-"}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase text-app-muted">{t("invoice.issuedBy")}</p>
              <p className="font-semibold">{sale.issued_by_name || sale.seller_name || "-"}</p>
            </div>
          </div>
          {(sale.created_by_name || sale.issued_by_name) &&
          sale.created_by &&
          sale.issued_by &&
          sale.created_by !== sale.issued_by ? (
            <p className="rounded-lg border border-app bg-app-card-hover px-3 py-2 text-[11px] text-app-muted">
              {t("invoice.auditTrail", {
                issuedBy: sale.issued_by_name || sale.seller_name || "-",
                createdBy: sale.created_by_name || "-",
              })}
            </p>
          ) : null}
          {standard ? (
            <DocumentLinesGrid
              id="sales-view-lines"
              empty={t("modals.salesView.noLineItems")}
              label={t("dashboard.product")}
              lines={(sale.items ?? []).map((item, idx) => ({ key: item.id || String(idx), name: item.product_name ?? "—", quantity: item.quantity ?? 0, unit: item.unit ?? null, price: item.unit_price ?? 0, total: item.total ?? 0 }))}
              headers={{ product: t("dashboard.product"), quantity: t("modals.salesView.quantity"), price: t("modals.salesView.price"), total: t("modals.salesView.lineTotal") }}
            />
          ) : (
          <table className="w-full overflow-hidden rounded-xl border border-app">
            <thead className="bg-app-card-hover font-bold uppercase text-app-muted">
              <tr>
                <th className="p-2.5">{t("dashboard.product")}</th>
                <th className="p-2.5">{t("modals.salesView.quantity")}</th>
                <th className="p-2.5">{t("modals.salesView.price")}</th>
                <th className="p-2.5 text-right">{t("modals.salesView.lineTotal")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(sale.items ?? []).length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-4 text-center text-app-muted">
                    {t("modals.salesView.noLineItems")}
                  </td>
                </tr>
              ) : (
                (sale.items ?? []).map((item, idx) => (
                  <tr key={item.id || idx}>
                    <td className="p-2.5">{item.product_name ?? "-"}</td>
                    <td className="p-2.5">
                      {item.quantity ?? 0} {item.unit ?? ""}
                    </td>
                    <td className="p-2.5 font-mono">{unitPriceText(item.unit_price ?? 0)}</td>
                    <td className="p-2.5 text-right font-mono font-bold">
                      {(item.total ?? 0).toFixed(2)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          )}
          <div className="flex items-center justify-between gap-4 border-t border-app pt-4">
            <div className="flex flex-wrap gap-4 text-sm font-bold">
              <span>{t("modals.salesView.total")}: {sale.total_amount.toFixed(2)} {t("common.currency")}</span>
              {documentTotalText(sale, sale.total_amount) ? <span>{t("currency.document.total")}: {documentTotalText(sale, sale.total_amount)}</span> : null}
              <span className="text-emerald-600">{t("modals.salesView.paid")}: {sale.paid_amount.toFixed(2)}</span>
              <span className="text-rose-600">{t("modals.salesView.remaining")}: {sale.remaining_balance.toFixed(2)}</span>
            </div>
            <div className="flex gap-2">
              <EQaimeExportButton
                onExport={(format) => exportSaleEQaime(sale, branding, format, fromParty)}
              />
              {onPrint ? (
                <button
                  type="button"
                  onClick={onPrint}
                  className="flex items-center gap-1.5 rounded-lg border border-app px-4 py-2 text-xs font-bold text-app hover:bg-app-card-hover"
                >
                  <Printer className="h-4 w-4" />
                  {t("common.print")}
                </button>
              ) : null}
              {onPayment ? (
                <button
                  type="button"
                  onClick={onPayment}
                  className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                >
                  <Banknote className="h-4 w-4" />
                  {t("common.payment")}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}