import type { ComboboxLabels, DataGridLabels, DateFieldLabels } from "@/design-system/components";
import type { LineGridLabels } from "@/components/line-grid/LineGrid";

type T = (key: string, params?: Record<string, string | number>) => string;

/** Texts of DateField / DateTimeField in the current language (src/i18n, group uiStandard.date). */
export function dateFieldLabels(t: T): DateFieldLabels {
  return {
    placeholder: t("uiStandard.date.placeholder"),
    openCalendar: t("uiStandard.date.openCalendar"),
    previousMonth: t("uiStandard.date.previousMonth"),
    nextMonth: t("uiStandard.date.nextMonth"),
    today: t("uiStandard.date.today"),
    clear: t("uiStandard.date.clear"),
  };
}

/** Texts of Combobox in the current language (group uiStandard.combobox). */
export function comboboxLabels(t: T): ComboboxLabels {
  return {
    placeholder: t("uiStandard.combobox.placeholder"),
    search: t("uiStandard.combobox.search"),
    empty: t("uiStandard.combobox.empty"),
    loading: t("uiStandard.combobox.loading"),
    clear: t("uiStandard.combobox.clear"),
  };
}

/** Texts of DataGrid in the current language (group uiStandard.grid). */
export function dataGridLabels(t: T): DataGridLabels {
  return {
    columns: t("uiStandard.grid.columns"),
    compact: t("uiStandard.grid.compact"),
    comfortable: t("uiStandard.grid.comfortable"),
    export: t("uiStandard.grid.export"),
    selectAll: t("uiStandard.grid.selectAll"),
    selectRow: t("uiStandard.grid.selectRow"),
    actions: t("uiStandard.grid.actions"),
    // {column} is filled in by the grid per header.
    resize: t("uiStandard.grid.resize", { column: "{column}" }),
    loading: t("uiStandard.grid.loading"),
    total: t("uiStandard.grid.total"),
  };
}

/** Texts of LineGrid in the current language (group uiStandard.lineGrid). */
export function lineGridLabels(t: T): LineGridLabels {
  const k = (key: string) => t(`uiStandard.lineGrid.${key}`);
  return {
    addLine: k("addLine"),
    addLineShortcut: k("addLineShortcut"),
    empty: k("empty"),
    columns: k("columns"),
    optionalColumns: k("optionalColumns"),
    actions: k("actions"),
    rowActions: k("rowActions"),
    duplicate: k("duplicate"),
    remove: k("remove"),
    details: k("details"),
    moveUp: k("moveUp"),
    moveDown: k("moveDown"),
    drag: k("drag"),
    total: k("total"),
    cancel: k("cancel"),
    close: k("close"),
    expand: k("expand"),
    collapse: k("collapse"),
  };
}
