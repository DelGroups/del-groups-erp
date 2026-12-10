"use client";

import { useEffect, useState } from "react";
import { Field } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import { exchangeRateAction } from "@/lib/actions/currencyRate";
import { fcToAzn, rateFromQuote } from "@/lib/currency/fx";
import { parseQuotedRate, quotedRate, quoteUnits } from "@/lib/currency/rates";
import { formatMoney } from "@/lib/dates/localeDate";
import { bakuToday } from "@/lib/documents/dateChange";

/**
 * The rate of an opening balance in a foreign currency (CUR-2): today's rate, which can be changed, and
 * the balance in AZN under it. The rate is AZN per one unit; it is typed per 100 or 1 000 000 units for
 * small currencies.
 */
export function OpeningRateField({ currency, amount, rate, onRate }: { currency: string; amount: number; rate: number | null; onRate: (rate: number | null) => void }) {
  const { t, locale } = useI18n();
  const [typed, setTyped] = useState<{ currency: string; text: string } | null>(null);
  const text = typed?.currency === currency ? typed.text : rate ? String(quotedRate(currency, rate)) : "";
  useEffect(() => {
    let alive = true;
    void exchangeRateAction(currency, bakuToday()).then((r) => {
      if (alive && r) onRate(rateFromQuote(currency, quotedRate(currency, r)));
    });
    return () => {
      alive = false;
    };
    // Once for every currency; onRate is a new function on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currency]);
  return (
    <Field label={t("currency.rateFor", { units: `${quoteUnits(currency)} ${currency}` })} required={amount > 0} hint={t("currency.account.openingAzn", { amount: formatMoney(fcToAzn(amount, rate), locale) })}>
      {({ id, describedBy }) => (
        <input
          id={id}
          className="ds-input ds-mono w-full tabular-nums"
          inputMode="decimal"
          required={amount > 0}
          value={text}
          aria-describedby={describedBy}
          onChange={(e) => {
            setTyped({ currency, text: e.target.value });
            onRate(parseQuotedRate(currency, e.target.value));
          }}
        />
      )}
    </Field>
  );
}
