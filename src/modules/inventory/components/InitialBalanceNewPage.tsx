"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import PageLayout from "@/components/layout/PageLayout";
import { FormLayout } from "@/components/ui/form-layout";
import InitialBalanceForm from "./InitialBalanceForm";
import { fetchInitialBalanceByIdAction } from "../actions/initialBalance";
import { fetchProductsCatalog } from "@/lib/products/api";
import type { InitialBalanceDocument, InitialBalanceEntryType } from "../lib/initialBalanceTypes";
import type { Product, Warehouse } from "@/types/database.types";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { useI18n } from "@/i18n/I18nProvider";

export default function InitialBalanceNewPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const draftId = searchParams.get("draft");
  const typeParam = searchParams.get("type");
  const defaultEntryType: InitialBalanceEntryType = typeParam === "receipt" ? "receipt" : "opening_balance";
  const { t } = useI18n();
  const unified = useUiUnified();

  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [initialDocument, setInitialDocument] = useState<InitialBalanceDocument | null>(null);
  const [loading, setLoading] = useState(true);

  const goToList = useCallback(() => router.push("/warehouse/initial-balance"), [router]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      const catalog = await fetchProductsCatalog();
      if (!active) return;
      setProducts(catalog.products);
      setWarehouses(catalog.warehouses);

      if (draftId) {
        const result = await fetchInitialBalanceByIdAction(draftId);
        if (!active) return;
        setInitialDocument(result.success ? result.data || null : null);
      } else {
        setInitialDocument(null);
      }
      setLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
  }, [draftId]);

  const title =
    initialDocument?.document_number
      ? `${t("initialBalance.formTitle")} — ${initialDocument.document_number}`
      : t("initialBalance.newDocument");

  const formProps = { products, warehouses, initialDocument, defaultEntryType, onSuccess: () => void goToList() };

  if (unified && !loading)
    return (
      <PageLayout>
        <InitialBalanceForm
          {...formProps}
          onCancel={goToList}
          renderPage={({ docNo, status, actions }, form) => (
            <FormLayout
              fullWidth
              title={initialDocument ? t("initialBalance.formTitle") : t("initialBalance.newDocument")}
              status={status}
              subtitle={
                <>
                  {t("initialBalance.docNo")}: <span className="font-mono font-semibold">{docNo}</span> · {t("initialBalance.formDescription")}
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
        title={title}
        subtitle={t("initialBalance.formDescription")}
        breadcrumbs={[
          { label: t("nav.items.initialBalances"), href: "/warehouse/initial-balance" },
          { label: title },
        ]}
      >
        {loading ? (
          <div className="p-12 text-center text-sm text-app-muted">{t("common.loading")}</div>
        ) : (
          <InitialBalanceForm {...formProps} />
        )}
      </FormLayout>
    </PageLayout>
  );
}
