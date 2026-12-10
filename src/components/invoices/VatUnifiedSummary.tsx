"use client";

import React, { useId, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import Input from "@/components/ui/input";
import { Switch } from "@/design-system/components";
import { parseInvoiceVatRate, type VatUnifiedTotals } from "@/lib/finance/vatUnified";

interface VatUnifiedSummaryProps {
  totals: VatUnifiedTotals;
  companyRate: number;
  /** VAT-U5: the one VAT rate of the invoice (every line carries it). */
  rate: number;
  /** A valid rate typed in the box (0–100, two decimals); the form checks the permission and the reason. */
  onRateChange: (rate: number) => void;
  /** VAT-U5: the prices typed on the lines include VAT (extracted) or not (VAT added on top). */
  priceIncludesVat: boolean;
  onPriceIncludesVatChange: (next: boolean) => void;
  /** The invoice rate is below the company rate. */
  reduced: boolean;
  legalBuyer: boolean;
  reason: string | null;
  locked: boolean;
  onEditReason: () => void;
  dark?: boolean;
  className?: string;
  /** VAT-U2: a purchase invoice uses the supplier wording (input VAT). */
  kind?: "sale" | "purchase";
  /** CUR-4: the currency of `totals`; left out, AZN. */
  currency?: string;
}

const formatRate = (rate: number) => String(Math.round(rate * 100) / 100);

/**
 * VAT-U5: the totals box of a sales or purchase invoice under VAT_UNIFIED — one editable "ƏDV %" (company rate
 * by default), the "prices include VAT" switch (off: VAT on top), then net, VAT and total. The per-line VAT
 * column and the "without VAT" button are gone: a lower rate is typed here (permission + reason, never for a
 * legal-entity buyer on sales).
 */
export default function VatUnifiedSummary({
  totals,
  companyRate,
  rate,
  onRateChange,
  priceIncludesVat,
  onPriceIncludesVatChange,
  reduced,
  legalBuyer,
  reason,
  locked,
  onEditReason,
  dark = false,
  className = "",
  kind = "sale",
  currency,
}: VatUnifiedSummaryProps) {
  const { t } = useI18n();
  const rateId = useId();
  /** The text being typed; null shows the invoice rate. Committed on blur or Enter. */
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const words = kind === "purchase" ? "invoice.vatUnified.purchase" : "invoice.vatUnified";
  const labelClass = dark ? "text-white/80" : "text-[color:var(--gt-text-primary)]";
  const valueClass = dark ? "font-mono tabular-nums text-white" : "font-mono tabular-nums text-[color:var(--gt-text-dark)]";
  const totalClass = dark
    ? "font-mono text-lg font-bold tabular-nums text-[color:var(--ds-success)]"
    : "shrink-0 font-mono text-2xl font-bold tabular-nums text-[color:var(--gt-accent-green)]";
  const noteClass = dark
    ? "text-[length:var(--ds-text-xs)] text-white/70"
    : "text-[length:var(--ds-text-xs)] text-app-muted";

  const commit = () => {
    if (draft === null) return;
    const next = parseInvoiceVatRate(draft);
    setDraft(null);
    if (next === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (next !== rate) onRateChange(next);
  };

  return (
    <div className={`space-y-1.5 text-xs ${className}`} data-testid="vat-unified-summary">
      <div className={`flex items-center justify-between gap-4 ${labelClass}`}>
        <label htmlFor={rateId}>{t("invoice.vatUnified.rateLabel")}</label>
        <Input
          id={rateId}
          inputMode="decimal"
          value={draft ?? formatRate(rate)}
          disabled={locked}
          error={invalid}
          aria-describedby={invalid ? `${rateId}-err` : undefined}
          onFocus={(e) => {
            setDraft(formatRate(rate));
            e.currentTarget.select();
          }}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              setDraft(null);
              setInvalid(false);
              e.currentTarget.blur();
            }
          }}
          className="h-8 w-20 text-right font-mono tabular-nums"
          data-testid="vat-unified-rate"
        />
      </div>
      {invalid ? (
        <p id={`${rateId}-err`} role="alert" className={dark ? noteClass : "text-[length:var(--ds-text-xs)] text-[color:var(--ds-danger)]"}>
          {t("invoice.vatUnified.rateInvalid")}
        </p>
      ) : null}
      <div className={dark ? "[&_.ds-switch-description]:text-white/70 [&_.ds-switch-label]:text-white" : ""}>
        <Switch
          checked={priceIncludesVat}
          onCheckedChange={onPriceIncludesVatChange}
          label={t("invoice.vatUnified.pricesInclude")}
          description={t(`${words}.${priceIncludesVat ? "included" : "excluded"}`)}
          disabled={locked}
        />
      </div>
      <div className={`flex justify-between gap-4 ${labelClass}`}>
        <span>{t("invoice.vatUnified.net")}</span>
        <span className={valueClass}>{totals.net_total.toFixed(2)}</span>
      </div>
      <div className={`flex justify-between gap-4 ${labelClass}`}>
        <span>{t("invoice.vatUnified.vat", { rate: formatRate(rate) })}</span>
        <span className={valueClass}>{totals.vat_total.toFixed(2)}</span>
      </div>
      <div className={`flex items-baseline justify-between gap-4 border-t pt-2 ${dark ? "border-white/20" : "border-[color:var(--gt-border-color)]"}`}>
        <span className={dark ? "text-sm font-bold text-white" : "text-base font-bold text-[color:var(--gt-text-dark)]"}>
          {t("invoice.vatUnified.total")}
        </span>
        <span className={totalClass}>
          {totals.total.toFixed(2)} {currency ?? t("common.currency")}
        </span>
      </div>
      {legalBuyer && companyRate > 0 ? <p className={noteClass}>{t("invoice.vatUnified.legalAlways", { rate: formatRate(companyRate) })}</p> : null}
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
    </div>
  );
}
