"use client";

import { useUiUnified } from "@/components/shell/NewUiProvider";
import { useI18n } from "@/i18n/I18nProvider";
import { sentenceCase } from "@/lib/ui/sentenceCase";

/** UI_UNIFIED: the labels of a list's figures in sentence case. */
export function useSentenceLabels() {
  const { locale } = useI18n();
  const unified = useUiUnified();
  return <T extends { label: string }>(items: T[]): T[] => (unified ? items.map((item) => ({ ...item, label: sentenceCase(item.label, locale) })) : items);
}
