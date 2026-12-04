"use client";

import React, { useState } from "react";
import { Save, X } from "lucide-react";
import type { Employee } from "@/types/database.types";
import { createEmployeeAction } from "../actions/hr";
import ToastMessage from "@/components/ui/ToastMessage";
import { useToast } from "@/hooks/useToast";
import { useI18n } from "@/i18n/I18nProvider";

interface QuickAddEmployeeModalProps {
  title?: string;
  onClose: () => void;
  onCreated: (employee: Employee) => void;
}

export default function QuickAddEmployeeModal({
  title = "Yeni Usta",
  onClose,
  onCreated,
}: QuickAddEmployeeModalProps) {
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState("Usta");
  const [saving, setSaving] = useState(false);
  const { t } = useI18n();
  const { message: toastMessage, variant: toastVariant, showError } = useToast();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) {
      showError(t("hr.quickAdd.nameRequired"));
      return;
    }

    setSaving(true);
    const employeeCode = `EMP-${Math.floor(1000 + Math.random() * 9000)}`;
    const result = await createEmployeeAction({
      employee_code: employeeCode,
      full_name: fullName.trim(),
      role: role.trim() || "Usta",
      department: "furniture",
      phone: phone.trim() || null,
      base_salary: 0,
      default_commission: 0,
      status: "active",
      fin_code: null,
      iban: null,
      bank_name: null,
      hire_date: null,
      contract_end_date: null,
      emergency_phone: null,
      documents_json: {},
    });
    setSaving(false);

    if (!result.success) {
      showError(t("common.errorPrefix") + (result.error || t("hr.quickAdd.notCreated")));
      return;
    }

    onCreated({
      id: "",
      employee_code: employeeCode,
      full_name: fullName.trim(),
      role: role.trim() || "Usta",
      department: "furniture",
      phone: phone.trim() || null,
      base_salary: 0,
      default_commission: 0,
      status: "active",
      fin_code: null,
      iban: null,
      bank_name: null,
      hire_date: null,
      contract_end_date: null,
      emergency_phone: null,
      documents_json: {},
    });
    onClose();
  };

  return (
    <>
      <div className="fixed inset-0 z-[var(--ds-z-modal-nested)] flex items-center justify-center app-scrim p-4">
        <div className="app-modal w-full max-w-md">
          <div className="flex items-center justify-between border-b border-app px-5 py-4">
            <h3 className="text-sm font-bold text-app">{title}</h3>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-app-muted hover:bg-app-card-hover"
            >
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
                className="app-input mt-1"
              />
            </label>
            <label className="block font-semibold text-app">
              {t("employees.role")}
              <input
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="app-input mt-1"
              />
            </label>
            <label className="block font-semibold text-app">
              {t("common.phone")}
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="app-input mt-1"
              />
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={onClose} className="btn-secondary">{t("common.cancel")}</button>
              <button type="submit" disabled={saving} className="btn-primary">
                <Save className="h-4 w-4" />
                {saving ? t("customers.quickAdd.creating") : t("common.save")}
              </button>
            </div>
          </form>
        </div>
      </div>
      <ToastMessage message={toastMessage} variant={toastVariant} />
    </>
  );
}
