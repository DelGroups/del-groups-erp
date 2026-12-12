"use client";

import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Combobox, type ComboOption } from "@/design-system/components";
import { LookupScope } from "@/components/lookups/LookupScope";
import { useI18n } from "@/i18n/I18nProvider";
import { comboboxLabels } from "@/i18n/uiStandardLabels";
import { formatQuantity } from "@/lib/dates/localeDate";
import {
  decodeDepartmentChoice,
  encodeDepartmentChoice,
  splitRuleSummary,
  type CcDimensions,
} from "@/lib/accounting/costCenters";
import { loadCostCenterPickerAction, quickCreateProjectAction, type CcPickerData } from "../../actions/costCenters";
import { useCostCentersFlag } from "./CostCentersFlag";

const PICKER_KEY = ["cost-centers", "picker"] as const;

/**
 * CC-2 (COST_CENTERS): the lists behind the Şöbə / Layihə fields, loaded once per page. Null while the flag is off
 * (nothing is fetched) or the lists did not load.
 */
export function useCostCenterPicker(): CcPickerData | null {
  const enabled = useCostCentersFlag();
  const { data } = useQuery({
    queryKey: PICKER_KEY,
    queryFn: async () => {
      const r = await loadCostCenterPickerAction();
      return r.success ? r.data : null;
    },
    enabled,
    staleTime: 60_000,
  });
  return enabled ? (data ?? null) : null;
}

interface Props {
  value: CcDimensions;
  onChange: (next: CcDimensions) => void;
  /** The expense form: the Şöbə field also offers the split rules. */
  allowRule?: boolean;
  disabled?: boolean;
  /** The Şöbə is required when posting (shown with a star). */
  required?: boolean;
  /** Said under the Şöbə field. */
  departmentError?: string | null;
  labelClassName?: string;
  /** Wraps each field (the forms' grid cell). */
  cellClassName?: string;
}

/**
 * The Şöbə and Layihə fields of a document header (mockup board 2). Renders nothing while COST_CENTERS is off,
 * so a form with the flag off looks exactly as before.
 */
export function DocumentCostCenterFields({
  value,
  onChange,
  allowRule = false,
  disabled,
  required,
  departmentError,
  labelClassName = "mb-1 block text-xs font-semibold text-app",
  cellClassName = "min-w-0",
}: Props) {
  const enabled = useCostCentersFlag();
  const picker = useCostCenterPicker();
  const queryClient = useQueryClient();
  const { t, locale } = useI18n();
  const id = useId();
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  if (!enabled) return null;

  const departments = picker?.departments ?? [];
  const departmentName = (depId: string) => departments.find((d) => d.id === depId)?.name;
  const percent = (n: number) => formatQuantity(n, locale, 2);
  const rules = allowRule ? (picker?.rules ?? []) : [];

  const departmentOptions: ComboOption[] = [
    ...departments.map((d) => ({ value: d.id, label: d.name })),
    ...rules.map((r) => ({
      value: encodeDepartmentChoice({ departmentId: null, splitRuleId: r.id }) as string,
      label: t("costCenters.fields.ruleOption", { name: r.name, count: r.lines.length }),
      hint: splitRuleSummary(r.lines, departmentName, percent),
    })),
  ];
  const chosenRule = value.splitRuleId ? rules.find((r) => r.id === value.splitRuleId) : undefined;
  const projectOptions: ComboOption[] = (picker?.projects ?? []).map((p) => ({ value: p.id, label: p.name, hint: p.code }));

  const createProject = async (name: string, close: () => void) => {
    setCreating(true);
    setCreateError(null);
    const r = await quickCreateProjectAction(name);
    setCreating(false);
    if (!r.success) {
      setCreateError(t(r.error));
      return;
    }
    queryClient.setQueryData<CcPickerData | null>(PICKER_KEY, (prev) =>
      prev ? { ...prev, projects: [...prev.projects, r.data].sort((a, b) => a.code.localeCompare(b.code)) } : prev
    );
    onChange({ ...value, projectId: r.data.id });
    close();
  };

  return (
    <>
      <div className={cellClassName}>
        <label htmlFor={`${id}-department`} className={labelClassName}>
          {t("costCenters.fields.department")}
          {required ? " *" : ""}
        </label>
        <LookupScope>
          <Combobox
            id={`${id}-department`}
            value={encodeDepartmentChoice(value)}
            options={departmentOptions}
            disabled={disabled}
            invalid={Boolean(departmentError)}
            required={required}
            aria-describedby={departmentError ? `${id}-department-error` : chosenRule ? `${id}-department-rule` : undefined}
            onChange={(next) => onChange({ ...value, ...decodeDepartmentChoice(next) })}
            labels={comboboxLabels(t)}
            locale={locale}
            clearable
            width="full"
          />
        </LookupScope>
        {chosenRule ? (
          <p id={`${id}-department-rule`} className="mt-1 text-xs text-app-muted">
            {splitRuleSummary(chosenRule.lines, departmentName, percent)}
          </p>
        ) : null}
        {departmentError ? (
          <p id={`${id}-department-error`} role="alert" className="mt-1 text-xs text-[color:var(--erp-color-danger)]">
            {departmentError}
          </p>
        ) : null}
      </div>
      <div className={cellClassName}>
        <label htmlFor={`${id}-project`} className={labelClassName}>
          {t("costCenters.fields.project")}
        </label>
        <LookupScope>
          <Combobox
            id={`${id}-project`}
            value={value.projectId}
            options={projectOptions}
            disabled={disabled}
            aria-describedby={createError ? `${id}-project-error` : undefined}
            onChange={(next) => onChange({ ...value, projectId: next })}
            labels={comboboxLabels(t)}
            locale={locale}
            clearable
            width="full"
            footer={({ query, close }) =>
              query.trim() ? (
                <button
                  type="button"
                  className="ds-btn ds-btn-sm w-full justify-start"
                  disabled={creating}
                  onClick={() => void createProject(query.trim(), close)}
                >
                  {t("costCenters.fields.quickProject", { name: query.trim() })}
                </button>
              ) : null
            }
          />
        </LookupScope>
        {createError ? (
          <p id={`${id}-project-error`} role="alert" className="mt-1 text-xs text-[color:var(--erp-color-danger)]">
            {createError}
          </p>
        ) : null}
      </div>
    </>
  );
}
