"use client";

import React, { useCallback } from "react";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { sentenceCase } from "@/lib/ui/sentenceCase";

/** UI_UNIFIED: translated texts in sentence case ("Anbar Siyahısı" → "Anbar siyahısı"); as written while it is off. */
export function useUnifiedText() {
  const { t, locale } = useI18n();
  const unified = useUiUnified();
  return useCallback((key: string, params?: Record<string, string | number>) => (unified ? sentenceCase(t(key, params), locale) : t(key, params)), [unified, t, locale]);
}

/** UI_UNIFIED: labels inside are in normal case (ui-unified.css), without a box of its own in the layout. */
export function UnifiedScope({ children }: { children: React.ReactNode }) {
  return useUiUnified() ? <div className="ds-sentence-case contents">{children}</div> : <>{children}</>;
}
