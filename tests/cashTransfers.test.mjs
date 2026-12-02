// TR-1: money transfers between cash and bank accounts. The pure helpers (direction of a leg, dialog
// validation, list filters and totals), balances with transfer rows (income / expense totals unchanged),
// the flag, the gates of the actions and routes, the migration's promises and the texts in az / en / ru.
// The database behaviour is checked by supabase/tests/cash_transfers.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  cashTransferHref,
  filterTransfers,
  parseTransferMoney,
  transferDirection,
  transferSignedAmount,
  transferTotals,
  validateTransferForm,
} from "../src/lib/finance/cashTransfer.ts";
import { computeAccountLedgerBalances, formatReferenceTypeLabel, mapUnifiedLedgerRow, summarizeUnifiedLedger } from "../src/lib/finance/unifiedLedger.ts";
import { isCashTransfersEnabled } from "../src/lib/features/cashTransfers.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

test("the flag is off unless CASH_TRANSFERS is true", () => {
  assert.equal(isCashTransfersEnabled({}), false);
  assert.equal(isCashTransfersEnabled({ CASH_TRANSFERS: "1" }), false);
  assert.equal(isCashTransfersEnabled({ CASH_TRANSFERS: " TRUE " }), true);
});

test("a transfer leg's direction comes from its legacy type; old rows without one move nothing", () => {
  assert.equal(transferDirection("Mədaxil"), "in");
  assert.equal(transferDirection("Məxaric"), "out");
  assert.equal(transferDirection("MÉ™daxil"), "in", "the broken legacy encoding still reads");
  assert.equal(transferDirection("transfer"), null);
  assert.equal(transferDirection(null), null);
  assert.equal(transferSignedAmount("Mədaxil", 50), 50);
  assert.equal(transferSignedAmount("Məxaric", 50), -50);
  assert.equal(transferSignedAmount("transfer", 50), 0);
});

test("balances move with transfer legs; income and expense totals do not", () => {
  const rows = [
    { id: "1", type: "Mədaxil", unified_type: "INCOME", amount: 1000, account_id: A },
    { id: "2", type: "Məxaric", unified_type: "TRANSFER", amount: 300, account_id: A },
    { id: "3", type: "Mədaxil", unified_type: "TRANSFER", amount: 300, account_id: B },
    { id: "4", type: "Məxaric", unified_type: "EXPENSE", amount: 2.5, account_id: A },
    { id: "5", type: "transfer", unified_type: "TRANSFER", amount: 999, account_id: B },
  ].map(mapUnifiedLedgerRow);
  const [a, b] = computeAccountLedgerBalances([{ id: A, code: "K", name: "Kassa", type: "Kassa", balance: 697.5 }, { id: B, code: "B", name: "Bank", type: "Bank", balance: 300 }], rows);
  assert.equal(a.ledger_balance, 697.5);
  assert.equal(a.transfer_out_total, 300);
  assert.equal(a.income_total, 1000);
  assert.equal(a.expense_total, 2.5);
  assert.equal(b.ledger_balance, 300, "the old direction-less transfer row stays at 0");
  assert.equal(b.transfer_in_total, 300);
  const summary = summarizeUnifiedLedger(rows);
  assert.deepEqual(summary, { totalIncome: 1000, totalExpense: 2.5, netBalance: 997.5 }, "transfers are not income or expense");
  assert.equal(formatReferenceTypeLabel("cash_transfer"), "Hesablararası köçürmə");
});

const form = (over = {}) => ({ fromAccountId: A, toAccountId: B, amount: "100", fee: "", date: "2026-11-27", ...over });
const ctx = { sourceBalance: 500, today: "2026-11-27" };

test("the dialog checks both accounts, the amount, the fee, the balance and the date", () => {
  assert.deepEqual(validateTransferForm(form(), ctx), {});
  assert.equal(validateTransferForm(form({ fromAccountId: null }), ctx).from, "cashTransfers.errors.fromRequired");
  assert.equal(validateTransferForm(form({ toAccountId: null }), ctx).to, "cashTransfers.errors.toRequired");
  assert.equal(validateTransferForm(form({ toAccountId: A }), ctx).to, "cashTransfers.errors.sameAccount");
  assert.equal(validateTransferForm(form({ amount: "0" }), ctx).amount, "cashTransfers.errors.amountPositive");
  assert.equal(validateTransferForm(form({ amount: "abc" }), ctx).amount, "cashTransfers.errors.amountPositive");
  assert.equal(validateTransferForm(form({ amount: "" }), ctx).amount, "cashTransfers.errors.amountPositive");
  assert.equal(validateTransferForm(form({ fee: "-1" }), ctx).fee, "cashTransfers.errors.feeNonNegative");
  assert.equal(validateTransferForm(form({ amount: "499", fee: "2" }), ctx).amount, "cashTransfers.errors.notEnough", "amount and fee together");
  assert.deepEqual(validateTransferForm(form({ amount: "498", fee: "2" }), ctx), {});
  assert.deepEqual(validateTransferForm(form({ amount: "1 000,50" }), { ...ctx, sourceBalance: 2000 }), {}, "spaces and a comma are read");
  assert.equal(validateTransferForm(form({ date: "2026-11-28" }), ctx).date, "cashTransfers.errors.futureDate");
  assert.deepEqual(validateTransferForm(form({ date: "2025-01-01" }), ctx), {}, "back-dated is allowed (the database checks the period)");
  assert.equal(validateTransferForm(form({ date: "" }), ctx).date, "cashTransfers.errors.dateRequired");
  assert.deepEqual(validateTransferForm(form(), { ...ctx, sourceBalance: null }), {}, "unknown balance: the database decides");
  assert.equal(parseTransferMoney("12,345"), 12.35);
  assert.equal(parseTransferMoney(""), 0);
});

