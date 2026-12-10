"use client";

import { useEffect, useRef, useState } from "react";
import { useMultiCurrency } from "@/components/currency/MultiCurrencyFlag";
import { exchangeRateAction } from "@/lib/actions/currencyRate";
import { fromAzn, linesCurrency, type CurrencyLine } from "@/lib/currency/documentCurrency";
import { BASE_CURRENCY, isSystemCurrency, type SystemCurrency } from "@/lib/currency/rates";

interface DocCurrencyState {
  currency: SystemCurrency;
  /** AZN per one unit; null: no rate is known yet. */
  rate: number | null;
  /** The rate of the currency the line prices are really in (they wait for a rate before converting). */
  pricedAt: number;
  pricedIn: string;
  mixed: boolean;
}

const AZN: DocCurrencyState = { currency: BASE_CURRENCY, rate: 1, pricedAt: 1, pricedIn: BASE_CURRENCY, mixed: false };

function savedState(saved?: { currency?: string | null; exchange_rate?: number | null } | null): DocCurrencyState {
  const currency = saved?.currency;
  if (!isSystemCurrency(currency) || currency === BASE_CURRENCY) return AZN;
  const rate = Number(saved?.exchange_rate) > 0 ? Number(saved?.exchange_rate) : null;
  return { currency, rate, pricedAt: rate ?? 1, pricedIn: currency, mixed: false };
}

/**
 * CUR-4 (MULTI_CURRENCY): the currency and rate of one invoice form. The rate of the document date fills in
 * by itself and can be typed over; another date takes that day's rate. `onReprice` converts the line prices
 * when the currency changes (a new rate alone keeps the prices in the document currency).
 */
export function useDocumentCurrency(
  date: string,
  onReprice?: (factor: number, change: { from: string; to: string }) => void,
  /** CUR-6: the currency and rate a saved document opens with (else `load`). */
  initial?: { currency?: string | null; exchange_rate?: number | null } | null
) {
  const on = useMultiCurrency();
  const [state, setState] = useState<DocCurrencyState>(() => savedState(initial));
  const latest = useRef(state);
  /** The currency and date the current rate is for: a loaded invoice keeps its own rate. */
  const ratedFor = useRef(state.rate && state.currency !== BASE_CURRENCY ? `${state.currency}|${date}` : "");
  const asked = useRef(0);

  const put = (next: DocCurrencyState) => {
    latest.current = next;
    setState(next);
  };
  const settle = (currency: SystemCurrency, rate: number | null) => {
    const prev = latest.current;
    if (rate === null) {
      put({ ...prev, currency, rate: null });
      return;
    }
    // Prices already in this currency stay: only the AZN amounts follow a corrected rate.
    if (prev.pricedIn !== currency) onReprice?.(prev.pricedAt / rate, { from: prev.pricedIn, to: currency });
    put({ currency, rate, pricedAt: rate, pricedIn: currency, mixed: false });
  };

  const setCurrency = async (currency: SystemCurrency) => {
    const call = ++asked.current;
    if (currency === latest.current.currency) return;
    if (currency === BASE_CURRENCY) {
      settle(currency, 1);
      return;
    }
    ratedFor.current = `${currency}|${date}`;
    const rate = await exchangeRateAction(currency, date);
    if (call === asked.current) settle(currency, rate);
  };

  const { currency } = state;
  useEffect(() => {
    if (!on || currency === BASE_CURRENCY || !date) return;
    const key = `${currency}|${date}`;
    if (ratedFor.current === key) return;
    ratedFor.current = key;
    const call = ++asked.current;
    void exchangeRateAction(currency, date).then((rate) => {
      if (rate && call === asked.current) settle(currency, rate);
    });
    // settle reads the latest state through its ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, currency, date]);

  const active = on && !state.mixed && currency !== BASE_CURRENCY;
  return {
    /** The flag: the header has the currency fields and the lines have no currency columns. */
    on: on && !state.mixed,
    /** An old invoice with a currency per line: shown as it was, read only. */
    mixed: on && state.mixed,
    /** The invoice is in a foreign currency. */
    active,
    currency: (active ? currency : BASE_CURRENCY) as SystemCurrency,
    rate: active ? state.rate : 1,
    /** AZN per one unit for the sums; 1 while there is no rate. */
    factor: active ? state.rate || 1 : 1,
    rateMissing: active && !state.rate,
    /** A catalogue price (AZN) as a line price. */
    price: (azn: number) => (active && state.pricedIn !== BASE_CURRENCY ? fromAzn(azn, state.pricedAt) : azn),
    setCurrency: (next: SystemCurrency) => void setCurrency(next),
    setRate: (rate: number) => settle(latest.current.currency, rate),
    /** A saved invoice: the currency and rate its lines have. */
    load: (lines: readonly CurrencyLine[], docDate: string) => {
      asked.current += 1;
      const found = linesCurrency(lines);
      if (found.kind === "mixed") {
        put({ ...AZN, mixed: true });
        return;
      }
      ratedFor.current = `${found.currency}|${docDate}`;
      put({ currency: found.currency, rate: found.rate, pricedAt: found.rate, pricedIn: found.currency, mixed: false });
    },
    /** CUR-6: a saved document without priced lines (or with its rate on its own row). */
    loadDocument: (saved: { currency?: string | null; exchange_rate?: number | null }, docDate: string) => {
      asked.current += 1;
      const next = savedState(saved);
      ratedFor.current = next.rate && next.currency !== BASE_CURRENCY ? `${next.currency}|${docDate}` : "";
      put(next);
    },
    reset: () => {
      asked.current += 1;
      ratedFor.current = "";
      put(AZN);
    },
  };
}

export type DocumentCurrency = ReturnType<typeof useDocumentCurrency>;
