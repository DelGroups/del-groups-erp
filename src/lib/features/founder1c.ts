/**
 * FOUNDER_1C (COA-5): founder operations the 1C way on /finance/owner-funds (registered capital, loans both
 * ways, dividends, product withdrawal, offsets, the founder card). Needs OWNER_FUNDS too. Server-only switch,
 * off unless "true"; while off the page works exactly as OWN-1.
 */
export function isFounder1cEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.FOUNDER_1C ?? "").trim().toLowerCase() === "true";
}
