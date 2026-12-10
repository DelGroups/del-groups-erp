"use client";

import { useId, useState } from "react";
import { Combobox } from "@/design-system/components";
import { LookupScope } from "@/components/lookups/LookupScope";
import { formLabelClass } from "@/components/ui/form-field-styles";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels } from "@/i18n/uiStandardLabels";
import { BASE_CURRENCY, SYSTEM_CURRENCIES, parseQuotedRate, quotedRate, quoteUnits, type SystemCurrency } from "@/lib/currency/rates";
import type { DocumentCurrency } from "./useDocumentCurrency";

/**
 * CUR-4: "Valyuta" and, for a foreign currency, "Məzənnə" in an invoice's header: two cells of the header
 * grid. Nothing with MULTI_CURRENCY off; an old invoice with a currency per line shows only a note.
 */
export function DocumentCurrencyFields({ doc, disabled, labelClassName = formLabelClass }: { doc: DocumentCurrency; disabled?: boolean; labelClassName?: string }) {
  const { t, locale } = useI18n();
  const id = useId();

  if (doc.mixed) {
    return (
      <p role="status" className="col-span-full text-xs text-[color:var(--ds-warning)]">
        {t("currency.document.mixed")}
      </p>
    );
  }
  if (!doc.on) return null;

  return (
    <>
      <div className="min-w-0">
        <label htmlFor={`${id}-currency`} className={labelClassName}>
          {t("currency.currency")}
        </label>
        {/* The classic forms have no design scope around them. */}
        <LookupScope>
          <Combobox
            id={`${id}-currency`}
            value={doc.currency}
            disabled={disabled}
            clearable={false}
            onChange={(next) => {
              if (next) doc.setCurrency(next as SystemCurrency);
            }}
            options={SYSTEM_CURRENCIES.map((c) => ({ value: c, label: `${c} · ${t(`currency.names.${c}`)}` }))}
            labels={comboboxLabels(t)}
            locale={locale}
            width="full"
          />
        </LookupScope>
      </div>
      {doc.currency !== BASE_CURRENCY ? (
        <DocumentRateField key={doc.currency} doc={doc} disabled={disabled} labelClassName={labelClassName} />
      ) : null}
    </>
  );
}

/** The rate of a document's currency on its own (CUR-6: of the account an expense is paid from, with `label`). */
export function DocumentRateField({
  doc,
  disabled,
  label,
  labelClassName = formLabelClass,
}: {
  doc: Pick<DocumentCurrency, "currency" | "rate" | "rateMissing" | "setRate">;
  disabled?: boolean;
  label?: string;
  labelClassName?: string;
}) {
  const { t } = useI18n();
  const id = useId();
  /** The rate being typed; null shows the rate. Taken on leaving the field or Enter. */
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const commit = () => {
    if (draft === null) return;
    const rate = parseQuotedRate(doc.currency, draft);
    setDraft(null);
    setInvalid(rate === null);
    if (rate !== null && rate !== doc.rate) doc.setRate(rate);
  };
  const missing = doc.rateMissing || invalid;

  return (
    <div className="min-w-0">
      <label htmlFor={`${id}-rate`} className={labelClassName}>
        {label ?? t("invoice.exchangeRate")} ({t("currency.rateFor", { units: `${quoteUnits(doc.currency)} ${doc.currency}` })})
      </label>
      <LookupScope>
        <input
          id={`${id}-rate`}
          className="ds-input ds-mono w-full tabular-nums"
          inputMode="decimal"
          disabled={disabled}
          value={draft ?? (doc.rate ? String(quotedRate(doc.currency, doc.rate)) : "")}
          aria-invalid={missing || undefined}
          aria-describedby={missing ? `${id}-rate-note` : undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
      </LookupScope>
      {missing ? (
        <span id={`${id}-rate-note`} role="alert" className="mt-1 block text-xs text-[color:var(--ds-danger)]">
          {t(invalid ? "currency.document.rateInvalid" : "currency.document.rateMissing")}
        </span>
      ) : null}
    </div>
  );
}

/** The "in AZN" line under a total in the document currency; nothing for an AZN invoice. */
export function AznEquivalent({ doc, azn, dark = false }: { doc: Pick<DocumentCurrency, "active" | "currency" | "rate">; azn: number; dark?: boolean }) {
  const { t } = useI18n();
  if (!doc.active || !doc.rate) return null;
  return (
    <div className={`flex items-baseline justify-between gap-4 text-xs ${dark ? "text-white/80" : "text-app-muted"}`} data-testid="azn-equivalent">
      <span>{t("currency.document.inAzn", { units: `${quoteUnits(doc.currency)} ${doc.currency}`, rate: quotedRate(doc.currency, doc.rate) })}</span>
      <span className="shrink-0 font-mono tabular-nums">{azn.toFixed(2)} AZN</span>
    </div>
  );
}
