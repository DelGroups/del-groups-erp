"use client";

import React, { useState } from "react";
import { Save, X } from "lucide-react";
import { createSupplier } from "@/lib/suppliers/api";
import type { Supplier } from "@/types/database.types";
import ToastMessage from "@/components/ui/ToastMessage";
import { useToast } from "@/hooks/useToast";
import { useI18n } from "@/i18n/I18nProvider";
import { supabase } from "@/lib/supabase";
import { DuplicateCandidatesPanel, useDuplicateCandidates } from "@/components/duplicates/DuplicateWarning";
import type { DuplicateCandidate } from "@/lib/duplicates/duplicateCandidates";

interface QuickAddSupplierModalProps {
  onClose: () => void;
  onCreated: (supplier: Supplier) => void;
}

export default function QuickAddSupplierModal({ onClose, onCreated }: QuickAddSupplierModalProps) {
  const [fullName, setFullName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);
  const { message: toastMessage, variant: toastVariant, showError } = useToast();
  const { t } = useI18n();
  // DUP-1 (DUPLICATE_WARNING): suppliers that look like this one; "Use this one" selects the existing one.
  const duplicateCheck = useDuplicateCandidates("supplier", { name: companyName.trim() || fullName, phone });
  const [usingId, setUsingId] = useState<string | null>(null);
  const takeExisting = async (candidate: DuplicateCandidate) => {
    setUsingId(candidate.id);
    const { data } = await supabase.from("suppliers").select("*").eq("id", candidate.id).maybeSingle();
    setUsingId(null);
    if (!data) {
      showError(t("duplicates.useFailed"));
      return;
    }
    onCreated(data as Supplier);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const result = await createSupplier({
      full_name: fullName,
      company_name: companyName,
      phone,
    });
    setSaving(false);

    if (!result.ok || !result.supplier) {
      showError(t("common.errorPrefix") + (result.error || t("purchases.quickSupplier.createFailed")));
      return;
    }

    onCreated(result.supplier);
    onClose();
  };

  return (
    <>
    <div className="fixed inset-0 z-[var(--ds-z-modal-nested)] flex items-center justify-center app-scrim p-4">
      <div className="app-modal w-full max-w-md">
        <div className="flex items-center justify-between border-b border-app px-5 py-4">
          <h3 className="text-sm font-bold text-app">{t("purchases.quickSupplier.title")}</h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-app-muted hover:bg-app-card-hover">
            <X className="h-5 w-5" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4 p-5 text-xs">
          <label className="block font-semibold text-app">
            {t("partners.quickAdd.fullName")}
            <input
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
            />
          </label>
          <label className="block font-semibold text-app">
            {t("partners.quickAdd.companyName")}
            <input
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
            />
          </label>
          <label className="block font-semibold text-app">
            {t("common.phone")}
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
            />
          </label>
          <DuplicateCandidatesPanel
            entity="supplier"
            check={duplicateCheck}
            usingId={usingId}
            onUse={(candidate) => void takeExisting(candidate)}
          />
          <div className="flex justify-end gap-2 pt-2">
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
