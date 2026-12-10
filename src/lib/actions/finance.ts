"use server";
import { serverT } from "@/i18n/server";

import { createSupabaseAdminClient } from "@/lib/supabaseAdmin";
import { createSupabaseServerClient } from "@/lib/supabaseServer";
import { ActionAuthError, mapRpcError, requirePermissionAction, type ActionAuthContext, actionAuthError } from "@/lib/auth/serverActionAuth";
import { userHasLegacyPermission, filterAccountsByScope, resolveEffectiveAccess } from "@/lib/auth/permissionMatrix";
import { getServerAuthContext } from "@/lib/supabaseServer";
import { clampString, isValidUuid } from "@/lib/auth/validate";
import {
  computeAccountLedgerBalances,
  mapUnifiedLedgerRow,
  summarizeUnifiedLedger,
  type AccountLedgerBalance,
  type FinancialCategoryOption,
  type UnifiedLedgerSummary,
  type UnifiedLedgerTransaction,
  type UnifiedTransactionType,
} from "@/lib/finance/unifiedLedger";
import {
  buildFinancialCategoryTree,
  fetchActiveExpenseCategoryOptions,
  fetchFinancialCategoryRows,
  flattenExpenseCategoryOptions,
  type ExpenseCategoryOption,
  type FinancialCategoryTreeNode,
} from "@/lib/finance/financialCategories";
import { accountStatement, type StatementRow } from "@/lib/currency/fx";
import { fetchTransactionsRaw } from "@/lib/finance/transactionQueries";
import type { ActionResult } from "@/lib/supabase/actionResult";
import type { TablesInsert, TablesUpdate } from "@/types/supabase.generated";
import { assertModulesEnabled } from "@/lib/modules/server";
import { accountCurrency, BASE_CURRENCY, isSystemCurrency, toAzn } from "@/lib/currency/rates";
import { ratesOn, type RateDb } from "@/lib/currency/server";
import { bakuToday } from "@/lib/documents/dateChange";
import { isMultiCurrencyEnabled } from "@/lib/features/multiCurrency";

export type { ActionResult };

export interface UpdateTransactionInput {
  transactionId: string;
  amount: number;
  category: string;
  description?: string;
  accountId?: string | null;
  notes?: string;
}

const ACCOUNT_TYPES = new Set(["Kassa", "Bank"]);

async function requireFinanceOrExpenseManageAction(): Promise<ActionAuthContext> {
  const { user, profile } = await getServerAuthContext();
  if (!user) throw await actionAuthError("auth_required");
  if (profile?.is_active === false) {
    throw await actionAuthError("account_inactive");
  }
  if (
    userHasLegacyPermission(profile, "can_manage_finance") ||
    userHasLegacyPermission(profile, "can_manage_expenses")
  ) {
    await assertModulesEnabled("accounting");
    return { user, profile };
  }
  throw await actionAuthError("forbidden");
}

async function requireDocumentExpenseCategoryAccess(): Promise<ActionAuthContext> {
  const { user, profile } = await getServerAuthContext();
  if (!user) throw await actionAuthError("auth_required");
  if (profile?.is_active === false) {
    throw await actionAuthError("account_inactive");
  }
  if (
    userHasLegacyPermission(profile, "can_create_invoice") ||
    userHasLegacyPermission(profile, "can_view_purchases") ||
    userHasLegacyPermission(profile, "can_manage_finance") ||
    userHasLegacyPermission(profile, "can_manage_expenses")
  ) {
    return { user, profile };
  }
  throw await actionAuthError("forbidden");
}

async function reconcileAccounts(
  client: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  accountIds: Array<string | null | undefined>
): Promise<ActionResult> {
  const unique = Array.from(
    new Set(accountIds.filter((id): id is string => Boolean(id && isValidUuid(id))))
  );
  for (const accountId of unique) {
    const { error } = await client.rpc("reconcile_account_balance_atomic", {
      p_account_id: accountId,
    });
    if (error) return { success: false, error: error.message };
  }
  return { success: true };
}

