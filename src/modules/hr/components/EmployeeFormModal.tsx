"use client";

import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { Employee, EmployeeInsert } from "@/types/database.types";
import { EMPLOYEE_DEPARTMENTS, generateEmployeeCode } from "@/types/database.types";
import type { EmployeeDepartmentRow } from "../lib/employeeDepartments";
import { numberToFieldValue, parseFieldNumber } from "@/lib/forms/numericField";
import { useI18n } from "@/i18n/I18nProvider";
import { Combobox } from "@/design-system/components";
import { comboboxLabels } from "@/i18n/uiStandardLabels";
import type { OrgPosition, OrgUnit } from "../lib/orgChart";

export type EmployeeFormValues = EmployeeInsert;

/** ORG-2 (ORG_CHART on): the unit and position from the organisation chart. */
export interface EmployeeOrgPlace {
  departmentId: string | null;
  positionId: string | null;
}

export interface EmployeeOrgChoices {
  units: OrgUnit[];
  positions: OrgPosition[];
  /** Where the employee is today (empty for a new one). */
  current: EmployeeOrgPlace;
  /** Quick-create of a position in the chosen unit (ştat 1, today); its id, or null when it failed. */
  onCreatePosition: (departmentId: string, title: string) => Promise<string | null>;
}

interface EmployeeFormModalProps {
  isOpen: boolean;
  initial?: Employee | null;
  departments: EmployeeDepartmentRow[];
  saving?: boolean;
  onClose: () => void;
  onSubmit: (values: EmployeeFormValues, place?: EmployeeOrgPlace) => void | Promise<void>;
  /** ORG-2: Bölmə + Vəzifə from the chart instead of the Şöbə list. */
  org?: EmployeeOrgChoices | null;
}

function departmentOptions(departments: EmployeeDepartmentRow[]) {
  if (departments.length > 0) {
    return departments.map((d) => ({ value: d.code, label: d.name }));
  }
  return EMPLOYEE_DEPARTMENTS.map((d) => ({ value: d.value, label: d.label }));
}

