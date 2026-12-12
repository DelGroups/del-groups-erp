/**
 * COST_CENTERS (CC-1): cost centres (Şöbə / Layihə on journal lines) and the settings page at
 * /settings/cost-centers. Server-only switch, off unless "true". Needs 20270110100000_cost_centers.sql first.
 */
export function isCostCentersEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.COST_CENTERS ?? "").trim().toLowerCase() === "true";
}
