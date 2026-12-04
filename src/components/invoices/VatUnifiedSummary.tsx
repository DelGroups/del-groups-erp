"use client";

import React from "react";
import { useI18n } from "@/i18n/I18nProvider";
import Button from "@/components/ui/button";
import type { VatUnifiedTotals } from "@/lib/finance/vatUnified";

interface VatUnifiedSummaryProps {
  totals: VatUnifiedTotals;
  companyRate: number;
  /** Prices are entered with VAT included (company default). */
  priceIncludesVat?: boolean;
  /** Some product line carries less VAT than the company rate. */
  reduced: boolean;
  /** Every product line is at 0. */
  allZero: boolean;
  legalBuyer: boolean;
  canChangeVat: boolean;
  reason: string | null;
  locked: boolean;
  onRemoveVat: () => void;
  onRestoreVat: () => void;
  onEditReason: () => void;
  dark?: boolean;
  className?: string;
  /** VAT-U2: a purchase invoice uses the supplier wording (input VAT). */
  kind?: "sale" | "purchase";
}

/**
 * VAT-U1: the totals of a sales invoice with VAT inside the price — net, VAT, total — and the "without VAT"
 * shortcut (can_change_vat, with a reason; never for a legal-entity buyer). Replaces the official/unofficial
 * switch, the VAT 0% / 18% box and OfficialTotalsBreakdown while VAT_UNIFIED is on.
 */
export default function VatUnifiedSummary({
  totals,
  companyRate,
  priceIncludesVat = true,
  reduced,
  allZero,
  legalBuyer,
  canChangeVat,
  reason,
  locked,
  onRemoveVat,
  onRestoreVat,
  onEditReason,
  dark = false,
  className = "",
  kind = "sale",
}: VatUnifiedSummaryProps) {
  const { t } = useI18n();
  const words = kind === "purchase" ? "invoice.vatUnified.purchase" : "invoice.vatUnified";
  const labelClass = dark ? "text-white/80" : "text-[color:var(--gt-text-primary)]";
  const valueClass = dark ? "font-mono tabular-nums text-white" : "font-mono tabular-nums text-[color:var(--gt-text-dark)]";
  const totalClass = dark
    ? "font-mono text-lg font-bold tabular-nums text-[color:var(--ds-success)]"
    : "shrink-0 font-mono text-2xl font-bold tabular-nums text-[color:var(--gt-accent-green)]";
  const noteClass = dark
    ? "text-[length:var(--ds-text-xs)] text-white/70"
    : "text-[length:var(--ds-text-xs)] text-app-muted";
  const vatRateShown = totals.vat_total > 0 ? totals.top_rate || companyRate : 0;
  const canRemove = !locked && canChangeVat && !legalBuyer && companyRate > 0 && !allZero;
  const canRestore = !locked && reduced && companyRate > 0;

  return (
    <div className={`space-y-1.5 text-xs ${className}`} data-testid="vat-unified-summary">
      <div className={`flex justify-between gap-4 ${labelClass}`}>
        <span>{t("invoice.vatUnified.net")}</span>
        <span className={valueClass}>{totals.net_total.toFixed(2)}</span>
      </div>
      <div className={`flex justify-between gap-4 ${labelClass}`}>
        <span>{t("invoice.vatUnified.vat", { rate: vatRateShown })}</span>
        <span className={valueClass}>{totals.vat_total.toFixed(2)}</span>
      </div>
      <div className={`flex items-baseline justify-between gap-4 border-t pt-2 ${dark ? "border-white/20" : "border-[color:var(--gt-border-color)]"}`}>
        <span className={dark ? "text-sm font-bold text-white" : "text-base font-bold text-[color:var(--gt-text-dark)]"}>
          {t("invoice.vatUnified.total")}
        </span>
        <span className={totalClass}>
          {totals.total.toFixed(2)} {t("common.currency")}
        </span>
      </div>
      <p className={noteClass}>{t(`${words}.${priceIncludesVat ? "included" : "excluded"}`)}</p>
      {legalBuyer && companyRate > 0 ? <p className={noteClass}>{t("invoice.vatUnified.legalAlways")}</p> : null}
      {reduced && reason ? (
        <p className={noteClass}>
          {t(`${words}.reasonShown`, { reason })}{" "}
          {!locked ? (
            <button type="button" className="underline" onClick={onEditReason}>
              {t("invoice.vatUnified.reasonEdit")}
            </button>
          ) : null}
        </p>
      ) : null}
      {canRemove || canRestore ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {canRemove ? (
            <Button appearance="outline" color="secondary" size="sm" onClick={onRemoveVat}>
              {t("invoice.vatUnified.removeVat")}
            </Button>
          ) : null}
          {canRestore ? (
            <Button appearance="outline" color="secondary" size="sm" onClick={onRestoreVat}>
              {t("invoice.vatUnified.restoreVat", { rate: companyRate })}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
