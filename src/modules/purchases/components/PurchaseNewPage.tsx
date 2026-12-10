"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import PageLayout from "@/components/layout/PageLayout";
import PurchaseForm from "./PurchaseForm";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { FormLayout } from "@/components/ui/form-layout";
import { fetchPurchaseById, fetchPurchaseFormData } from "../lib/fetchPurchases";
import type { Product, PurchaseRecord, Supplier, Warehouse } from "@/types/database.types";
import { useI18n } from "@/i18n/I18nProvider";

export default function PurchaseNewPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const draftId = searchParams.get("draft");
  const { t } = useI18n();
  const unified = useUiUnified();

  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [initialPurchase, setInitialPurchase] = useState<PurchaseRecord | null>(null);
  const [loading, setLoading] = useState(true);

  const goToList = useCallback(() => router.push("/purchases"), [router]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      const formData = await fetchPurchaseFormData();
      if (!active) return;
      setSuppliers(formData.suppliers);
      setProducts(formData.products);
      setWarehouses(formData.warehouses);

      if (draftId) {
        const draft = await fetchPurchaseById(draftId);
        if (!active) return;
        setInitialPurchase(draft);
      } else {
        setInitialPurchase(null);
      }
      setLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
  }, [draftId]);

  const title = initialPurchase ? t("forms.purchaseEditTitle") : t("forms.purchaseNewTitle");

  const formProps = {
    layoutMode: "page" as const,
    suppliers,
    products,
    warehouses,
    mode: initialPurchase ? ("edit" as const) : ("create" as const),
    initialPurchase,
    draftId,
    onCancel: goToList,
    onSuccess: goToList,
    onDraftSaved: (purchaseId: string) => {
      router.replace(`/purchases/new?draft=${purchaseId}`);
    },
  };

  // UI_UNIFIED: the title once (FORM-6), with the number, the status chip and the buttons beside it.
  if (unified && !loading)
    return (
      <PageLayout>
        <PurchaseForm
          key={initialPurchase?.id || "new"}
          {...formProps}
          renderPage={({ docNo, status, actions }, form) => (
            <FormLayout
              fullWidth
              title={title}
              status={status}
              subtitle={
                <>
                  {t("forms.invoiceNoLabel")}: <span className="font-mono font-semibold">{docNo}</span> · {t("forms.purchaseFormSubtitle")}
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
        title={title}
        subtitle={t("forms.purchaseFormSubtitle")}
        breadcrumbs={[
          { label: t("nav.items.purchases"), href: "/purchases" },
          { label: title },
        ]}
      >
        {loading ? (
          <div className="px-6 py-12 text-center text-sm text-app-muted">{t("common.loading")}</div>
        ) : (
          <PurchaseForm key={initialPurchase?.id || "new"} {...formProps} />
        )}
      </FormLayout>
    </PageLayout>
  );
}