export interface CreateExpenseInput {
  category: string;
  amount: number;
  accountId: string;
  notes?: string;
  description?: string;
}

export interface CreateAccountInput {
  code?: string;
  name: string;
  type: string;
  balance?: number;
  /** CUR-1: AZN unless MULTI_CURRENCY is on. */
  currency?: string;
  /** CUR-2: AZN per unit, for the opening balance of a foreign-currency account. */
  rate?: number | null;
}

export interface UpdateAccountInput {
  accountId: string;
  code?: string;
  name: string;
  type: string;
  /** CUR-1: refused by the database once the account has transactions. */
  currency?: string;
}

export async function fetchDocumentExpenseCategoriesAction(): Promise<
  ActionResult<ExpenseCategoryOption[]>
> {
  try {
    await requireDocumentExpenseCategoryAccess();
    const admin = await createSupabaseAdminClient();
    const options = await fetchActiveExpenseCategoryOptions(admin);
    return { success: true, data: options };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function quickCreateExpenseCategoryAction(
  name: string
): Promise<ActionResult<ExpenseCategoryOption>> {
  try {
    await requireDocumentExpenseCategoryAccess();

    const trimmed = clampString(name, 200);
    if (!trimmed) return { success: false, error: (await serverT())("expenses.categoryNameRequired") };

    const admin = await createSupabaseAdminClient();
    const payload: TablesInsert<"financial_categories"> = {
      name: trimmed,
      type: "EXPENSE",
      is_active: true,
      parent_id: null,
    };

    let insert = await admin.from("financial_categories").insert([payload]).select("id").single();
    if (insert.error && /column|parent_id|schema cache/i.test(insert.error.message || "")) {
      delete payload.parent_id;
      insert = await admin.from("financial_categories").insert([payload]).select("id").single();
    }

    if (insert.error || !insert.data) {
      return { success: false, error: insert.error?.message || (await serverT())("finance.actionErrors.categoryNotCreated") };
    }

    return {
      success: true,
      data: {
        id: String(insert.data.id),
        name: trimmed,
      },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.categoryNotCreated") };
  }
}

export async function fetchFinancialCategoriesAction(): Promise<
  ActionResult<FinancialCategoryOption[]>
> {
  try {
    await requirePermissionAction("can_view_finance");
    const admin = await createSupabaseAdminClient();
    const { rows, error } = await fetchFinancialCategoryRows(admin, { includeInactive: false });
    if (error) return { success: false, error };

    if (rows.length) {
      const flat = flattenExpenseCategoryOptions(rows);
      return {
        success: true,
        data: flat.map((row) => ({
          id: row.id,
          name: row.name,
          type: "EXPENSE" as const,
          parent_id: row.parent_id,
          parent_name: row.parent_name,
        })),
      };
    }

    const fallback = [
      { id: "icare", name: "İcarə", type: "EXPENSE" as const },
      { id: "elektrik", name: "Elektrik", type: "EXPENSE" as const },
      { id: "yanacaq", name: "Yanacaq", type: "EXPENSE" as const },
      { id: "internet", name: "İnternet", type: "EXPENSE" as const },
      { id: "reklam", name: "Reklam", type: "EXPENSE" as const },
      { id: "temir", name: "Təmir", type: "EXPENSE" as const },
      { id: "maas", name: "Maaş", type: "EXPENSE" as const },
      { id: "diger", name: "Digər", type: "EXPENSE" as const },
    ];
    return { success: true, data: fallback };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function fetchFinancialCategoryTreeAction(): Promise<
  ActionResult<FinancialCategoryTreeNode[]>
> {
  try {
    await requirePermissionAction("can_view_finance");
    const admin = await createSupabaseAdminClient();
    const { rows, error } = await fetchFinancialCategoryRows(admin, { includeInactive: true });
    if (error) return { success: false, error };
    const expenseRows = rows.filter((row) => row.type === "EXPENSE");
    return { success: true, data: buildFinancialCategoryTree(expenseRows) };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function createFinancialCategoryAction(input: {
  name: string;
  parentId?: string | null;
  type?: UnifiedTransactionType;
}): Promise<ActionResult<{ categoryId: string }>> {
  try {
    await requireFinanceOrExpenseManageAction();

    const name = clampString(input.name, 200);
    const parentId = input.parentId?.trim() || null;
    const type = input.type || "EXPENSE";

    if (!name) return { success: false, error: (await serverT())("expenses.categoryNameRequired") };
    if (parentId && !isValidUuid(parentId)) {
      return { success: false, error: (await serverT())("finance.actionErrors.validParentCategory") };
    }

    const admin = await createSupabaseAdminClient();
    const payload: TablesInsert<"financial_categories"> = {
      name,
      type,
      is_active: true,
      parent_id: parentId,
    };

    let insert = await admin.from("financial_categories").insert([payload]).select("id").single();
    if (insert.error && /column|parent_id|schema cache/i.test(insert.error.message || "")) {
      delete payload.parent_id;
      insert = await admin.from("financial_categories").insert([payload]).select("id").single();
    }

    if (insert.error || !insert.data) {
      return { success: false, error: insert.error?.message || (await serverT())("finance.actionErrors.categoryNotCreated") };
    }

    return { success: true, data: { categoryId: String(insert.data.id) } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.categoryNotCreated") };
  }
}

export async function updateFinancialCategoryAction(input: {
  categoryId: string;
  name: string;
  parentId?: string | null;
  isActive?: boolean;
}): Promise<ActionResult> {
  try {
    await requireFinanceOrExpenseManageAction();

    const categoryId = input.categoryId?.trim() ?? "";
    const name = clampString(input.name, 200);
    const parentId = input.parentId?.trim() || null;

    if (!isValidUuid(categoryId)) return { success: false, error: (await serverT())("finance.actionErrors.validCategory") };
    if (!name) return { success: false, error: (await serverT())("expenses.categoryNameRequired") };
    if (parentId === categoryId) {
      return { success: false, error: (await serverT())("finance.actionErrors.categoryOwnParent") };
    }

    const admin = await createSupabaseAdminClient();
    const patch: TablesUpdate<"financial_categories"> = {
      name,
      parent_id: parentId,
      ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
    };

    let update = await admin.from("financial_categories").update(patch).eq("id", categoryId);
    if (update.error && /column|parent_id|schema cache/i.test(update.error.message || "")) {
      delete patch.parent_id;
      update = await admin.from("financial_categories").update(patch).eq("id", categoryId);
    }

    if (update.error) return { success: false, error: update.error.message };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.categoryNotUpdated") };
  }
}

export async function deleteFinancialCategoryAction(
  categoryId: string
): Promise<ActionResult<{ softDeleted: boolean }>> {
  try {
    await requireFinanceOrExpenseManageAction();
    if (!isValidUuid(categoryId)) return { success: false, error: (await serverT())("finance.actionErrors.validCategory") };

    const admin = await createSupabaseAdminClient();
    const { data: category, error: fetchError } = await admin
      .from("financial_categories")
      .select("id,name")
      .eq("id", categoryId)
      .single();

    if (fetchError || !category) {
      return { success: false, error: fetchError?.message || (await serverT())("finance.actionErrors.categoryNotFound") };
    }

    const childrenQuery = await admin
      .from("financial_categories")
      .select("id", { count: "exact", head: true })
      .eq("parent_id", categoryId)
      .eq("is_active", true);

    if ((childrenQuery.count ?? 0) > 0) {
      return {
        success: false,
        error: (await serverT())("finance.actionErrors.categoryHasChildren"),
      };
    }

    const txById = await admin
      .from("transactions")
      .select("id", { count: "exact", head: true })
      .eq("category_id", categoryId);

    const txByName = await admin
      .from("transactions")
      .select("id", { count: "exact", head: true })
      .eq("category", category.name);

    const hasTransactions = (txById.count ?? 0) > 0 || (txByName.count ?? 0) > 0;

    if (hasTransactions) {
      const { error } = await admin
        .from("financial_categories")
        .update({ is_active: false })
        .eq("id", categoryId);
      if (error) return { success: false, error: error.message };
      return { success: true, data: { softDeleted: true } };
    }

    const { error: deleteError } = await admin.from("financial_categories").delete().eq("id", categoryId);
    if (deleteError) return { success: false, error: deleteError.message };
    return { success: true, data: { softDeleted: false } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.categoryNotDeleted") };
  }
}

export async function fetchUnifiedLedgerAction(input?: {
  type?: UnifiedTransactionType;
}): Promise<
  ActionResult<{
    transactions: UnifiedLedgerTransaction[];
    summary: UnifiedLedgerSummary;
  }>
> {
  try {
    const { profile } = await requirePermissionAction("can_view_finance");
    const { rows, error } = await fetchTransactionsRaw(input);
    if (error) return { success: false, error };

    let transactions = rows
      .map((row) => mapUnifiedLedgerRow(row))
      .filter((tx) => Boolean(tx.id));

    const access = resolveEffectiveAccess(profile);
    if (!access.isAdmin && access.scopes.allowed_financial_accounts.length > 0) {
      const allowed = new Set(access.scopes.allowed_financial_accounts);
      transactions = transactions.filter(
        (tx) => Boolean(tx.account_id) && allowed.has(tx.account_id as string)
      );
    }

    return {
      success: true,
      data: {
        transactions,
        summary: summarizeUnifiedLedger(transactions),
      },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function fetchAccountLedgerBalancesAction(): Promise<
  ActionResult<{
    accounts: AccountLedgerBalance[];
    recentTransactions: UnifiedLedgerTransaction[];
  }>
> {
  try {
    const { profile } = await requirePermissionAction("can_view_finance");
    const admin = await createSupabaseAdminClient();
    const [accountsRes, ledger] = await Promise.all([
      admin.from("accounts").select(isMultiCurrencyEnabled() ? "*" : "id,code,name,type,balance").order("name"),
      fetchUnifiedLedgerAction(),
    ]);

    if (accountsRes.error) {
      return { success: false, error: accountsRes.error.message };
    }

    if (!ledger.success || !ledger.data) {
      return { success: false, error: (!ledger.success && ledger.error) || (await serverT())("finance.actionErrors.ledgerNotLoaded") };
    }

    const access = resolveEffectiveAccess(profile);
    const scopedAccounts = filterAccountsByScope(
      (accountsRes.data || []) as unknown as Array<{
        id: string;
        code?: string | null;
        name?: string | null;
        type?: string | null;
        balance?: number | null;
      }>,
      access.scopes
    );

    const balances = computeAccountLedgerBalances(
      scopedAccounts as Record<string, unknown>[],
      ledger.data.transactions
    );

    // CUR-1: each account in its own currency, with its value in AZN at today's rate.
    if (isMultiCurrencyEnabled()) {
      const rates = await ratesOn(admin as unknown as RateDb, bakuToday());
      const currencies = new Map(scopedAccounts.map((a) => [a.id, accountCurrency(a)]));
      const moved = new Set(ledger.data.transactions.map((tx) => tx.account_id));
      for (const b of balances) {
        b.currency = currencies.get(b.account_id) ?? BASE_CURRENCY;
        b.balance_azn = b.currency === BASE_CURRENCY ? b.ledger_balance : toAzn(b.ledger_balance, rates.get(b.currency)?.rate);
        b.has_movements = moved.has(b.account_id) || Math.abs(b.stored_balance) > 0;
      }
    }

    return {
      success: true,
      data: {
        accounts: balances,
        recentTransactions: ledger.data.transactions.slice(0, 30),
      },
    };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : "Failed" };
  }
}

export async function createExpenseAction(
  input: CreateExpenseInput
): Promise<ActionResult<{ expenseId: string; transactionId?: string }>> {
  try {
    const { user } = await requirePermissionAction("can_manage_expenses");

    const category = clampString(input.category, 100);
    const amount = Number(input.amount);
    const accountId = input.accountId?.trim() ?? "";
    const notes = clampString(input.notes ?? "", 500);
    const description = clampString(input.description ?? input.notes ?? "", 500);

    if (!category) return { success: false, error: (await serverT())("production.errors.expenseCategoryRequired") };
    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, error: (await serverT())("payments.serverErrors.amountPositive") };
    }
    if (!isValidUuid(accountId)) {
      return { success: false, error: (await serverT())("finance.actionErrors.validAccount") };
    }

    const client = await createSupabaseServerClient();

    const manual = await client.rpc("create_manual_expense_transaction", {
      p_category: category,
      p_amount: amount,
      p_account_id: accountId,
      p_description: description || undefined,
      p_notes: notes || undefined,
      p_created_by: user.id,
    });

    if (!manual.error && manual.data) {
      return {
        success: true,
        data: { expenseId: String(manual.data), transactionId: String(manual.data) },
      };
    }

    // Surface what actually went wrong. There is no fallback: the old one called
    // create_expense_atomic, which does not exist in the database.
    if (manual.error) {
      return { success: false, error: mapRpcError(manual.error.message, await serverT()) };
    }
    return { success: false, error: (await serverT())("finance.actionErrors.expenseNotRecorded") };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.expenseNotRecorded") };
  }
}

export async function createAccountAction(
  input: CreateAccountInput
): Promise<ActionResult<{ accountId: string }>> {
  try {
    await requirePermissionAction("can_manage_finance");

    const name = clampString(input.name, 200);
    const type = clampString(input.type, 50);
    const code =
      clampString(input.code ?? "", 50) || `ACC-${Math.floor(100 + Math.random() * 900)}`;
    const balance = Number(input.balance ?? 0);

    if (!name) return { success: false, error: (await serverT())("finance.actionErrors.accountNameRequired") };
    if (!ACCOUNT_TYPES.has(type)) {
      return { success: false, error: (await serverT())("finance.actionErrors.accountTypeInvalid") };
    }
    if (!Number.isFinite(balance) || balance < 0) {
      return { success: false, error: (await serverT())("finance.actionErrors.balanceNegative") };
    }

    const currency = isMultiCurrencyEnabled() ? (input.currency ?? BASE_CURRENCY) : BASE_CURRENCY;
    if (!isSystemCurrency(currency)) return { success: false, error: (await serverT())("currency.errors.currency") };
    // CUR-2: an opening balance posts to the ledger in AZN, so a foreign-currency one needs its rate.
    const rate = Number(input.rate ?? 0);
    if (currency !== BASE_CURRENCY && balance > 0 && !(rate > 0)) return { success: false, error: (await serverT())("currency.errors.rate") };

    const client = await createSupabaseServerClient();
    const { data, error } =
      currency === BASE_CURRENCY
        ? await client.rpc("create_account_atomic", {
            p_code: code,
            p_name: name,
            p_type: type,
            p_opening_balance: balance,
          })
        : balance > 0
          ? await client.rpc("create_account_currency", { p_code: code, p_name: name, p_type: type, p_currency: currency, p_opening: balance, p_rate: rate })
          : await client.rpc("create_account_currency", { p_code: code, p_name: name, p_type: type, p_currency: currency });

    if (error || !data) {
      return { success: false, error: error?.message || (await serverT())("finance.actionErrors.accountNotCreated") };
    }

    return { success: true, data: { accountId: data as string } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.accountNotCreated") };
  }
}

export async function updateAccountAction(input: UpdateAccountInput): Promise<ActionResult> {
  try {
    await requirePermissionAction("can_manage_finance");

    const accountId = input.accountId?.trim() ?? "";
    const name = clampString(input.name, 200);
    const type = clampString(input.type, 50);
    const code = clampString(input.code ?? "", 50);

    if (!isValidUuid(accountId)) return { success: false, error: (await serverT())("finance.actionErrors.validAccount") };
    if (!name) return { success: false, error: (await serverT())("finance.actionErrors.accountNameRequired") };
    if (!ACCOUNT_TYPES.has(type)) {
      return { success: false, error: (await serverT())("finance.actionErrors.accountTypeInvalid") };
    }

    const currency = isMultiCurrencyEnabled() ? input.currency : undefined;
    if (currency !== undefined && !isSystemCurrency(currency)) return { success: false, error: (await serverT())("currency.errors.currency") };

    const client = await createSupabaseServerClient();
    const { error } = await client
      .from("accounts")
      .update({ name, type, ...(code ? { code } : {}), ...(currency ? { currency_code: currency } : {}) })
      .eq("id", accountId);

    if (error) return { success: false, error: mapRpcError(error.message, await serverT()) };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.accountNotUpdated") };
  }
}

export async function deleteAccountAction(accountId: string): Promise<ActionResult> {
  try {
    await requirePermissionAction("can_manage_finance");
    if (!isValidUuid(accountId)) return { success: false, error: (await serverT())("finance.actionErrors.validAccount") };

    const client = await createSupabaseServerClient();
    const { data: account, error: fetchError } = await client
      .from("accounts")
      .select("id, balance, name")
      .eq("id", accountId)
      .single();

    if (fetchError || !account) {
      return { success: false, error: fetchError?.message || (await serverT())("vatSettlement.errors.vat_account_not_found") };
    }

    const { count } = await client
      .from("transactions")
      .select("id", { count: "exact", head: true })
      .eq("account_id", accountId);

    if ((count ?? 0) > 0) {
      return { success: false, error: (await serverT())("finance.actionErrors.accountHasTransactions") };
    }

    if (Number(account.balance) > 0.001) {
      return { success: false, error: (await serverT())("finance.actionErrors.accountHasBalance") };
    }

    const { error } = await client.from("accounts").delete().eq("id", accountId);
    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.accountNotDeleted") };
  }
}

const LINKED_TRANSACTION_SOURCES = new Set([
  "sale",
  "purchase",
  "production",
  "production_expense",
  "expense",
  "payroll",
  "employee_advance",
  // TR-1: a transfer leg is changed only by cancelling the transfer.
  "cash_transfer",
  // OWN-1: an owner operation's row is changed only by cancelling it.
  "owner_transaction",
]);

export async function updateTransactionAction(
  input: UpdateTransactionInput
): Promise<ActionResult> {
  try {
    await requireFinanceOrExpenseManageAction();

    const transactionId = input.transactionId?.trim() ?? "";
    const category = clampString(input.category, 100);
    const amount = Number(input.amount);
    const description = clampString(input.description ?? "", 500);
    const notes = clampString(input.notes ?? input.description ?? "", 500);
    const accountId = input.accountId?.trim() || null;

    if (!isValidUuid(transactionId)) {
      return { success: false, error: (await serverT())("finance.actionErrors.validTransaction") };
    }
    if (!category) return { success: false, error: (await serverT())("finance.actionErrors.categoryRequired") };
    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, error: (await serverT())("payments.serverErrors.amountPositive") };
    }
    if (accountId && !isValidUuid(accountId)) {
      return { success: false, error: (await serverT())("finance.actionErrors.validAccount") };
    }

    const client = await createSupabaseServerClient();
    const { data: tx, error: fetchError } = await client
      .from("transactions")
      .select("id, account_id, source_type, source_id, reference_type")
      .eq("id", transactionId)
      .single();

    if (fetchError || !tx) {
      return { success: false, error: fetchError?.message || (await serverT())("finance.actionErrors.transactionNotFound") };
    }

    const sourceType = String(tx.reference_type || tx.source_type || "").trim();
    if (sourceType && LINKED_TRANSACTION_SOURCES.has(sourceType)) {
      return {
        success: false,
        error: (await serverT())("finance.actionErrors.transactionLinkedEdit"),
      };
    }

    const oldAccountId = (tx.account_id as string) || null;
    const patch: TablesUpdate<"transactions"> = {
      amount,
      category,
      notes,
      description,
      account_id: accountId,
    };

    const { error: updateError } = await client
      .from("transactions")
      .update(patch)
      .eq("id", transactionId);

    if (updateError) return { success: false, error: updateError.message };

    const reconciled = await reconcileAccounts(client, [oldAccountId, accountId]);
    if (!reconciled.success) return reconciled;

    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.transactionNotUpdated") };
  }
}

export async function deleteTransactionAction(transactionId: string): Promise<ActionResult> {
  try {
    await requireFinanceOrExpenseManageAction();
    if (!isValidUuid(transactionId)) {
      return { success: false, error: (await serverT())("finance.actionErrors.validTransaction") };
    }

    const client = await createSupabaseServerClient();
    const { data: tx, error: fetchError } = await client
      .from("transactions")
      .select("id, account_id, source_type, source_id, reference_type")
      .eq("id", transactionId)
      .single();

    if (fetchError || !tx) {
      return { success: false, error: fetchError?.message || (await serverT())("finance.actionErrors.transactionNotFound") };
    }

    const sourceType = String(tx.reference_type || tx.source_type || "").trim();
    if (sourceType && LINKED_TRANSACTION_SOURCES.has(sourceType)) {
      return {
        success: false,
        error:
          (await serverT())("finance.actionErrors.transactionLinkedDelete"),
      };
    }

    const { error: deleteError } = await client.from("transactions").delete().eq("id", transactionId);
    if (deleteError) return { success: false, error: deleteError.message };

    const reconciled = await reconcileAccounts(client, [tx.account_id]);
    if (!reconciled.success) return reconciled;

    return { success: true };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.transactionNotDeleted") };
  }
}

/**
 * CUR-2: one account's movements in its currency and in AZN, newest first. Read as the ledger is: with the
 * finance permission and only the accounts of the user's scope.
 */
export async function fetchAccountStatementAction(accountId: string): Promise<ActionResult<{ currency: string; rows: StatementRow[] }>> {
  try {
    const { profile } = await requirePermissionAction("can_view_finance");
    if (!isMultiCurrencyEnabled()) return { success: false, error: (await serverT())("currency.errors.disabled") };
    if (!isValidUuid(accountId)) return { success: false, error: (await serverT())("finance.actionErrors.validAccount") };
    const access = resolveEffectiveAccess(profile);
    const scope = access.scopes.allowed_financial_accounts;
    if (!access.isAdmin && scope.length > 0 && !scope.includes(accountId)) throw await actionAuthError("forbidden");
    const admin = await createSupabaseAdminClient();
    const [account, list, revaluations] = await Promise.all([
      admin.from("accounts").select("*").eq("id", accountId).maybeSingle(),
      admin.from("transactions").select("*").eq("account_id", accountId).order("created_at", { ascending: false }).limit(5000),
      admin.from("currency_revaluation_lines").select("id, reval_date, difference, rate").eq("account_id", accountId).eq("cancelled", false),
    ]);
    const error = account.error ?? list.error;
    if (error) return { success: false, error: error.message };
    const currency = accountCurrency(account.data);
    // Without the CUR-3 migration there are none.
    return { success: true, data: { currency, rows: accountStatement((list.data ?? []) as Record<string, unknown>[], currency, revaluations.data ?? []) } };
  } catch (err) {
    if (err instanceof ActionAuthError) return { success: false, error: err.message };
    return { success: false, error: err instanceof Error ? err.message : (await serverT())("finance.actionErrors.ledgerNotLoaded") };
  }
}
