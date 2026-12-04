/**
 * Translated text for browser code outside React (I18N-1): helpers such as submitSale return messages that
 * the form shows. The language comes from the locale cookie that I18nProvider writes; Azerbaijani when it is
 * missing (and on the server, where there is no document).
 */
import { getMessages } from "@/i18n/messages";
import { translate } from "@/i18n/translate";
import { LOCALE_COOKIE, resolveLocale, type Locale } from "@/i18n/types";

export function browserLocale(): Locale {
  if (typeof document === "undefined") return resolveLocale(null);
  const match = document.cookie.match(new RegExp(`(?:^|; )${LOCALE_COOKIE}=([^;]*)`));
  return resolveLocale(match ? decodeURIComponent(match[1]) : null);
}

export function clientT(key: string, params?: Record<string, string | number>): string {
  return translate(getMessages(browserLocale()), key, params);
}
