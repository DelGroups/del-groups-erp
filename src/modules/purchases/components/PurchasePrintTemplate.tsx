"use client";

import { AznEquivalent } from "@/components/invoices/DocumentCurrencyFields";
import { documentCurrency, documentTotalFc, totalFromAzn } from "@/lib/currency/documentCurrency";
import { unitPriceText } from "@/lib/finance/unitPrice";
import React from "react";
import type { SystemCurrency } from "@/lib/currency/rates";
import type { PurchaseRecord } from "@/types/database.types";
import { useI18n } from "@/i18n/I18nProvider";
import { useCompanyProfile } from "@/hooks/useCompanyProfile";
import { useVatUnifiedOn } from "@/components/invoices/VatUnifiedFlag";

interface PurchasePrintTemplateProps {
  purchase: PurchaseRecord;
  companyName?: string;
}

export default function PurchasePrintTemplate({
  purchase,
  companyName: companyNameProp,
}: PurchasePrintTemplateProps) {
  const fallbackCompanyName = useCompanyProfile().displayName;
  const companyName = companyNameProp || fallbackCompanyName;
  const { t } = useI18n();
  // VAT-U3 (VAT_UNIFIED): net / input VAT / total, and why VAT is lower when it is.
  const vatUnified = useVatUnifiedOn();
  // CUR-4: a foreign-currency purchase prints in its currency, with the AZN total under it.
  const doc = documentCurrency(purchase);
  const fc = (azn: number) => (doc.foreign ? totalFromAzn(azn, doc.rate) : azn);
  const currency = doc.foreign ? doc.currency : t("common.currency");
  const total = documentTotalFc(purchase, purchase.total_amount) ?? purchase.total_amount;
  const vat = fc(Number(purchase.vat_amount) || 0);
  const vatRate = Number(purchase.vat_rate) || 0;

  return (
    <div className="mx-auto w-[210mm] bg-white p-8 font-sans text-black">
      <div className="mb-6 flex items-start justify-between border-b-2 border-slate-800 pb-4">
        <div>
          <h1 className="text-xl font-bold">{companyName}</h1>
          <p className="text-sm text-gray-500">{t("print.purchaseInvoice")}</p>
        </div>
        <div className="text-right text-sm">
          <p>
            <strong>{t("print.invoiceNo")}:</strong> {purchase.invoice_number}
          </p>
          <p>
            <strong>{t("common.date")}:</strong>{" "}
            {purchase.doc_date || purchase.created_at?.slice(0, 10) || "-"}
          </p>
        </div>
      </div>
      <div className="mb-6 grid grid-cols-2 gap-4 rounded-lg border bg-slate-50 p-4 text-sm">
        <div>
          <p className="text-xs uppercase text-slate-500">{t("purchases.supplier")}</p>
          <p className="font-bold">{purchase.supplier_name || "-"}</p>
        </div>
        <div>
          <p className="text-xs uppercase text-slate-500">{t("purchases.warehouse")}</p>
          <p className="font-bold">{purchase.warehouse_name || "-"}</p>
        </div>
        {vatUnified && purchase.contract_ref ? (
          <div data-testid="purchase-print-contract">
            <p className="text-xs uppercase">{t("print.contract")}</p>
            <p className="font-bold">{purchase.contract_ref}</p>
          </div>
        ) : null}
      </div>
      <table className="mb-6 w-full border-collapse text-sm">
        <thead>
          <tr className="bg-slate-100">
            <th className="border p-2 text-left">{t("print.rowNo")}</th>
            <th className="border p-2 text-left">{t("print.product")}</th>
            <th className="border p-2 text-right">{t("print.quantity")}</th>
            <th className="border p-2 text-right">{t("print.price")}</th>
            <th className="border p-2 text-right">{t("print.lineTotal")}</th>
          </tr>
        </thead>
        <tbody>
          {purchase.items.map((item, idx) => (
            <tr key={item.id || idx}>
              <td className="border p-2">{idx + 1}</td>
              <td className="border p-2">{item.product_name}</td>
              <td className="border p-2 text-right">
                {item.quantity} {item.unit}
              </td>
              <td className="border p-2 text-right">{unitPriceText(item.unit_price)}</td>
              <td className="border p-2 text-right">{item.total.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="space-y-1 text-right text-sm font-bold">
        {vatUnified ? (
          <>
            <p>
              {t("print.totals.net")}: {(total - vat).toFixed(2)} {currency}
            </p>
            <p>
              {vat > 0 && vatRate > 0 ? t("print.totals.vatRate", { rate: vatRate }) : t("print.totals.vatPlain")}:{" "}
              {vat.toFixed(2)} {currency}
            </p>
          </>
        ) : null}
        <p>{t("print.total")}: {total.toFixed(2)} {currency}</p>
        <AznEquivalent doc={{ active: doc.foreign, currency: doc.currency as SystemCurrency, rate: doc.rate }} azn={purchase.total_amount} />
        <p>{t("print.paid")}: {fc(purchase.paid_amount).toFixed(2)} {currency}</p>
        <p>{t("print.remainingDebt")}: {(doc.foreign && !purchase.paid_amount ? total : fc(purchase.debt_amount)).toFixed(2)} {currency}</p>
      </div>
      {vatUnified && purchase.vat_override_reason ? (
        <p className="mt-3 text-sm" data-testid="purchase-print-vat-reason">
          {t("invoice.vatUnified.purchase.reasonShown", { reason: purchase.vat_override_reason })}
        </p>
      ) : null}
    </div>
  );
}
