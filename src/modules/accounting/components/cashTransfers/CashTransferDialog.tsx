"use client";

import { useEffect, useState } from "react";
import { useMultiCurrency } from "@/components/currency/MultiCurrencyFlag";
import { exchangeRatesAction } from "@/lib/actions/currencyRate";
import { transferAmountIn, transferFx } from "@/lib/currency/fx";
import { accountCurrency } from "@/lib/currency/rates";
import { bakuToday } from "@/lib/documents/dateChange";
import { Button, DateField, Dialog, Field, useToast } from "@/design-system/components";
import { EntityLookup } from "@/components/lookups";
import { useI18n } from "@/i18n/I18nProvider";
import { dateFieldLabels } from "@/i18n/uiStandardLabels";
import { formatMoney } from "@/lib/dates/localeDate";
import { parseTransferMoney, validateTransferForm, type TransferFieldErrors } from "@/lib/finance/cashTransfer";
import { createCashTransferAction } from "../../actions/cashTransfers";

export interface TransferAccountOption {
  id: string;
  name: string;
  /** In the account's currency. */
  balance: number;
  /** CUR-2: AZN when not given. */
  currency?: string;
}

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

/**
 * TR-1: "Köçürmə" — money from one cash / bank account to another. Both accounts with inline quick-create,
 * the source balance under the amount with a live check, an optional bank fee, a date (back-dated allowed,
 * future refused). One idempotency key per opening, so a double click makes one transfer.
 */
