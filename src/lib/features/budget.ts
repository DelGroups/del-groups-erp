/**
 * BUDGET (B1): the yearly budget (cycles, unit requests, CEO approval) at /budget. Server-only switch, off unless
 * "true". Needs 20270114100000_budget_cycle.sql first.
 */
export function isBudgetEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.BUDGET ?? "").trim().toLowerCase() === "true";
}
