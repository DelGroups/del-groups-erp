"use server";

import { cookies } from "next/headers";
import { getServerAuthContext } from "@/lib/supabaseServer";
import { ActionAuthError } from "@/lib/auth/serverActionAuth";
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale } from "@/i18n/types";
import type { Locale } from "@/i18n/types";

export type UpdateLocaleResult =
  | { success: true; locale: Locale }
  | { success: false; error: string };

export async function updateUserLocaleAction(
  locale: string
): Promise<UpdateLocaleResult> {
  try {
    if (!isLocale(locale)) {
      return { success: false, error: "Invalid locale" };
    }

    const { user } = await getServerAuthContext();
    if (!user) {
      return { success: false, error: "Authentication required" };
    }

    // The chosen language lives in the locale cookie only: profiles has no locale column,
    // so the old profile update always failed and returned before the cookie was set.
    const cookieStore = await cookies();
    cookieStore.set(LOCALE_COOKIE, locale, {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
    });

    return { success: true, locale };
  } catch (err) {
    if (err instanceof ActionAuthError) {
      return { success: false, error: err.message };
    }
    return {
      success: false,
      error: err instanceof Error ? err.message : "Locale update failed",
    };
  }
}

export async function setGuestLocaleCookie(locale: string): Promise<void> {
  if (!isLocale(locale)) return;
  const cookieStore = await cookies();
  cookieStore.set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
}

export async function getInitialLocale(): Promise<Locale> {
  const cookieStore = await cookies();
  const fromCookie = cookieStore.get(LOCALE_COOKIE)?.value;
  if (isLocale(fromCookie)) return fromCookie;
  return DEFAULT_LOCALE;
}
