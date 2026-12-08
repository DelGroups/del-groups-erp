/**
 * DUPLICATE_WARNING (DUP-1): the create forms of products, customers, suppliers and partners show the
 * existing records that look the same (public.find_duplicate_candidates) with "Use this one" and
 * "Create anyway". Server-only switch, off unless "true"; while off the products keep the plain
 * same-name warning (F4).
 */
export function isDuplicateWarningEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.DUPLICATE_WARNING ?? "").trim().toLowerCase() === "true";
}
