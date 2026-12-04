"use client";

import React from "react";
import type { StockTransferPrintData } from "../lib/stockTransfer";
import { useCompanyProfile } from "@/hooks/useCompanyProfile";
import { useI18n } from "@/i18n/I18nProvider";

interface StockTransferPrintTemplateProps {
  transfer: StockTransferPrintData;
  companyName?: string;
}

export default function StockTransferPrintTemplate({
  transfer,
  companyName: companyNameProp,
}: StockTransferPrintTemplateProps) {
  const { t } = useI18n();
  const fallbackCompanyName = useCompanyProfile().displayName;
  const companyName = companyNameProp || fallbackCompanyName;
  return (
    <div className="mx-auto w-[210mm] bg-white p-8 font-sans text-black print:p-6">
      <div className="mb-6 flex items-start justify-between border-b-2 border-[color:var(--erp-border-default)] pb-4">
        <div>
          <h1 className="text-xl font-bold tracking-wide">{companyName}</h1>
          <p className="mt-1 text-sm text-[color:var(--erp-text-muted)]">
            {t("print.docs.stockTransfer.title")}
          </p>
        </div>
        <div className="text-right text-sm">
          <p>
            <strong>{t("print.docNo")}:</strong> {transfer.reference_number}
          </p>
          <p>
            <strong>{t("print.docs.date")}:</strong> {transfer.transfer_date}
          </p>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-4 rounded-lg border p-4 text-sm">
        <div>
          <p className="text-xs uppercase text-[color:var(--erp-text-muted)]">{t("print.docs.stockTransfer.from")}</p>
          <p className="font-bold">{transfer.from_warehouse_name}</p>
        </div>
        <div>
          <p className="text-xs uppercase text-[color:var(--erp-text-muted)]">{t("print.docs.stockTransfer.to")}</p>
          <p className="font-bold">{transfer.to_warehouse_name}</p>
        </div>
      </div>

      {transfer.notes ? (
        <p className="mb-4 text-sm">
          <strong>{t("print.docs.note")}:</strong> {transfer.notes}
        </p>
      ) : null}

      <table className="mb-8 w-full border-collapse text-sm">
        <thead>
          <tr className="bg-[color:var(--erp-bg-table-header)]">
            <th className="border p-2 text-left">№</th>
            <th className="border p-2 text-left">{t("print.docs.code")}</th>
            <th className="border p-2 text-left">{t("print.docs.stockTransfer.product")}</th>
            <th className="border p-2 text-left">{t("print.docs.barcode")}</th>
            <th className="border p-2 text-right">{t("print.quantity")}</th>
            <th className="border p-2 text-left">{t("print.docs.unit")}</th>
          </tr>
        </thead>
        <tbody>
          {transfer.items.map((item, index) => (
            <tr key={`${item.product_code}-${index}`}>
              <td className="border p-2">{index + 1}</td>
              <td className="border p-2 font-mono text-xs">{item.product_code}</td>
              <td className="border p-2">{item.product_name}</td>
              <td className="border p-2 font-mono text-xs">{item.barcode || "—"}</td>
              <td className="border p-2 text-right font-mono tabular-nums">{item.quantity}</td>
              <td className="border p-2">{item.unit}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-12 grid grid-cols-2 gap-12 text-sm">
        <div>
          <p className="mb-10 border-b border-dashed pb-1">{t("print.docs.stockTransfer.handedOver")}</p>
          <p className="text-xs text-[color:var(--erp-text-muted)]">{t("print.docs.signatureDate")}</p>
        </div>
        <div>
          <p className="mb-10 border-b border-dashed pb-1">{t("print.docs.stockTransfer.received")}</p>
          <p className="text-xs text-[color:var(--erp-text-muted)]">{t("print.docs.signatureDate")}</p>
        </div>
      </div>
    </div>
  );
}
