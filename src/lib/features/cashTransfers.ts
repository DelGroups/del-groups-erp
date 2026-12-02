/**
 * CASH_TRANSFERS (TR-1): money transfers between cash and bank accounts ("Köçürmə" on the cash and
 * bank page, /cash-bank/transfers). Server-only switch, off unless the env value is "true". The root
 * layout passes it to client screens through CashTransfersProvider; while off nothing of it is shown.
 */
export function isCashTransfersEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.CASH_TRANSFERS ?? "").trim().toLowerCase() === "true";
}
