"use client";

import { useRouter, useSearchParams } from "next/navigation";
import PageLayout from "@/components/layout/PageLayout";
import UniversalInvoiceForm from "./InvoiceForm";
import { FormLayout } from "@/components/ui/form-layout";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { useI18n } from "@/i18n/I18nProvider";
import type { SaleSavedHook } from "../lib/submitSale";

/** New sale screen. `afterSaleSaved` comes from the route file (commissions, when enabled). */
export default function SaleNewPage({ afterSaleSaved }: { afterSaleSaved?: SaleSavedHook }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const draftId = searchParams.get("draft");
  // From a list's "Edit" on a posted invoice (admins, fix F1).
  const amendOnOpen = searchParams.get("amend") === "1";
  const { t } = useI18n();
  const unified = useUiUnified();
  const goToList = () => router.push("/sales");

  const formProps = {
    isOpen: true,
    layoutMode: "page" as const,
    draftId,
    amendOnOpen,
    defaultType: "sale" as const,
    afterSaleSaved,
    onClose: goToList,
    onSuccess: goToList,
    onDraftSaved: (saleId: string) => router.replace(`/sales/new?draft=${saleId}`),
  };

  // UI_UNIFIED: the title once (FORM-6), with the number, the status chip and the buttons beside it.
  if (unified)
    return (
      <PageLayout>
        <UniversalInvoiceForm
          {...formProps}
          renderPage={({ title, docNo, status, actions }, form) => (
            <FormLayout
              fullWidth
              title={title}
              status={status}
              subtitle={
                <>
                  {t("invoice.docNoLabel")}: <span className="font-mono font-semibold">{docNo}</span> · {t("invoice.newSaleSubtitle")}
                </>
              }
              actions={actions}
            >
              {form}
            </FormLayout>
          )}
        />
      </PageLayout>
    );

  return (
    <PageLayout>
      <FormLayout
        fullWidth
        title={t("invoice.newSaleTitle")}
        subtitle={t("invoice.newSaleSubtitle")}
        breadcrumbs={[
          { label: t("nav.items.sales"), href: "/sales" },
          { label: t("invoice.newSaleTitle") },
        ]}
      >
        <UniversalInvoiceForm {...formProps} />
      </FormLayout>
    </PageLayout>
  );
}
