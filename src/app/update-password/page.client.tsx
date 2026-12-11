"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { AuthAlert, AuthField, AuthScene, authStyles } from "@/components/auth/AuthScene";
import { useI18n } from "@/i18n/I18nProvider";
import { supabase } from "@/lib/supabase";
import { authErrorKey } from "@/lib/auth/authErrors";
import type { AuthLinkProblem } from "@/lib/auth/authLink";
import { finishAuthLink, openLinkFromUrl } from "@/lib/auth/inviteSession";

const PROBLEM_KEYS: Record<AuthLinkProblem, string> = {
  missing: "auth.linkMissing",
  expired: "auth.linkExpired",
  other_browser: "auth.linkOtherBrowser",
  network: "auth.linkNetwork",
  invalid: "auth.invalidResetLinkBody",
};

export default function UpdatePasswordPage() {
  const { t } = useI18n();
  const [checkingSession, setCheckingSession] = useState(true);
  const [problem, setProblem] = useState<AuthLinkProblem | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;

    void (async () => {
      const link = await openLinkFromUrl();
      if (!active) return;

      setProblem(link.problem);
      setEmail(link.session?.user.email ?? "");
      setCheckingSession(false);
    })();

    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) {
      setError(t("auth.passwordMinLength"));
      return;
    }
    if (password !== confirmPassword) {
      setError(t("auth.passwordsMismatch"));
      return;
    }

    setSubmitting(true);
    setError("");

    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session) {
      setError(t("auth.sessionNotFoundReset"));
      setSubmitting(false);
      return;
    }

    const { error: updateError } = await supabase.auth.updateUser({ password });

    if (updateError) {
      console.error("[update-password] updateUser error:", updateError.code ?? updateError.message);
      setError(t(authErrorKey(updateError)));
      setSubmitting(false);
      return;
    }

    // A full page load: nothing of the previous user's session stays in memory.
    finishAuthLink();
    window.location.replace("/");
  };

  if (checkingSession) {
    return (
      <AuthScene>
        <p className={authStyles.subtitle} role="status">
          {t("auth.checkingResetLink")}
        </p>
      </AuthScene>
    );
  }

  if (problem) {
    return (
      <AuthScene>
        <div>
          <h1 className={authStyles.title}>{t("auth.invalidLinkTitle")}</h1>
          <p className={authStyles.subtitle}>{t(PROBLEM_KEYS[problem])}</p>
        </div>
        <Link href="/forgot-password" className={authStyles.submit}>
          {t("auth.requestNewLink")}
        </Link>
      </AuthScene>
    );
  }

  return (
    <AuthScene>
      <div>
        <h1 className={authStyles.title}>{t("auth.updatePasswordTitle")}</h1>
        <p className={authStyles.subtitle}>{t("auth.updatePasswordSubtitle")}</p>
      </div>
      <form onSubmit={handleSubmit} className={authStyles.form}>
        {error && <AuthAlert>{error}</AuthAlert>}
        <AuthField label={t("auth.email")} type="email" value={email} readOnly disabled />
        <AuthField
          label={t("auth.newPassword")}
          type="password"
          required
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <AuthField
          label={t("auth.passwordRepeat")}
          type="password"
          required
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
        />
        <button type="submit" disabled={submitting} className={authStyles.submit}>
          <CheckCircle2 className="h-4 w-4" aria-hidden />
          {submitting ? t("auth.saving") : t("auth.updatePasswordAndContinue")}
        </button>
      </form>
    </AuthScene>
  );
}
