/**
 * STOCK_TRANSFERS_V2 (STK-1): stock transfers between warehouses are written by one database function
 * (numbered from a sequence, double-click safe, kits and services refused, back-dating checked), and get
 * a list (/inventory/transfers), a document page and Cancel. Server-only switch, off unless "true"; while
 * off, today's transfer form and writer are used unchanged.
 */
export function isStockTransfersV2Enabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.STOCK_TRANSFERS_V2 ?? "").trim().toLowerCase() === "true";
}

/** Both warehouses inside the user's allowed_warehouses (an empty list = every warehouse; admins always). */
export function warehousesInScope(input: { isAdmin: boolean; allowed: readonly string[]; from: string; to: string }): boolean {
  if (input.isAdmin || input.allowed.length === 0) return true;
  return input.allowed.includes(input.from) && input.allowed.includes(input.to);
}
