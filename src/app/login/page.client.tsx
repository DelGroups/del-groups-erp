"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { LogIn } from "lucide-react";
import { AuthAlert, AuthField, AuthScene, authStyles } from "@/components/auth/AuthScene";
import { useI18n } from "@/i18n/I18nProvider";
import { supabase, ensureSupabaseReady, getSupabaseClientInfo } from "@/lib/supabase";
import type { SupabaseConfigIssue } from "@/lib/env";
import { usePublicCompanyInfo } from "@/hooks/useCompanyProfile";
import { useAuth } from "@/components/auth/AuthProvider";
import { authErrorKey, loginErrorParamKey } from "@/lib/auth/authErrors";
import { hasAuthLink, readAuthLink } from "@/lib/auth/authLink";
import { fetchProfileQueryRow } from "@/lib/auth/profile";
import { safeNextPath } from "@/lib/auth/safeNextPath";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useI18n();
  const nextPath = safeNextPath(searchParams.get("next"));
  const { user, ready: authReady } = useAuth();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const company = usePublicCompanyInfo();
  // An i18n key, so the message follows the language switcher on this page.
  const [errorKey, setErrorKey] = useState<string | null>(() => loginErrorParamKey(searchParams.get("error")));
  const error = errorKey ? t(errorKey) : "";
  const [submitting, setSubmitting] = useState(false);
  const [configReady, setConfigReady] = useState(() => getSupabaseClientInfo().isConfigured);
  const [configIssue, setConfigIssue] = useState<SupabaseConfigIssue>(
    () => getSupabaseClientInfo().configIssue
  );

  useEffect(() => {
    void ensureSupabaseReady().then((ready) => {
      setConfigReady(ready);
      setConfigIssue(getSupabaseClientInfo().configIssue);
    });
  }, []);

  // Supabase falls back to the site root (and so here) when it cannot use a link's own page;
  // the token or the error is in the hash, which no server sees.
  useEffect(() => {
    const link = readAuthLink(window.location.href);
    if (!window.location.hash || !hasAuthLink(link)) return;
    const page = link.type === "invite" || link.type === "signup" ? "/auth/set-password" : "/update-password";
    window.location.replace(`${page}${window.location.hash}`);
  }, []);

  // Already signed in. AuthProvider's user has an active profile; a session without one
  // (deactivated, no profile) must stay here, or this page and the app redirect forever.
  useEffect(() => {
    if (authReady && user && !submitting) router.replace(nextPath);
  }, [authReady, user, submitting, nextPath, router]);

  const configError = (() => {
    if (configReady) return "";
    if (configIssue === "bad_url") return t("auth.envBadUrl");
    if (configIssue === "bad_key") return t("auth.envBadKey");
    return t("auth.envNotConfigured");
  })();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorKey(null);

    const ready = await ensureSupabaseReady();
    setConfigReady(ready);
    setConfigIssue(getSupabaseClientInfo().configIssue);

    if (!ready) {
      console.error("[login] Supabase env invalid:", getSupabaseClientInfo());
      // configError is shown
      setSubmitting(false);
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();

    try {
      const { data, error: signInError } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      });

      if (signInError) {
        console.error("[login] signInWithPassword failed:", signInError.code ?? signInError.message);
        setErrorKey(authErrorKey(signInError));
        return;
      }

      if (!data.session || !data.user) {
        console.error("[login] No session returned after sign-in");
        setErrorKey("auth.sessionFailed");
        return;
      }

      const { row, error: profileError } = await fetchProfileQueryRow(supabase, data.user.id);
      if (!row || row.is_active === false) {
        console.error("[login] profile not usable:", profileError ?? "inactive");
        await supabase.auth.signOut({ scope: "local" });
        setErrorKey(
          row ? "auth.accountInactive" : profileError === "Profile not found" ? "auth.noProfile" : "auth.networkError"
        );
        return;
      }

      const {
        data: { session: verifiedSession },
        error: sessionError,
      } = await supabase.auth.getSession();

      if (sessionError || !verifiedSession) {
        console.error("[login] getSession after sign-in failed:", sessionError?.message);
        setErrorKey("auth.sessionStorageFailed");
        return;
      }

      router.replace(nextPath);
      router.refresh();
    } catch (err) {
      console.error("[login] Network/fetch error during signInWithPassword:", err);
      setErrorKey(authErrorKey(err instanceof Error ? err : { message: String(err) }));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div>
        <h1 className={authStyles.title}>{t("auth.welcome")}</h1>
        <p className={authStyles.subtitle}>{t("auth.welcomeSub")}</p>
      </div>
      <form onSubmit={handleSubmit} className={authStyles.form}>
        {configError && !error && <AuthAlert>{configError}</AuthAlert>}
        {error && <AuthAlert>{error}</AuthAlert>}
        <AuthField
          label={t("auth.email")}
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={company.emailPlaceholder}
        />
        <AuthField
          label={t("auth.password")}
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="••••••••"
        />
        <Link href="/forgot-password" className={`${authStyles.link} ${authStyles.linkEnd}`}>
          {t("auth.forgotPassword")}
        </Link>
        <button type="submit" disabled={submitting} className={authStyles.submit}>
          <LogIn className="h-4 w-4" aria-hidden />
          {submitting ? t("auth.signingIn") : t("auth.signIn")}
        </button>
        <p className={authStyles.hint}>{t("auth.noAccount")}</p>
      </form>
    </>
  );
}

export default function LoginPage() {
  const { t } = useI18n();

  return (
    <AuthScene>
      <Suspense fallback={<p className={authStyles.subtitle}>{t("common.loading")}</p>}>
        <LoginForm />
      </Suspense>
    </AuthScene>
  );
}
