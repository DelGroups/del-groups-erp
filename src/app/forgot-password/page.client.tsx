"use client";

import React, { Suspense, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AuthAlert, AuthField, AuthScene, authStyles } from "@/components/auth/AuthScene";
import { useI18n } from "@/i18n/I18nProvider";
import { supabase } from "@/lib/supabase";
import { authErrorKey } from "@/lib/auth/authErrors";
import { usePublicCompanyInfo } from "@/hooks/useCompanyProfile";

function ForgotPasswordForm() {
  const { t } = useI18n();
  const company = usePublicCompanyInfo();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    setSuccess(false);

    const normalizedEmail = email.trim().toLowerCase();
    const redirectTo = `${window.location.origin}/update-password`;

    const { error: resetError } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
      redirectTo,
    });

    if (resetError) {
      console.error("[forgot-password] resetPasswordForEmail error:", resetError.code ?? resetError.message);
      setError(t(authErrorKey(resetError)));
      setSubmitting(false);
      return;
    }

    setSuccess(true);
    setSubmitting(false);
  };

  return (
    <>
      <div>
        <h1 className={authStyles.title}>{t("auth.forgotPassword")}</h1>
        <p className={authStyles.subtitle}>{t("auth.forgotPasswordSubtitle")}</p>
      </div>
      <form onSubmit={handleSubmit} className={authStyles.form}>
        {error && <AuthAlert>{error}</AuthAlert>}
        {success && <AuthAlert tone="success">{t("auth.resetLinkSent")}</AuthAlert>}
        <AuthField
          label={t("auth.email")}
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={company.emailPlaceholder}
          disabled={success}
        />
        <button type="submit" disabled={submitting || success} className={authStyles.submit}>
          {submitting ? t("auth.sending") : t("auth.sendResetLink")}
        </button>
        <Link href="/login" className={`${authStyles.link} ${authStyles.linkCenter}`}>
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t("auth.backToLogin")}
        </Link>
      </form>
    </>
  );
}

export default function ForgotPasswordPage() {
  const { t } = useI18n();

  return (
    <AuthScene>
      <Suspense fallback={<p className={authStyles.subtitle}>{t("common.loading")}</p>}>
        <ForgotPasswordForm />
      </Suspense>
    </AuthScene>
  );
}
