"use client";

import React from "react";
import { PRODUCT_NAME } from "@/lib/brand";
import { useI18n } from "@/i18n/I18nProvider";

export interface InventoryAuditVoucherPrintItem {
  product_code: string;
  product_name: string;
  unit: string;
  system_qty: number;
  actual_qty: number;
  variance_qty: number;
  full_sheet_length_m?: number | null;
  system_full_sheet_count?: number | null;
  actual_full_sheet_count?: number | null;
  system_cut_pieces?: number[] | null;
  actual_cut_pieces?: number[] | null;
}

export interface InventoryAuditVoucherPrintData {
  voucher_number: string;
  audit_type: "standard" | "polywood";
  warehouse_name: string;
  audit_date: string;
  auditor_name: string;
  applied_at: string;
  items: InventoryAuditVoucherPrintItem[];
}

interface InventoryAuditVoucherPrintTemplateProps {
  data: InventoryAuditVoucherPrintData;
}

export default function InventoryAuditVoucherPrintTemplate({
  data,
}: InventoryAuditVoucherPrintTemplateProps) {
  const { t } = useI18n();
  const totalVariance = data.items.reduce((sum, item) => sum + Number(item.variance_qty || 0), 0);

  return (
    <div className="mx-auto w-[210mm] bg-white p-8 text-black">
      <header className="mb-5 border-b-2 border-slate-800 pb-3">
        <h1 className="text-xl font-bold">{PRODUCT_NAME}</h1>
        <p className="text-sm text-slate-600">{t("print.docs.auditVoucher.title")}</p>
      </header>

      <div className="mb-5 grid grid-cols-2 gap-4 rounded-md border bg-slate-50 p-3 text-sm">
        <p>
          <strong>{t("print.docNo")}:</strong> {data.voucher_number}
        </p>
        <p>
          <strong>{t("print.docs.auditVoucher.auditType")}:</strong> {data.audit_type}
        </p>
        <p>
          <strong>{t("print.docs.warehouse")}:</strong> {data.warehouse_name}
        </p>
        <p>
          <strong>{t("print.docs.auditVoucher.auditDate")}:</strong> {data.audit_date}
        </p>
        <p>
          <strong>{t("print.docs.auditVoucher.auditor")}:</strong> {data.auditor_name}
        </p>
        <p>
          <strong>{t("print.docs.auditVoucher.appliedAt")}:</strong> {data.applied_at}
        </p>
      </div>

      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-slate-100">
            <th className="border p-2 text-left">#</th>
            <th className="border p-2 text-left">{t("print.docs.code")}</th>
            <th className="border p-2 text-left">{t("print.product")}</th>
            {data.audit_type === "polywood" ? (
              <th className="border p-2 text-left">{t("print.docs.auditVoucher.sheetCut")}</th>
            ) : null}
            <th className="border p-2 text-right">{t("print.docs.auditVoucher.system")}</th>
            <th className="border p-2 text-right">{t("print.docs.auditVoucher.actual")}</th>
            <th className="border p-2 text-right">{t("print.docs.auditVoucher.variance")}</th>
          </tr>
        </thead>
        <tbody>
          {data.items.map((item, idx) => (
            <tr key={`${item.product_code}-${idx}`}>
              <td className="border p-2">{idx + 1}</td>
              <td className="border p-2 font-mono text-xs">{item.product_code || "-"}</td>
              <td className="border p-2">{item.product_name}</td>
              {data.audit_type === "polywood" ? (
                <td className="border p-2 text-xs">
                  {t("print.docs.auditVoucher.systemShort")}: {item.system_full_sheet_count || 0}×{item.full_sheet_length_m || 4}m |{" "}
                  {(item.system_cut_pieces || []).join(", ") || "-"}
                  <br />
                  {t("print.docs.auditVoucher.actualShort")}: {item.actual_full_sheet_count || 0}×{item.full_sheet_length_m || 4}m |{" "}
                  {(item.actual_cut_pieces || []).join(", ") || "-"}
                </td>
              ) : null}
              <td className="border p-2 text-right">
                {Number(item.system_qty).toFixed(2)} {item.unit}
              </td>
              <td className="border p-2 text-right">
                {Number(item.actual_qty).toFixed(2)} {item.unit}
              </td>
              <td className="border p-2 text-right font-semibold">
                {Number(item.variance_qty).toFixed(2)} {item.unit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-4 text-right text-sm font-bold">
        {t("print.docs.auditVoucher.totalVariance", { qty: totalVariance.toFixed(2) })}
      </div>

      <div className="mt-14 grid grid-cols-3 gap-8 text-sm">
        <div className="border-t pt-2 text-center">{t("print.docs.auditVoucher.warehouseManager")}</div>
        <div className="border-t pt-2 text-center">{t("print.docs.auditVoucher.inspector")}</div>
        <div className="border-t pt-2 text-center">{t("print.docs.auditVoucher.adminApproval")}</div>
      </div>
    </div>
  );
}
