/**
 * GLOBAL_SEARCH (SEARCH-1): the command palette (Ctrl+K) also finds documents by number, partners and
 * products in the database (public.global_search). Server-only switch, off unless "true".
 */
export function isGlobalSearchEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.GLOBAL_SEARCH ?? "").trim().toLowerCase() === "true";
}