test("the list filters by number or note, account (either side), status and dates; totals count posted only", () => {
  const rows = [
    { transferNo: "KT-2026-000001", transferDate: "2026-11-01", fromAccountId: A, toAccountId: B, amount: 100, fee: 1, status: "posted", notes: "rent" },
    { transferNo: "KT-2026-000002", transferDate: "2026-11-10", fromAccountId: B, toAccountId: A, amount: 50, fee: 0, status: "cancelled", notes: null },
    { transferNo: "KT-2026-000003", transferDate: "2026-11-20", fromAccountId: B, toAccountId: "x", amount: 25.5, fee: 0.5, status: "posted", notes: "" },
  ];
  const base = { search: "", status: "all", accountId: null, from: null, to: null };
  assert.equal(filterTransfers(rows, base).length, 3);
  assert.deepEqual(filterTransfers(rows, { ...base, search: "rent" }).map((r) => r.transferNo), ["KT-2026-000001"]);
  assert.deepEqual(filterTransfers(rows, { ...base, search: "000003" }).map((r) => r.transferNo), ["KT-2026-000003"]);
  assert.equal(filterTransfers(rows, { ...base, accountId: A }).length, 2);
  assert.equal(filterTransfers(rows, { ...base, status: "cancelled" }).length, 1);
  assert.equal(filterTransfers(rows, { ...base, from: "2026-11-05", to: "2026-11-15" }).length, 1);
  assert.deepEqual(transferTotals(rows), { amount: 125.5, fee: 1.5, count: 2 });
  assert.equal(cashTransferHref(A), `/cash-bank/transfers/${A}`);
});

test("actions: flag first, then the permission; writes go through the database functions only", () => {
  const src = read("src/modules/accounting/actions/cashTransfers.ts");
  assert.match(src, /"use server"/);
  assert.match(src, /isCashTransfersEnabled\(\)/);
  assert.match(src, /requirePermissionAction\(permission/);
  assert.match(src, /requireFlag\("can_manage_finance"\)[\s\S]*post_cash_transfer/);
  assert.match(src, /cancel_cash_transfer/);
  assert.ok(!/\.from\("transactions"\)\.(insert|update|delete)/.test(src), "never writes cash rows directly");
  assert.ok(!/createSupabaseAdminClient\(\)\)\.rpc/.test(src), "posts with the user's session");
  for (const route of ["src/app/cash-bank/transfers/page.tsx", "src/app/cash-bank/transfers/[id]/page.tsx"]) {
    assert.match(read(route), /if \(!isCashTransfersEnabled\(\)\) notFound\(\)/);
  }
});

test("the ledger locks transfer legs and names them", () => {
  assert.match(read("src/lib/actions/finance.ts"), /LINKED_TRANSACTION_SOURCES = new Set\(\[[\s\S]*"cash_transfer"/);
  const views = read("src/modules/accounting/views/accounting.ts");
  assert.match(views, /LOCKED_SOURCES = \[[^\]]*"cash_transfer"/);
  assert.match(views, /LEDGER_SOURCES = \[[^\]]*"cash_transfer"/);
});

test("the migration: one atomic function, storno on cancel, guard on legs, no deletes, scoped grants", () => {
  const sql = read("supabase/migrations/20261201100000_cash_transfers.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.post_cash_transfer\(p_payload JSONB\)/);
  assert.match(sql, /require_permission\('can_manage_finance'\)/);
  assert.match(sql, /ORDER BY id FOR UPDATE/, "accounts locked in id order");
  assert.match(sql, /use_document_date\(v_date\)/);
  assert.match(sql, /'storno', v_row\.id/);
  assert.match(sql, /reverse_journal_entry/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON public\.transactions/);
  assert.ok(!/DELETE FROM public\.(transactions|journal_entries|cash_transfers)/i.test(sql), "nothing is deleted");
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.post_cash_transfer\(JSONB\) FROM PUBLIC, anon/);
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261201100000_cash_transfers/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/cash_transfers\.sql/);
});

test("every text in az, en and ru; the menu item only with the flag", () => {
  for (const m of [azMessages, enMessages, ruMessages]) {
    assert.ok(m.nav.items.cashTransfers);
    for (const key of ["new", "fromThisAccount", "dialogTitle", "from", "to", "amount", "fee", "submit", "saved", "cancel", "cancelReason", "status_posted", "status_cancelled"]) {
      assert.ok(m.cashTransfers[key], key);
    }
    for (const key of ["fromRequired", "toRequired", "sameAccount", "amountPositive", "feeNonNegative", "notEnough", "futureDate", "reasonRequired"]) {
      assert.ok(m.cashTransfers.errors[key], key);
    }
  }
  assert.ok(!/[А-Яа-я]/.test(JSON.stringify(azMessages.cashTransfers)), "no Cyrillic in az");
  const shell = read("src/lib/shell/shell.ts");
  assert.match(shell, /path: "\/cash-bank\/transfers"[^}]*flag: "cashTransfers"/);
});
