import type { UnifiedLedgerTransaction } from "@/lib/finance/unifiedLedger";

export const LOCKED_LEDGER_REFERENCE_TYPES = new Set([
  "sale",
  "purchase",
  "production",
  "production_expense",
  // Expense documents are changed or cancelled from /expenses, never here.
  "expense",
  "payroll",
  "employee_advance",
  // TR-1: a transfer leg is changed only by cancelling the transfer (/cash-bank/transfers).
  "cash_transfer",
  // OWN-1: owner / founder operations are cancelled on /finance/owner-funds.
  "owner_transaction",
]);

export function getLedgerReferenceType(tx: UnifiedLedgerTransaction): string {
  return String(tx.reference_type || "").trim();
}

export function isLedgerTransactionLocked(tx: UnifiedLedgerTransaction): boolean {
  const source = getLedgerReferenceType(tx);
  return Boolean(source && LOCKED_LEDGER_REFERENCE_TYPES.has(source));
}

export function canEditLedgerTransaction(tx: UnifiedLedgerTransaction): boolean {
  return !isLedgerTransactionLocked(tx);
}

export function canDeleteLedgerTransaction(tx: UnifiedLedgerTransaction): boolean {
  return !isLedgerTransactionLocked(tx);
}
