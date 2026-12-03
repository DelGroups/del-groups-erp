import { supabase } from "@/lib/supabase";

export const OPENING_BALANCE_CATEGORY = "İlkin Qalıq";

export type ReconcileAccountResultRow = {
  account_id: string;
  account_name: string | null;
  account_code: string | null;
  previous_balance: number;
  ledger_balance: number;
  adjusted: boolean;
};

export type ReconcileAccountBalancesResult = {
  success: boolean;
  error?: string;
  accountsChecked?: number;
  accountsAdjusted?: number;
  results?: ReconcileAccountResultRow[];
};

type ReconcileRpcPayload = {
  accounts_checked?: number;
  accounts_adjusted?: number;
  results?: ReconcileAccountResultRow[];
};

/**
 * Re-sync `accounts.balance` from the transaction journal:
 * SUM(Mədaxil) - SUM(Məxaric) per account.
 * @param accountId When omitted, reconciles all accounts.
 */
export async function reconcileAccountBalances(
  accountId?: string | null
): Promise<ReconcileAccountBalancesResult> {
  const { data, error } = await supabase.rpc("reconcile_account_balance_atomic", {
    p_account_id: accountId || undefined,
  });

  if (error) {
    return { success: false, error: error.message };
  }

  const payload = (data ?? {}) as ReconcileRpcPayload;
  return {
    success: true,
    accountsChecked: Number(payload.accounts_checked) || 0,
    accountsAdjusted: Number(payload.accounts_adjusted) || 0,
    results: (payload.results || []) as ReconcileAccountResultRow[],
  };
}

export function validateCashPaymentsRequireAccount(
  payments: Array<{ account_id?: string | null; amount?: number | null }>
): { ok: true } | { ok: false; error: string } {
  for (const pay of payments) {
    const amount = Number(pay.amount) || 0;
    if (amount <= 0) continue;
    if (!pay.account_id) {
      return { ok: false, error: "Ödəniş məbləği üçün kassa/bank hesabı seçilməlidir" };
    }
  }
  return { ok: true };
}

export type { JournalEntryPayload, JournalEntryLinePayload, JournalEntryWithLines } from "@/lib/finance/journal";
export { getCashTransactionJournal, getJournalBySource, postJournalEntry } from "@/lib/finance/journal";
