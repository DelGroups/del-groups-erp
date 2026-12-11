"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { getMessages } from "@/i18n/messages";
import { translate, formatDateTime, formatDate } from "@/i18n/translate";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  intlLocale,
  isLocale,
  type Locale,
} from "@/i18n/types";
import { updateUserLocaleAction } from "@/lib/actions/locale";
import { isPublicAuthPath } from "@/lib/auth/publicRoutes";
import { supabase } from "@/lib/supabase";

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => Promise<void>;
  t: (key: string, params?: Record<string, string | number>) => string;
  formatDateTime: (value: string | null | undefined) => string;
  formatDate: (value: string | null | undefined) => string;
  intlTag: string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readCookieLocale(): Locale | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(
    new RegExp(`(?:^|; )${LOCALE_COOKIE}=([^;]*)`)
  );
  const value = match?.[1] ? decodeURIComponent(match[1]) : null;
  return value === "az" || value === "en" || value === "ru" ? value : null;
}

function writeCookieLocale(locale: Locale) {
  document.cookie = `${LOCALE_COOKIE}=${locale};path=/;max-age=${60 * 60 * 24 * 365};samesite=lax`;
}

export default function I18nProvider({ children }: { children: React.ReactNode }) {
  const { ready, user } = useAuth();
  const [locale, setLocaleState] = useState<Locale>(DEFAULT_LOCALE);

  // The language saved on the account (user_metadata.locale), which emails from Supabase also use
  // (docs/email-templates). profiles has no locale column, so profile.locale is always "az".
  const userId = user?.id ?? null;
  const savedLocale = user?.user_metadata?.locale;
  const accountLocale = isLocale(savedLocale) ? savedLocale : null;
  const triedSync = useRef("");

  useEffect(() => {
    if (!ready) return;
    const known = accountLocale ?? readCookieLocale();
    if (!known) return;
    setLocaleState(known);
    if (accountLocale) writeCookieLocale(accountLocale);
  }, [ready, userId, accountLocale]);

  const saveToAccount = useCallback(async (next: Locale) => {
    const { error } = await supabase.auth.updateUser({ data: { locale: next } });
    if (error) console.warn("Locale account update failed:", error.code ?? error.message);
  }, []);

  // An account with no saved language yet gets the one shown, once.
  useEffect(() => {
    if (!ready || !userId || accountLocale || triedSync.current === userId) return;
    if (isPublicAuthPath(window.location.pathname)) return;
    triedSync.current = userId;
    void saveToAccount(readCookieLocale() ?? DEFAULT_LOCALE);
  }, [ready, userId, accountLocale, saveToAccount]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback(
    async (next: Locale) => {
      setLocaleState(next);
      writeCookieLocale(next);

      if (user) {
        const result = await updateUserLocaleAction(next);
        if (!result.success) {
          console.warn("Locale cookie update failed:", result.error);
        }
        await saveToAccount(next);
      }
    },
    [user, saveToAccount]
  );

  const messages = useMemo(() => getMessages(locale), [locale]);
  const intlTag = intlLocale(locale);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: (key, params) => translate(messages, key, params),
      formatDateTime: (value) => formatDateTime(intlTag, value),
      formatDate: (value) => formatDate(intlTag, value),
      intlTag,
    }),
    [locale, setLocale, messages, intlTag]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return ctx;
}
