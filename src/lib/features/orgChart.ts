/**
 * ORG_CHART (ORG-1): the organisation chart at /employees/structure (units, ştat, heads, dated changes).
 * Server-only switch, off unless "true". Needs 20270108100000_org_structure.sql in the database first.
 */
export function isOrgChartEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.ORG_CHART ?? "").trim().toLowerCase() === "true";
}
