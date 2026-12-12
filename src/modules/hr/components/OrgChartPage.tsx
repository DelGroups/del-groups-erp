"use client";

import PageLayout from "@/components/layout/PageLayout";
import { LookupScope } from "@/components/lookups";
import { ToastProvider } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";
import OrgChartScreen from "./OrgChartScreen";

/** ORG-1: the organisation chart in the page frame, with lookups and toasts. */
export default function OrgChartPage() {
  const { t } = useI18n();
  return (
    <PageLayout>
      <LookupScope className="flex flex-1 flex-col">
        <ToastProvider closeLabel={t("common.close")}>
          <OrgChartScreen />
        </ToastProvider>
      </LookupScope>
    </PageLayout>
  );
}
