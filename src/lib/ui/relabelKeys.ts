/** A copy of a list definition with some i18n label keys replaced (UI_UNIFIED: the same labels in sentence case). */
export function relabelKeys<T>(value: T, map: Readonly<Record<string, string>>): T {
  if (Array.isArray(value)) return value.map((item) => relabelKeys(item, map)) as T;
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, key === "labelKey" && typeof v === "string" ? (map[v] ?? v) : relabelKeys(v, map)])) as T;
}
