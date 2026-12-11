"use client";

import React from "react";
import { Calendar, Filter, RefreshCw } from "lucide-react";
import { DATE_PRESET_LABELS, getDateRangeBounds } from "@/lib/reports/dateRange";
import type { Category, ReportDatePreset, ReportFilters, Warehouse } from "@/types/database.types";
import type { EmployeeOption } from "@/types/database.types";
import { LookupScope } from "@/components/lookups/LookupScope";
import { comboboxLabels, dateFieldLabels } from "@/i18n/uiStandardLabels";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { Button as DsButton, Combobox, DateField, Field, SegmentedControl } from "@/design-system/components";
import { useI18n } from "@/i18n/I18nProvider";

interface ReportFiltersPanelProps {
  filters: ReportFilters;
  warehouses: Warehouse[];
  categories: Category[];
  employees: EmployeeOption[];
  loading?: boolean;
  onChange: (filters: ReportFilters) => void;
  onApply: () => void;
  showWarehouse?: boolean;
  showCategory?: boolean;
  showEmployee?: boolean;
}

const presets: ReportDatePreset[] = ["today", "week", "month", "custom"];

export default function ReportFiltersPanel(props: ReportFiltersPanelProps) {
  const unified = useUiUnified();
  return unified ? <UnifiedFilters {...props} /> : <ClassicFilters {...props} />;
}

function ClassicFilters({
  filters,
  warehouses,
  categories,
  employees,
  loading,
  onChange,
  onApply,
  showWarehouse = true,
  showCategory = true,
  showEmployee = true,
}: ReportFiltersPanelProps) {
  const setPreset = (preset: ReportDatePreset) => {
    const bounds = getDateRangeBounds(preset, filters.startDate, filters.endDate);
    onChange({
      ...filters,
      datePreset: preset,
      startDate: bounds.startDate,
      endDate: bounds.endDate,
    });
  };

  return (
    <div className="app-card app-card-elevated p-4">
      <div className="mb-4 flex items-center gap-2">
        <Filter className="h-4 w-4 text-app-accent" />
        <h3 className="text-sm font-bold text-app">Hesabat filtrləri</h3>
      </div>

      <div className="space-y-4">
        <div>
          <p className="mb-2 text-[10px] font-bold uppercase text-app-muted">Tarix aralığı</p>
          <div className="flex flex-wrap gap-2">
            {presets.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setPreset(preset)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  filters.datePreset === preset
                    ? "bg-[image:var(--app-gradient)] text-white"
                    : "bg-app-card-hover text-app-muted hover:bg-app-card-hover"
                }`}
              >
                {DATE_PRESET_LABELS[preset]}
              </button>
            ))}
          </div>
        </div>

        {filters.datePreset === "custom" && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="block text-xs font-semibold text-app">
              Başlanğıc
              <input
                type="date"
                value={filters.startDate}
                onChange={(e) => onChange({ ...filters, startDate: e.target.value })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs font-semibold text-app">
              Bitmə
              <input
                type="date"
                value={filters.endDate}
                onChange={(e) => onChange({ ...filters, endDate: e.target.value })}
                className="mt-1 w-full rounded-lg border px-3 py-2 text-sm"
              />
            </label>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {showWarehouse && (
            <label className="block text-xs font-semibold text-app">
              Anbar
              <select
                value={filters.warehouseId}
                onChange={(e) => onChange({ ...filters, warehouseId: e.target.value })}
                className="app-input mt-1 text-sm"
              >
                <option value="">Hamısı</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {showCategory && (
            <label className="block text-xs font-semibold text-app">
              Kateqoriya
              <select
                value={filters.category}
                onChange={(e) => onChange({ ...filters, category: e.target.value })}
                className="app-input mt-1 text-sm"
              >
                <option value="">Hamısı</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {showEmployee && (
            <label className="block text-xs font-semibold text-app">
              Satıcı / İşçi
              <select
                value={filters.employeeId}
                onChange={(e) => onChange({ ...filters, employeeId: e.target.value })}
                className="app-input mt-1 text-sm"
              >
                <option value="">Hamısı</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.full_name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-app pt-3">
          <p className="flex items-center gap-1 text-[11px] text-app-muted">
            <Calendar className="h-3.5 w-3.5" />
            {filters.startDate} — {filters.endDate}
          </p>
          <button
            type="button"
            onClick={onApply}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-xl bg-[image:var(--app-gradient)] px-4 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Hesabatı yenilə
          </button>
        </div>
      </div>
    </div>
  );
}

/** UI_UNIFIED: the filter bar of the sales report (one row: period, dates, lists, refresh). */
function UnifiedFilters({ filters, warehouses, categories, employees, loading, onChange, onApply, showWarehouse = true, showCategory = true, showEmployee = true }: ReportFiltersPanelProps) {
  const { t, locale, formatDate } = useI18n();
  const dateLabels = dateFieldLabels(t);
  const all = { ...comboboxLabels(t), placeholder: t("sales.engine.report.all") };
  const lists = [
    { key: "warehouseId", show: showWarehouse, label: t("sales.warehouse"), options: warehouses.map((w) => ({ value: w.id, label: w.name })) },
    { key: "category", show: showCategory, label: t("sales.engine.report.category"), options: categories.map((c) => ({ value: c.name, label: c.name })) },
    { key: "employeeId", show: showEmployee, label: t("sales.engine.report.employee"), options: employees.map((e) => ({ value: e.id, label: e.full_name })) },
  ] as const;
  return (
    <LookupScope>
      <form className="ds-sentence-case ds-card ds-card-pad flex flex-wrap items-end gap-3" onSubmit={(e) => e.preventDefault()} aria-label={t("sales.engine.report.filters")}>
        <Field label={t("sales.engine.report.period")}>
          {() => (
            <SegmentedControl
              size="sm"
              label={t("sales.engine.report.period")}
              value={filters.datePreset}
              onValueChange={(id) => onChange({ ...filters, datePreset: id as ReportDatePreset, ...getDateRangeBounds(id as ReportDatePreset, filters.startDate, filters.endDate) })}
              options={presets.map((id) => ({ id, label: t(`sales.engine.report.presets.${id}`) }))}
            />
          )}
        </Field>
        {filters.datePreset === "custom" ? (
          <>
            <Field label={t("sales.engine.report.from")}>
              {({ id }) => <DateField id={id} value={filters.startDate} locale={locale} labels={dateLabels} onChange={(v) => v && onChange({ ...filters, startDate: v })} />}
            </Field>
            <Field label={t("sales.engine.report.to")}>
              {({ id }) => <DateField id={id} value={filters.endDate} locale={locale} labels={dateLabels} onChange={(v) => v && onChange({ ...filters, endDate: v })} />}
            </Field>
          </>
        ) : (
          <span className="ds-muted pb-2 text-[length:var(--ds-text-xs)]">
            {formatDate(filters.startDate)} – {formatDate(filters.endDate)}
          </span>
        )}
        {lists.map((list) =>
          list.show ? (
            <Field key={list.key} label={list.label}>
              {({ id }) => (
                <Combobox id={id} value={filters[list.key] || null} clearable labels={all} options={list.options} onChange={(v) => onChange({ ...filters, [list.key]: v ?? "" })} />
              )}
            </Field>
          ) : null
        )}
        <DsButton className="ms-auto" variant="secondary" icon={RefreshCw} loading={loading} onClick={onApply}>
          {t("common.refresh")}
        </DsButton>
      </form>
    </LookupScope>
  );
}
