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
  expired: "auth.inviteExpired",
  other_browser: "auth.linkOtherBrowser",
  network: "auth.linkNetwork",
  invalid: "auth.invalidInviteLinkBody",
};

export default function SetPasswordPage() {
  const { t } = useI18n();
  const [checkingSession, setCheckingSession] = useState(true);
  const [problem, setProblem] = useState<AuthLinkProblem | null>(null);
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;

    void (async () => {
      const { session, problem: linkProblem } = await openLinkFromUrl();
      if (!active) return;

      setProblem(linkProblem);
      setEmail(session?.user.email ?? "");
      if (session?.user.user_metadata?.full_name) {
        setFullName(String(session.user.user_metadata.full_name));
      }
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
      setError(t("auth.sessionNotFoundInvite"));
      setSubmitting(false);
      return;
    }

    const trimmedName = fullName.trim();
    const { data, error: updateError } = await supabase.auth.updateUser({
      password,
      ...(trimmedName ? { data: { full_name: trimmedName } } : {}),
    });

    if (updateError) {
      setError(t(authErrorKey(updateError)));
      setSubmitting(false);
      return;
    }

    if (data.user && trimmedName) {
      const { error: profileError } = await supabase
        .from("profiles")
        .update({ full_name: trimmedName, updated_at: new Date().toISOString() })
        .eq("id", data.user.id);

      if (profileError) {
        console.warn("Profile update failed:", profileError.message);
      }
    }

    // A full page load: nothing of the previous user's session stays in memory.
    finishAuthLink();
    window.location.replace("/");
  };

  if (checkingSession) {
    return (
      <AuthScene>
        <p className={authStyles.subtitle} role="status">
          {t("auth.checkingInviteLink")}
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
        <Link href="/login" className={authStyles.submit}>
          {t("auth.loginPage")}
        </Link>
      </AuthScene>
    );
  }

  return (
    <AuthScene>
      <div>
        <h1 className={authStyles.title}>{t("auth.setPasswordTitle")}</h1>
        <p className={authStyles.subtitle}>{t("auth.setPasswordSubtitle")}</p>
      </div>
      <form onSubmit={handleSubmit} className={authStyles.form}>
        {error && <AuthAlert>{error}</AuthAlert>}
        <AuthField label={t("auth.email")} type="email" value={email} readOnly disabled hint={t("auth.emailHint")} />
        <AuthField
          label={t("auth.fullName")}
          type="text"
          autoComplete="name"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          placeholder={t("auth.fullName")}
        />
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
          {submitting ? t("auth.saving") : t("auth.setPasswordAndContinue")}
        </button>
      </form>
    </AuthScene>
  );
}
