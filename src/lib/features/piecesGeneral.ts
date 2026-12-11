/**
 * PIECES_GENERAL: any product can be sold with cutting (cable, hose, pipe, sheets, glass), with its pieces in any
 * warehouse; scrap documents, area cuts, weighed units and a price per unit. Server-only switch, off unless "true".
 * Needs 20270105100000_pieces_general.sql in the database first.
 */
export function isPiecesGeneralEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.PIECES_GENERAL ?? "").trim().toLowerCase() === "true";
}