export default function CashTransferDialog({
  open,
  onClose,
  onDone,
  accounts,
  defaultFromId,
}: {
  open: boolean;
  onClose: () => void;
  /** Called with the new transfer's id. */
  onDone: (id: string) => void;
  accounts: readonly TransferAccountOption[];
  defaultFromId?: string | null;
}) {
  const { t, locale } = useI18n();
  const { toast } = useToast();
  const g = (key: string, p?: Record<string, string | number>) => t(`cashTransfers.${key}`, p);
  const [today] = useState(() => bakuToday());
  const [key] = useState(newKey);
  // Accounts picked or quick-created in this dialog (the list from the page may still be loading).
  const [picked, setKnown] = useState<TransferAccountOption[]>([]);
  const known = [...picked, ...accounts.filter((a) => !picked.some((p) => p.id === a.id))];
  const [fromId, setFromId] = useState<string | null>(defaultFromId ?? null);
  const [toId, setToId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [fee, setFee] = useState("");
  const [date, setDate] = useState(today);
  // CUR-2: what arrives in another currency; null = not typed, so it follows the day's rates.
  const multiCurrency = useMultiCurrency();
  const [typedIn, setTypedIn] = useState<string | null>(null);
  const [rates, setRates] = useState<Record<string, number>>({});
  const [notes, setNotes] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const from = known.find((a) => a.id === fromId) ?? null;
  const to = known.find((a) => a.id === toId) ?? null;
  const fromCur = from?.currency ?? "AZN";
  const toCur = to?.currency ?? "AZN";
  const foreign = fromCur !== "AZN" || toCur !== "AZN";
  const twoCurrencies = fromCur !== toCur;
  useEffect(() => {
    if (!multiCurrency || !date) return;
    let alive = true;
    void exchangeRatesAction(date).then((r) => {
      if (alive) setRates(r);
    });
    return () => {
      alive = false;
    };
  }, [multiCurrency, date]);
  const sideFrom = { currency: fromCur, rate: rates[fromCur] ?? null };
  const sideTo = { currency: toCur, rate: rates[toCur] ?? null };
  const suggestedIn = transferAmountIn(parseTransferMoney(amount), sideFrom, sideTo);
  const amountIn = typedIn ?? (suggestedIn === null ? "" : suggestedIn.toFixed(2));
  const fx = twoCurrencies && from && to ? transferFx({ ...sideFrom, amount: parseTransferMoney(amount) }, { ...sideTo, amount: parseTransferMoney(amountIn) }) : null;
  const errors: TransferFieldErrors = validateTransferForm({ fromAccountId: fromId, toAccountId: toId, amount, fee, date, amountTo: from && to && twoCurrencies ? amountIn : null }, { sourceBalance: from ? from.balance : null, today });
  // Errors show after the first Save, or live where the user already typed (amount against the balance, same account).
  const shown = (field: keyof TransferFieldErrors) => {
    const live = (field === "amount" && amount !== "") || (field === "to" && !!toId) || (field === "fee" && fee !== "") || (field === "amountTo" && !!typedIn);
    return touched || live ? errors[field] : undefined;
  };
  const remember = (row: Record<string, unknown> | null) => {
    if (!row || typeof row.id !== "string") return;
    const currency = accountCurrency(row);
    const option = { id: row.id, name: String(row.name ?? ""), balance: Number((currency === "AZN" ? row.balance : row.balance_fc) ?? 0) || 0, currency };
    setKnown((prev) => [...prev.filter((a) => a.id !== option.id), option]);
  };

  const submit = async () => {
    setTouched(true);
    setServerError(null);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    const res = await createCashTransferAction({
      fromAccountId: fromId as string,
      toAccountId: toId as string,
      amount: parseTransferMoney(amount),
      fee: parseTransferMoney(fee),
      ...(foreign ? { amountTo: parseTransferMoney(twoCurrencies ? amountIn : amount) } : {}),
      date,
      notes,
      idempotencyKey: key,
    });
    setBusy(false);
    if (!res.success) {
      setServerError(res.error.startsWith("cashTransfers.") ? t(res.error) : res.error);
      return;
    }
    toast(g("saved", { no: res.data.transferNo }), undefined, "success");
    onDone(res.data.id);
  };

  const err = (field: keyof TransferFieldErrors) => {
    const k = shown(field);
    return k ? t(k) : undefined;
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="md"
      title={g("dialogTitle")}
      description={g("dialogDescription")}
      labels={{ close: t("common.close") }}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={busy}>
            {g("submit")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={g("from")} required error={err("from")}>
            {({ id, describedBy, invalid }) => (
              <EntityLookup
                id={id}
                entity="account"
                allowForeign={multiCurrency}
                value={fromId}
                selectedLabel={from?.name}
                required
                invalid={invalid}
                aria-describedby={describedBy}
                onChange={(next, row) => {
                  remember(row as Record<string, unknown> | null);
                  setFromId(next);
                  setTypedIn(null);
                }}
              />
            )}
          </Field>
          <Field label={g("to")} required error={err("to")}>
            {({ id, describedBy, invalid }) => (
              <EntityLookup
                id={id}
                entity="account"
                allowForeign={multiCurrency}
                value={toId}
                selectedLabel={to?.name}
                required
                invalid={invalid}
                aria-describedby={describedBy}
                onChange={(next, row) => {
                  remember(row as Record<string, unknown> | null);
                  setToId(next);
                  setTypedIn(null);
                }}
              />
            )}
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field
            label={foreign ? g("amountOut", { currency: fromCur }) : g("amount")}
            required
            error={err("amount")}
            hint={from ? g("available", { amount: formatMoney(from.balance, locale, { currency: fromCur }) }) : undefined}
          >
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                className="ds-input ds-mono w-full tabular-nums"
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                aria-describedby={describedBy}
                aria-invalid={invalid || undefined}
                onChange={(e) => setAmount(e.target.value)}
              />
            )}
          </Field>
          {twoCurrencies && from && to ? (
            <Field label={g("amountIn", { currency: toCur })} required error={err("amountTo")} hint={suggestedIn === null && parseTransferMoney(amount) > 0 ? g("noDayRate") : g("dayRateHint")}>
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  className="ds-input ds-mono w-full tabular-nums"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={amountIn}
                  aria-describedby={describedBy}
                  aria-invalid={invalid || undefined}
                  onChange={(e) => setTypedIn(e.target.value)}
                />
              )}
            </Field>
          ) : null}
          <Field label={foreign ? `${g("fee")}, ${fromCur}` : g("fee")} error={err("fee")} hint={g("feeHint")}>
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                className="ds-input ds-mono w-full tabular-nums"
                inputMode="decimal"
                placeholder="0.00"
                value={fee}
                aria-describedby={describedBy}
                aria-invalid={invalid || undefined}
                onChange={(e) => setFee(e.target.value)}
              />
            )}
          </Field>
        </div>
        {fx?.quote ? (
          <dl className="ds-stat-strip" aria-live="polite">
            <div>
              <dt>{g("rate")}</dt>
              <dd>{`${fx.quote.units} ${fx.quote.base} = ${formatMoney(fx.quote.value, locale, { currency: fx.quote.other, decimals: 4 })}`}</dd>
            </div>
            {fx.aznIn !== null && fx.aznOut !== null ? (
              <div>
                <dt>{g("valueAzn")}</dt>
                <dd>{`${formatMoney(fx.aznOut, locale, { currency: null })} → ${formatMoney(fx.aznIn, locale)}`}</dd>
              </div>
            ) : null}
            {fx.difference ? (
              <div data-emphasis="">
                <dt>{fx.difference > 0 ? t("paymentDialog.fxGain") : t("paymentDialog.fxLoss")}</dt>
                <dd>{formatMoney(Math.abs(fx.difference), locale)}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        <Field label={g("date")} required error={err("date")}>
          {({ id, describedBy, invalid }) => (
            <DateField id={id} value={date} locale={locale} labels={dateFieldLabels(t)} invalid={invalid} aria-describedby={describedBy} onChange={(v) => setDate(v || "")} />
          )}
        </Field>
        <Field label={g("notes")}>
          {({ id }) => <textarea id={id} className="ds-input w-full" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />}
        </Field>
        {serverError ? (
          <p role="alert" className="ds-text-danger text-[length:var(--ds-text-sm)]">
            {serverError}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
