"use client";

import { useCallback } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { deliNameKey } from "@/lib/assistant/ui/deliName";
import { useAssistantUi } from "./AssistantProvider";

/** t() of the assistant's screens: with ASSISTANT_DELI its name is Deli (DELI-2). */
export function useAssistantT(): ReturnType<typeof useI18n>["t"] {
  const { t } = useI18n();
  const { deli } = useAssistantUi();
  return useCallback((key, params) => t(deliNameKey(key, deli), params), [t, deli]);
}
