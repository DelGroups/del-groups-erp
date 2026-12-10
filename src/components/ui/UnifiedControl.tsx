"use client";

import React, { useEffect, useRef } from "react";
import { Combobox, DateField, DateTimeField } from "@/design-system/components";
import Select from "@/components/ui/select";
import { LookupScope } from "@/components/lookups/LookupScope";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { useI18n } from "@/i18n/I18nProvider";
import { readNativeOptions } from "@/lib/ui/nativeOptions";

interface NativeProps {
  id?: string;
  type?: string;
  value?: string | number | readonly string[];
  disabled?: boolean;
  readOnly?: boolean;
  title?: string;
  required?: boolean;
  min?: string | number;
  max?: string | number;
  children?: React.ReactNode;
  onChange?: (e: never) => void;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: React.AriaAttributes["aria-invalid"];
}

/**
 * UI_UNIFIED: a native date or list field drawn with the design system's DateField (dd.mm.yyyy) or
 * Combobox, like every other field of the screen. Wrap the native element: it stays the one source
 * of the value, the options and what a change does, and it is what shows while UI_UNIFIED is off.
 */
export function UnifiedControl({ className, children }: { className?: string; children: React.ReactElement }) {
  const unified = useUiUnified();
  const props = children.props as NativeProps;
  if (!unified) return children;
  if (children.type === "select" || children.type === Select) return <UnifiedList className={className} native={props} />;
  if (props.type === "date" || props.type === "datetime-local") return <UnifiedDate className={className} native={props} />;
  return children;
}

/** The change the native element would have reported. */
const change = (native: NativeProps, value: string) => (native.onChange as ((e: { target: { value: string }; currentTarget: { value: string } }) => void) | undefined)?.({ target: { value }, currentTarget: { value } });

const common = (native: NativeProps) => ({
  id: native.id,
  disabled: native.disabled || native.readOnly,
  required: native.required,
  "aria-label": native["aria-label"] ?? native.title,
  "aria-describedby": native["aria-describedby"],
});

function UnifiedList({ native, className }: { native: NativeProps; className?: string }) {
  const { t, locale } = useI18n();
  const { options, placeholder, canBeEmpty } = readNativeOptions(native.children);
  const value = native.value === undefined || native.value === "" ? null : String(native.value);
  const labels = comboboxLabels(t);
  return (
    <LookupScope className={["min-w-0", className].filter(Boolean).join(" ")}>
      <Combobox
        {...common(native)}
        value={value}
        onChange={(next) => change(native, next ?? "")}
        options={options}
        labels={placeholder ? { ...labels, placeholder } : labels}
        locale={locale}
        clearable={canBeEmpty && !native.required}
        invalid={native["aria-invalid"] === true}
        width="full"
      />
      {native.required && !native.disabled ? <FormCheck missing={value === null} /> : null}
    </LookupScope>
  );
}

function UnifiedDate({ native, className }: { native: NativeProps; className?: string }) {
  const { t, locale, formatDate } = useI18n();
  const value = native.value ? String(native.value) : null;
  const min = native.min ? String(native.min) : null;
  const max = native.max ? String(native.max) : null;
  // The native field refused dates outside min / max when the form was sent; here it is said under the field.
  const error = value && min && value < min ? t("tradeUi.dateTooEarly", { date: formatDate(min) }) : value && max && value > max ? t("tradeUi.dateTooLate", { date: formatDate(max) }) : null;
  const Control = native.type === "date" ? DateField : DateTimeField;
  return (
    <LookupScope className={["min-w-0", className].filter(Boolean).join(" ")}>
      <Control
        {...common(native)}
        value={value}
        onChange={(next) => change(native, next ?? "")}
        locale={locale}
        labels={dateFieldLabels(t)}
        invalid={native["aria-invalid"] === true || error !== null}
        width="full"
      />
      {error ? (
        <span role="alert" className="mt-1 block text-xs text-[color:var(--ds-danger)]">
          {error}
        </span>
      ) : null}
      {!native.disabled && (native.required || error) ? <FormCheck missing={!!native.required && !value} error={error} /> : null}
    </LookupScope>
  );
}

/** Keeps the form from being sent, as the native field did: the browser checks this hidden input. */
function FormCheck({ missing, error }: { missing: boolean; error?: string | null }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.setCustomValidity(error ?? "");
  }, [error]);
  return (
    <span className="relative block h-0 overflow-hidden">
      <input ref={ref} className="absolute inset-x-0 bottom-0 h-px w-full opacity-0" tabIndex={-1} aria-hidden required value={missing ? "" : "1"} onChange={() => undefined} />
    </span>
  );
}
