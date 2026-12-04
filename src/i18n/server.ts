/**
 * Translated text for server actions (I18N-1). The request user's language comes from the locale cookie,
 * as in src/lib/limits/messages.ts; Azerbaijani when it is missing. Server only (next/headers).
 */
import { cookies } from "next/headers";
import { getMessages } from "@/i18n/messages";
import { translate } from "@/i18n/translate";
import { LOCALE_COOKIE, resolveLocale, type Locale } from "@/i18n/types";

export type ServerT = (key: string, params?: Record<string, string | number>) => string;

export async function serverLocale(): Promise<Locale> {
  try {
    return resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  } catch {
    return resolveLocale(null);
  }
}

/** t() for the current request: `const t = await serverT(); return { error: t("...") }`. */
export async function serverT(): Promise<ServerT> {
  const messages = getMessages(await serverLocale());
  return (key, params) => translate(messages, key, params);
}
