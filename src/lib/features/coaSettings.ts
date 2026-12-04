/**
 * COA_SETTINGS (COA-4): the chart of accounts settings page at /settings/chart-of-accounts (tree of the
 * national chart, sub-accounts, GL roles, remap, mapping). Server-only switch, off unless "true".
 */
export function isCoaSettingsEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.COA_SETTINGS ?? "").trim().toLowerCase() === "true";
}
