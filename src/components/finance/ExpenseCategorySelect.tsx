"use client";

import React from "react";
import { Combobox } from "@/design-system/components";
import { useUiUnified } from "@/components/shell/NewUiProvider";
import { comboboxLabels } from "@/i18n/uiStandardLabels";
import { plainPlaceholder } from "@/lib/ui/plainPlaceholder";
import { useI18n } from "@/i18n/I18nProvider";
import {
  groupExpenseCategoriesForSelect,
  type ExpenseCategoryOption,
} from "@/lib/finance/financialCategories";

interface Props {
  categories: ExpenseCategoryOption[];
  value: string;
  onChange: (categoryId: string) => void;
  className?: string;
  required?: boolean;
  placeholder?: string;
  /** UI_UNIFIED, sales invoice form: the app's own picker instead of the native select. */
  picker?: boolean;
}

export default function ExpenseCategorySelect({
  categories,
  value,
  onChange,
  className = "app-input text-sm",
  required,
  placeholder,
  picker = false,
}: Props) {
  const { t, locale } = useI18n();
  const unified = useUiUnified();
  const groups = groupExpenseCategoriesForSelect(categories);

  // FORM-4: the group name is the second line.
  if (picker && unified) {
    const text = plainPlaceholder(placeholder || t("expenses.selectCategory"));
    return (
      <Combobox
        value={value || null}
        onChange={(next) => onChange(next ?? "")}
        options={groups.flatMap((group) => group.items.map((item) => ({ value: item.id, label: item.name, hint: group.parentId ? group.parentName : undefined })))}
        labels={{ ...comboboxLabels(t), placeholder: text }}
        locale={locale}
        disabled={categories.length === 0}
        required={required}
        clearable={!required}
        width="full"
        aria-label={text}
      />
    );
  }

  if (categories.length === 0) {
    return (
      <select className={className} value="" disabled>
        <option value="">{placeholder || t("common.noData")}</option>
      </select>
    );
  }

  return (
    <select
      className={className}
      value={value}
      required={required}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{placeholder || t("expenses.selectCategory")}</option>
      {groups.map((group) =>
        group.parentId ? (
          <optgroup key={group.parentId} label={group.parentName}>
            {group.items.map((item) => (
              <option key={item.id} value={item.id}>{item.name}</option>
            ))}
          </optgroup>
        ) : (
          group.items.map((item) => (
            <option key={item.id} value={item.id}>{item.name}</option>
          ))
        )
      )}
    </select>
  );
}
