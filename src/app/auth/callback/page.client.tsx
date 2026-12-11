"use client";

import React, { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useI18n } from "@/i18n/I18nProvider";
import { hasAuthLink, readAuthLink } from "@/lib/auth/authLink";

function AuthCallbackContent() {
  const { t } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    // Never establish a session here: the one-time token goes on, unspent, to the page
    // that uses it. `next` comes from the URL, so only the two password pages are accepted.
    const link = readAuthLink(window.location.href);
    const recovery = searchParams.get("next") === "/update-password" || link.type === "recovery";
    const forward = new URL(recovery ? "/update-password" : "/auth/set-password", window.location.origin);
    searchParams.forEach((value, key) => {
      if (key !== "next") forward.searchParams.set(key, value);
    });

    if (hasAuthLink(link)) {
      window.location.replace(`${forward.pathname}${forward.search}${window.location.hash}`);
      return;
    }

    router.replace("/login?error=invalid_invite");
  }, [router, searchParams]);

  return (
    <div className="flex min-h-screen items-center justify-center text-xs text-app-muted">
      {t("auth.checkingInviteLink")}
    </div>
  );
}

export default function AuthCallbackPage() {
  const { t } = useI18n();

  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center text-xs text-app-muted">
          {t("common.loading")}
        </div>
      }
    >
      <AuthCallbackContent />
    </Suspense>
  );
}
