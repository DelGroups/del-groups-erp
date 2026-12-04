import type { ProductColumnKey } from "@/types/database.types";
import { PRODUCT_SLUG } from "@/lib/brand";
import { azMessages } from "@/i18n/messages";
import { translate } from "@/i18n/translate";
import { defaultColumnPrefs, mergeColumnPrefs, type ListColumnDef } from "@/lib/lists/columns";

export type { ProductColumnKey };

/** The shared column model (prompt 24c); labels are products.columnLabels.<key>. */
export interface ProductColumnDef extends Omit<ListColumnDef, "key"> {
  key: ProductColumnKey;
}

export const PRODUCT_COLUMNS: ProductColumnDef[] = [
  { key: "name", labelKey: "products.columnLabels.name", defaultVisible: true },
  { key: "code", labelKey: "products.columnLabels.code", defaultVisible: true },
  { key: "category", labelKey: "products.columnLabels.category", defaultVisible: true },
  { key: "subcategory", labelKey: "products.columnLabels.subcategory", defaultVisible: true },
  { key: "buy_price", labelKey: "products.columnLabels.buy_price", defaultVisible: true },
  { key: "sell_price", labelKey: "products.columnLabels.sell_price", defaultVisible: true },
  { key: "barcode", labelKey: "products.columnLabels.barcode", defaultVisible: true },
  { key: "brand", labelKey: "products.columnLabels.brand", defaultVisible: true },
  { key: "country", labelKey: "products.columnLabels.country", defaultVisible: true },
  { key: "unit", labelKey: "products.columnLabels.unit", defaultVisible: true },
  { key: "extra_info", labelKey: "products.columnLabels.extra_info", defaultVisible: false },
];

export const COLUMN_VISIBILITY_STORAGE_KEY = `${PRODUCT_SLUG}-products-columns`;

function toVisibility(visible: readonly string[]): Record<ProductColumnKey, boolean> {
  const shown = new Set(visible);
  return PRODUCT_COLUMNS.reduce(
    (acc, col) => {
      acc[col.key] = shown.has(col.key);
      return acc;
    },
    {} as Record<ProductColumnKey, boolean>
  );
}

export function getDefaultColumnVisibility(): Record<ProductColumnKey, boolean> {
  return toVisibility(defaultColumnPrefs(PRODUCT_COLUMNS).visible);
}

export function loadColumnVisibility(): Record<ProductColumnKey, boolean> {
  if (typeof window === "undefined") return getDefaultColumnVisibility();

  try {
    const raw = localStorage.getItem(COLUMN_VISIBILITY_STORAGE_KEY);
    if (!raw) return getDefaultColumnVisibility();
    // The page stores { key: shown }; keys it does not mention keep their default.
    const parsed = JSON.parse(raw) as Partial<Record<ProductColumnKey, boolean>>;
    const visible = PRODUCT_COLUMNS.filter((c) => parsed?.[c.key] ?? c.defaultVisible).map((c) => c.key);
    return toVisibility(mergeColumnPrefs(PRODUCT_COLUMNS, { visible, order: PRODUCT_COLUMNS.map((c) => c.key) }).visible);
  } catch {
    return getDefaultColumnVisibility();
  }
}

export function saveColumnVisibility(visibility: Record<ProductColumnKey, boolean>): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(COLUMN_VISIBILITY_STORAGE_KEY, JSON.stringify(visibility));
  } catch {
    // Private mode: the choice lasts until the page is left.
  }
}

/** The column's label; Azerbaijani unless the caller passes its t(). */
export function getColumnLabel(
  key: ProductColumnKey,
  t: (key: string) => string = (k) => translate(azMessages, k)
): string {
  const column = PRODUCT_COLUMNS.find((c) => c.key === key);
  return column ? t(column.labelKey) : key;
}
