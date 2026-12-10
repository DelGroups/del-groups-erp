"use client";

import { Combobox, Field } from "@/design-system/components";
import { LookupScope } from "@/components/lookups/LookupScope";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels } from "@/i18n/uiStandardLabels";
import { SYSTEM_CURRENCIES } from "@/lib/currency/rates";

/** The currency of a cash or bank account (CUR-1). `locked`: the account has transactions, so it keeps its currency. */
export function AccountCurrencyField({ value, locked, onChange }: { value: string; locked: boolean; onChange: (currency: string) => void }) {
  const { t, locale } = useI18n();
  return (
    <LookupScope>
      <Field label={t("currency.account.label")} hint={t(locked ? "currency.account.locked" : "currency.account.hint")}>
        {({ id, describedBy }) => (
          <Combobox
            id={id}
            aria-describedby={describedBy}
            value={value}
            onChange={(next) => onChange(next ?? "AZN")}
            options={SYSTEM_CURRENCIES.map((c) => ({ value: c, label: `${c} (${t(`currency.names.${c}`)})` }))}
            labels={comboboxLabels(t)}
            locale={locale}
            clearable={false}
            disabled={locked}
            width="full"
          />
        )}
      </Field>
    </LookupScope>
  );
}
