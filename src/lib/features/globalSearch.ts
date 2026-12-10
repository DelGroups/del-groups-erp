/**
 * GLOBAL_SEARCH (SEARCH-1): the command palette (Ctrl+K) also finds documents by number, partners and
 * products in the database (public.global_search). Server-only switch, off unless "true".
 */
export function isGlobalSearchEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.GLOBAL_SEARCH ?? "").trim().toLowerCase() === "true" || isGlobalSearchDocsEnabled(env);
}

/**
 * GLOBAL_SEARCH_DOCS: the search also finds quotations, contracts, expenses, partner payments and
 * journal entries (migration 20270101100000). Turns the search itself on too. Off unless "true".
 */
export function isGlobalSearchDocsEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.GLOBAL_SEARCH_DOCS ?? "").trim().toLowerCase() === "true";
}
