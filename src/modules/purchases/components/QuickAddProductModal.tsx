"use client";

import React, { useEffect, useState } from "react";
import { Save, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { parseFieldNumber } from "@/lib/forms/numericField";
import { buildProductInsert, createProduct } from "@/lib/products/api";
import { isBarcodeModuleEnabled } from "@/lib/features/barcodeModule";
import { generateProductBarcode } from "@/lib/products/generateBarcode";
import type { Category, Product } from "@/types/database.types";
import ToastMessage from "@/components/ui/ToastMessage";
import { useToast } from "@/hooks/useToast";
import { useI18n } from "@/i18n/I18nProvider";
import { DuplicateCandidatesPanel, useDuplicateCandidates } from "@/components/duplicates/DuplicateWarning";
import type { DuplicateCandidate } from "@/lib/duplicates/duplicateCandidates";

const UNITS = ["Ədəd", "Kq", "Litr", "Metr", "Qutu"];

interface QuickAddProductModalProps {
  onClose: () => void;
  onCreated: (product: Product) => void;
}

export default function QuickAddProductModal({
  onClose,
  onCreated,
}: QuickAddProductModalProps) {
  const [categories, setCategories] = useState<Category[]>([]);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState("Ümumi");
  const [subcategory, setSubcategory] = useState("");
  const [unit, setUnit] = useState("Ədəd");
  const [buyPrice, setBuyPrice] = useState("");
  const [sellPrice, setSellPrice] = useState("");
  const barcodeModuleEnabled = isBarcodeModuleEnabled();
  const [barcode, setBarcode] = useState(() =>
    barcodeModuleEnabled ? generateProductBarcode() : ""
  );
  const [extraInfo, setExtraInfo] = useState("");
  const [saving, setSaving] = useState(false);
  const { message: toastMessage, variant: toastVariant, showError } = useToast();
  const { t } = useI18n();
  // DUP-1 (DUPLICATE_WARNING): products that look like this one; "Use this one" puts the existing one on the line.
  const duplicateCheck = useDuplicateCandidates("product", { name });
  const [usingId, setUsingId] = useState<string | null>(null);
  const takeExisting = async (candidate: DuplicateCandidate) => {
    setUsingId(candidate.id);
    const { data } = await supabase.from("products").select("*").eq("id", candidate.id).maybeSingle();
    setUsingId(null);
    if (!data) {
      showError(t("duplicates.useFailed"));
      return;
    }
    onCreated(data as Product);
    onClose();
  };

  useEffect(() => {
    void supabase
      .from("categories")
      .select("*")
      .order("name")
      .then(({ data }) => {
        const rows = (data as Category[]) || [];
        setCategories(rows);
        if (rows[0]?.name) setCategory(rows[0].name);
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      showError(t("purchases.quickProduct.nameRequired"));
      return;
    }

    const payload = buildProductInsert({
      code,
      name,
      category: category || "Ümumi",
      subcategory: subcategory || null,
      unit,
      buy_price: parseFieldNumber(buyPrice, 0),
      sell_price: parseFieldNumber(sellPrice, 0),
      stock: 0,
      min_stock: 0,
      barcode: barcode || null,
      extra_info: extraInfo || null,
    });

    setSaving(true);
    const result = await createProduct(payload);
    setSaving(false);

    if (!result.ok || !result.product) {
      showError(t("common.errorPrefix") + (result.error || t("purchases.quickProduct.createFailed")));
      return;
    }

    onCreated(result.product);
    onClose();
  };

  return (
    <>
    <div className="fixed inset-0 z-[var(--ds-z-modal-nested)] flex items-center justify-center app-scrim p-4">
      <div className="app-modal max-h-[90vh] w-full max-w-lg overflow-y-auto">
        <div className="flex items-center justify-between border-b border-app px-5 py-4">
          <h3 className="text-sm font-bold text-app">{t("purchases.quickProduct.title")}</h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-app-muted hover:bg-app-card-hover">
            <X className="h-5 w-5" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4 p-5 text-xs md:grid-cols-2">
          <label className="block font-semibold text-app">
            {t("common.code")}
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={t("purchases.quickProduct.automatic")}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
            />
          </label>
          <label className="block font-semibold text-app">
            {t("purchases.quickProduct.name")}
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
            />
          </label>
          <label className="block font-semibold text-app">
            {t("common.category")}
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="app-input mt-1 text-sm"
            >
              {categories.length === 0 ? (
                <option value="Ümumi">Ümumi</option>
              ) : (
                categories.map((c) => (
                  <option key={c.id} value={c.name}>
                    {c.name}
                  </option>
                ))
              )}
            </select>
          </label>
          <label className="block font-semibold text-app">
            {t("purchases.quickProduct.subcategory")}
            <input
              value={subcategory}
              onChange={(e) => setSubcategory(e.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
            />
          </label>
          <label className="block font-semibold text-app">
            {t("purchases.quickProduct.unit")}
            <select
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className="app-input mt-1 text-sm"
            >
              {UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </label>
          {barcodeModuleEnabled ? (
            <label className="block font-semibold text-app">
              {t("purchases.quickProduct.barcode")}
              <div className="mt-1 flex gap-2">
                <input
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.preventDefault();
                  }}
                  placeholder={t("purchases.quickProduct.barcodePlaceholder")}
                  className="w-full rounded-lg border px-3 py-2 text-sm font-mono"
                />
                <button
                  type="button"
                  onClick={() => setBarcode(generateProductBarcode())}
                  className="shrink-0 rounded-lg border border-app px-2 py-2 text-[10px] font-bold uppercase text-app hover:bg-app-card-hover"
                >
                  EAN-13
                </button>
              </div>
            </label>
          ) : null}
          <label className="block font-semibold text-app">
            {t("purchases.quickProduct.buyPrice")}
            <input
              type="number"
              step="0.01"
              min="0"
              value={buyPrice}
              onChange={(e) => setBuyPrice(e.target.value)}
              placeholder="0.00"
              className="mt-1 w-full rounded-lg border px-3 py-2 font-mono text-sm"
            />
          </label>
          <label className="block font-semibold text-app">
            {t("purchases.quickProduct.sellPrice")}
            <input
              type="number"
              step="0.01"
              min="0"
              value={sellPrice}
              onChange={(e) => setSellPrice(e.target.value)}
              placeholder="0.00"
              className="mt-1 w-full rounded-lg border px-3 py-2 font-mono text-sm"
            />
          </label>
          <label className="block font-semibold text-app md:col-span-2">
            {t("purchases.quickProduct.extraInfo")}
            <input
              value={extraInfo}
              onChange={(e) => setExtraInfo(e.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
            />
          </label>
          <DuplicateCandidatesPanel
            entity="product"
            check={duplicateCheck}
            usingId={usingId}
            onUse={(candidate) => void takeExisting(candidate)}
            className="md:col-span-2"
          />
          <div className="flex justify-end gap-2 md:col-span-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-app px-4 py-2 font-semibold text-app"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex items-center gap-1 rounded-lg bg-emerald-600 px-4 py-2 font-bold text-white disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {saving ? t("common.savingShort") : t("common.saveAction")}
            </button>
          </div>
        </form>
      </div>
    </div>
    <ToastMessage message={toastMessage} variant={toastVariant} />
    </>
  );
}