const emptyForm = (defaultDepartment = "general"): EmployeeFormValues => ({
  employee_code: generateEmployeeCode(),
  full_name: "",
  role: "",
  department: defaultDepartment,
  phone: null,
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

export default function EmployeeFormModal({
  isOpen,
  initial,
  departments,
  saving,
  onClose,
  onSubmit,
  org,
}: EmployeeFormModalProps) {
  const { t } = useI18n();
  const [place, setPlace] = useState<EmployeeOrgPlace>({ departmentId: null, positionId: null });
  const [creating, setCreating] = useState(false);
  const orgCurrentKey = org ? `${org.current.departmentId ?? ""}|${org.current.positionId ?? ""}` : "";
  const options = departmentOptions(departments);
  const defaultDepartment = options[0]?.value ?? "general";
  const [form, setForm] = useState<EmployeeFormValues>(emptyForm(defaultDepartment));

  useEffect(() => {
    if (!isOpen) return;
    if (initial) {
      setForm({
        employee_code: initial.employee_code || generateEmployeeCode(),
        full_name: initial.full_name,
        role: initial.role,
        department: initial.department,
        phone: initial.phone,
        base_salary: initial.base_salary,
        default_commission: initial.default_commission,
        status: initial.status,
        fin_code: initial.fin_code,
        iban: initial.iban,
        bank_name: initial.bank_name,
        hire_date: initial.hire_date,
        contract_end_date: initial.contract_end_date,
        emergency_phone: initial.emergency_phone,
        documents_json: initial.documents_json ?? {},
      });
    } else {
      setForm(emptyForm(defaultDepartment));
    }
  }, [isOpen, initial, defaultDepartment]);

  useEffect(() => {
    if (!isOpen || !org) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset the chart choice when the dialog opens
    setPlace(org.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- org.current is read through its key
  }, [isOpen, orgCurrentKey]);

  if (!isOpen) return null;

  const set = (patch: Partial<EmployeeFormValues>) => setForm((prev) => ({ ...prev, ...patch }));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center app-scrim p-4">
      <div className="w-full max-w-2xl overflow-hidden rounded-2xl app-card shadow-xl">
        <div className="flex items-center justify-between border-b border-app px-5 py-4">
          <h3 className="font-bold text-app">
            {initial ? t("modals.employee.editTitle") : t("modals.employee.newTitle")}
          </h3>
          <button type="button" onClick={onClose} className="text-app-muted hover:text-app-muted">
            <X className="h-5 w-5" />
          </button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (org) {
              const unit = org.units.find((u) => u.id === place.departmentId);
              if (!unit) return;
              void onSubmit({ ...form, department: unit.code }, place);
              return;
            }
            void onSubmit(form);
          }}
          className="space-y-4 p-5"
        >
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block text-xs font-semibold text-app">
              {t("common.fullName")} *
              <input
                required
                value={form.full_name}
                onChange={(e) => set({ full_name: e.target.value })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-app">
              {t("employees.role")}
              <input
                value={form.role}
                onChange={(e) => set({ role: e.target.value })}
                placeholder={t("modals.employee.rolePlaceholder")}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
            {org ? (
              <>
                <div className="block text-xs font-semibold text-app">
                  <label htmlFor="employee-org-unit">{t("orgChart.fields.unit")} *</label>
                  <Combobox
                    id="employee-org-unit"
                    className="mt-1"
                    value={place.departmentId}
                    labels={comboboxLabels(t)}
                    required
                    options={org.units.map((u) => ({ value: u.id, label: u.name, hint: u.code }))}
                    onChange={(v) => setPlace({ departmentId: v, positionId: null })}
                  />
                </div>
                <div className="block text-xs font-semibold text-app">
                  <label htmlFor="employee-org-position">{t("orgChart.fields.position")}</label>
                  <Combobox
                    id="employee-org-position"
                    className="mt-1"
                    value={place.positionId}
                    labels={comboboxLabels(t)}
                    clearable
                    disabled={!place.departmentId || creating}
                    options={org.positions
                      .filter((p) => p.department_id === place.departmentId && p.is_active)
                      .map((p) => ({ value: p.id, label: p.title, meta: String(p.headcount) }))}
                    onChange={(v) => setPlace((prev) => ({ ...prev, positionId: v }))}
                    footer={({ query, close }) =>
                      place.departmentId && query.trim() ? (
                        <button
                          type="button"
                          className="ds-btn ds-btn-sm w-full justify-start"
                          disabled={creating}
                          onClick={async () => {
                            const unitId = place.departmentId as string;
                            setCreating(true);
                            const id = await org.onCreatePosition(unitId, query.trim());
                            setCreating(false);
                            if (id) setPlace({ departmentId: unitId, positionId: id });
                            close();
                          }}
                        >
                          {t("orgChart.quickPosition", { title: query.trim() })}
                        </button>
                      ) : null
                    }
                  />
                </div>
              </>
            ) : (
            <label className="block text-xs font-semibold text-app">
                {t("employees.department")} *
                <select
                  required
                  value={form.department}
                  onChange={(e) => set({ department: e.target.value })}
                  className="app-input mt-1 text-sm"
                >
                  {options.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block text-xs font-semibold text-app">
              {t("common.status")}
              <select
                value={form.status}
                onChange={(e) => set({ status: e.target.value })}
                className="app-input mt-1 text-sm"
              >
                <option value="active">{t("common.active")}</option>
                <option value="inactive">{t("common.inactive")}</option>
                <option value="on_leave">{t("modals.employee.statusOnLeave")}</option>
              </select>
            </label>
            <label className="block text-xs font-semibold text-app">
              {t("common.phone")}
              <input
                value={form.phone || ""}
                onChange={(e) => set({ phone: e.target.value || null })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-app">
              {t("modals.employee.employeeCode")}
              <input
                value={form.employee_code}
                onChange={(e) => set({ employee_code: e.target.value })}
                className="mt-1 w-full rounded-lg border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-app">
              {t("employees.baseSalary")} ({t("common.currency")})
              <input
                type="number"
                step="0.01"
                min="0"
                value={numberToFieldValue(form.base_salary)}
                onChange={(e) => set({ base_salary: parseFieldNumber(e.target.value, 0) })}
                placeholder="0.00"
                className="mt-1 w-full rounded-lg border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-app">
              {t("modals.employee.defaultCommission")}
              <input
                type="number"
                step="0.1"
                min="0"
                value={numberToFieldValue(form.default_commission)}
                onChange={(e) => set({ default_commission: parseFieldNumber(e.target.value, 0) })}
                placeholder="0"
                className="mt-1 w-full rounded-lg border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-app">
              {t("employees.finCode")}
              <input
                value={form.fin_code || ""}
                onChange={(e) => set({ fin_code: e.target.value || null })}
                className="mt-1 w-full rounded-lg border px-3 py-2 font-mono text-sm uppercase"
              />
            </label>
            <label className="block text-xs font-semibold text-app">
              {t("employees.emergencyPhone")}
              <input
                value={form.emergency_phone || ""}
                onChange={(e) => set({ emergency_phone: e.target.value || null })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-app md:col-span-2">
              {t("employees.iban")}
              <input
                value={form.iban || ""}
                onChange={(e) => set({ iban: e.target.value || null })}
                className="mt-1 w-full rounded-lg border px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-app md:col-span-2">
              {t("employees.bankName")}
              <input
                value={form.bank_name || ""}
                onChange={(e) => set({ bank_name: e.target.value || null })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-app">
              {t("employees.hireDate")}
              <input
                type="date"
                value={form.hire_date || ""}
                onChange={(e) => set({ hire_date: e.target.value || null })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-app">
              {t("employees.contractEnd")}
              <input
                type="date"
                value={form.contract_end_date || ""}
                onChange={(e) => set({ contract_end_date: e.target.value || null })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
          </div>

          <div className="flex justify-end gap-2 border-t border-app pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border px-4 py-2 text-xs font-semibold text-app"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[image:var(--app-gradient)] px-4 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
            >
              {saving ? t("common.saving") : t("common.save")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
