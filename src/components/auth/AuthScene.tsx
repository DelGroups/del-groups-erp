"use client";

import { useState, type InputHTMLAttributes, type ReactNode } from "react";
import { CheckCircle2, TriangleAlert } from "lucide-react";
import { DelErpLogo } from "@/components/brand/DelErpLogo";
import ThemeSwitcher from "@/components/theme/ThemeSwitcher";
import { usePublicCompanyInfo } from "@/hooks/useCompanyProfile";
import { useI18n } from "@/i18n/I18nProvider";
import { LOCALE_LABELS, LOCALES } from "@/i18n/types";
import { PRODUCT_NAME } from "@/lib/brand";
import { LedgerStream } from "./LedgerStream";
import styles from "./AuthScene.module.css";

/** Classes the forms inside the scene use. */
export const authStyles = styles;

/**
 * The page of every form one sees before signing in: sign-in, forgotten password, new password and
 * invitation. One dark scene in both themes, with the form on a glass card.
 */
export function AuthScene({ children }: { children: ReactNode }) {
  const { t } = useI18n();

  return (
    <div className={styles.page}>
      <LedgerStream />
      <header className={styles.intro}>
        <DelErpLogo size={40} tone="dark" />
        <div className={styles.claim}>
          <p className={styles.claimTitle}>{t("auth.claim")}</p>
          <p className={styles.claimText}>{t("auth.claimSub")}</p>
        </div>
      </header>
      <main className={styles.side}>
        <div className={styles.card}>
          <CompanyMark />
          {children}
          <Preferences />
        </div>
      </main>
    </div>
  );
}

/** The logo and name of the company that uses the product (Settings → Company). */
function CompanyMark() {
  const { displayName, logoUrl } = usePublicCompanyInfo();
  const [failed, setFailed] = useState("");
  const logo = logoUrl && logoUrl !== failed ? logoUrl : "";
  const name = displayName === PRODUCT_NAME ? "" : displayName;
  if (!logo && !name) return null;

  return (
    <div className={styles.company}>
      {logo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logo} alt="" className={styles.companyLogo} onError={() => setFailed(logo)} />
      ) : null}
      {name ? <p className={styles.companyName}>{name}</p> : null}
    </div>
  );
}

function Preferences() {
  const { locale, setLocale, t } = useI18n();
  return (
    <div className={styles.preferences}>
      <div className={styles.languages} role="group" aria-label={t("nav.language")}>
        {LOCALES.map((code) => (
          <button
            key={code}
            type="button"
            className={styles.pill}
            aria-pressed={locale === code}
            aria-label={LOCALE_LABELS[code]}
            title={LOCALE_LABELS[code]}
            onClick={() => void setLocale(code)}
          >
            {code.toUpperCase()}
          </button>
        ))}
      </div>
      <div className={styles.theme}>
        <ThemeSwitcher compact />
      </div>
    </div>
  );
}

export function AuthField({ label, hint, ...input }: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={styles.field}>
      {label}
      <input {...input} className={styles.input} />
      {hint ? <span className={styles.fieldHint}>{hint}</span> : null}
    </label>
  );
}

export function AuthAlert({ tone = "error", children }: { tone?: "error" | "success"; children: ReactNode }) {
  const Icon = tone === "error" ? TriangleAlert : CheckCircle2;
  return (
    <div className={styles.alert} data-tone={tone} role={tone === "error" ? "alert" : "status"}>
      <Icon className={styles.alertIcon} aria-hidden />
      <span>{children}</span>
    </div>
  );
}
