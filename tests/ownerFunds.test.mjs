// OWN-1: owner / founder money. The accounting rules (direction and counter account of each operation,
// balanced journal lines), the form validation, filters and totals, the flag, the gates of the actions and
// the route, the ledger locks, the migration's promises and the texts in az / en / ru. The database
// behaviour is checked by supabase/tests/owner_funds.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EMPTY_OWNER_FILTER,
  OWNER_KINDS,
  filterOwnerOperations,
  isOwnerKind,
  ownerCounterRole,
  ownerJournalLines,
  ownerKindDirection,
  ownerTotals,
  parseOwnerMoney,
  validateOwnerForm,
} from "../src/lib/finance/ownerFunds.ts";
import { isOwnerFundsEnabled } from "../src/lib/features/ownerFunds.ts";
import { formatReferenceTypeLabel } from "../src/lib/finance/unifiedLedger.ts";
import { azMessages, enMessages, ruMessages } from "../src/i18n/messages/index.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
// The codes COA-1 seeded for the roles (the database reads them from gl_account_roles).
const SEEDED = { cash: "1100", owner_capital: "3000", owner_loan: "2500", owner_drawings: "3100" };
const O = "11111111-1111-4111-8111-111111111111";
const ACC = "22222222-2222-4222-8222-222222222222";

test("the flag is off unless OWNER_FUNDS is true", () => {
  assert.equal(isOwnerFundsEnabled({}), false);
  assert.equal(isOwnerFundsEnabled({ OWNER_FUNDS: "true" }), true);
});

test("accounting: capital to 3000, owner loans to 2500 both ways, drawings to 3100; every entry balances", () => {
  assert.deepEqual(OWNER_KINDS, ["capital_in", "loan_in", "loan_repay", "drawing"]);
  assert.equal(ownerKindDirection("capital_in"), "in");
  assert.equal(ownerKindDirection("loan_in"), "in");
  assert.equal(ownerKindDirection("loan_repay"), "out");
  assert.equal(ownerKindDirection("drawing"), "out");
  assert.equal(ownerCounterRole("capital_in"), "owner_capital");
  assert.equal(ownerCounterRole("loan_in"), "owner_loan");
  assert.equal(ownerCounterRole("loan_repay"), "owner_loan");
  assert.equal(ownerCounterRole("drawing"), "owner_drawings");
  assert.deepEqual(ownerJournalLines("capital_in", 100, SEEDED), [{ code: "1100", debit: 100, credit: 0 }, { code: "3000", debit: 0, credit: 100 }]);
  assert.deepEqual(ownerJournalLines("loan_in", 50, SEEDED), [{ code: "1100", debit: 50, credit: 0 }, { code: "2500", debit: 0, credit: 50 }]);
  assert.deepEqual(ownerJournalLines("loan_repay", 20, SEEDED), [{ code: "2500", debit: 20, credit: 0 }, { code: "1100", debit: 0, credit: 20 }]);
  assert.deepEqual(ownerJournalLines("drawing", 10, SEEDED, "1110"), [{ code: "3100", debit: 10, credit: 0 }, { code: "1110", debit: 0, credit: 10 }]);
  for (const k of OWNER_KINDS) {
    const lines = ownerJournalLines(k, 7, SEEDED);
    assert.equal(lines.reduce((s, l) => s + l.debit, 0), lines.reduce((s, l) => s + l.credit, 0), k);
    assert.ok(["3000", "2500", "3100"].includes(SEEDED[ownerCounterRole(k)]));
  }
  assert.equal(isOwnerKind("gift"), false);
  // The SQL books the same accounts.
  const sql = read("supabase/migrations/20261201120000_owner_funds.sql");
  assert.match(sql, /CASE v_kind WHEN 'capital_in' THEN '3000' WHEN 'loan_in' THEN '2500' WHEN 'loan_repay' THEN '2500' ELSE '3100' END/);
});

const form = (over = {}) => ({ kind: "capital_in", ownerId: O, accountId: ACC, amount: "100", date: "2026-11-27", ...over });
const ctx = { accountBalance: 500, loanOutstanding: 300, today: "2026-11-27" };

test("the form checks kind, owner, account, amount, balance, loan and date", () => {
  assert.deepEqual(validateOwnerForm(form(), ctx), {});
  assert.equal(validateOwnerForm(form({ kind: null }), ctx).kind, "ownerFunds.errors.kindRequired");
  assert.equal(validateOwnerForm(form({ ownerId: null }), ctx).owner, "ownerFunds.errors.ownerRequired");
  assert.equal(validateOwnerForm(form({ accountId: null }), ctx).account, "ownerFunds.errors.accountRequired");
  assert.equal(validateOwnerForm(form({ amount: "0" }), ctx).amount, "ownerFunds.errors.amountPositive");
  assert.deepEqual(validateOwnerForm(form({ amount: "9000" }), ctx), {}, "money in has no balance limit");
  assert.equal(validateOwnerForm(form({ kind: "drawing", amount: "501" }), ctx).amount, "ownerFunds.errors.notEnough");
  assert.equal(validateOwnerForm(form({ kind: "loan_repay", amount: "301" }), ctx).amount, "ownerFunds.errors.moreThanLoan");
  assert.deepEqual(validateOwnerForm(form({ kind: "loan_repay", amount: "300" }), ctx), {});
  assert.equal(validateOwnerForm(form({ date: "2026-11-28" }), ctx).date, "ownerFunds.errors.futureDate");
  assert.equal(parseOwnerMoney("1 250,5"), 1250.5);
});

test("operations filter by kind, owner, status, dates and text; totals count posted only", () => {
  const rows = [
    { docNo: "TS-2026-000001", docDate: "2026-11-01", kind: "capital_in", ownerId: O, ownerName: "Del Founder", amount: 1000, status: "posted", notes: null },
    { docNo: "TS-2026-000002", docDate: "2026-11-05", kind: "loan_in", ownerId: O, ownerName: "Del Founder", amount: 500, status: "posted", notes: "for rent" },
    { docNo: "TS-2026-000003", docDate: "2026-11-10", kind: "loan_repay", ownerId: O, ownerName: "Del Founder", amount: 200, status: "cancelled", notes: null },
    { docNo: "TS-2026-000004", docDate: "2026-11-20", kind: "drawing", ownerId: "x", ownerName: "Second", amount: 100, status: "posted", notes: null },
  ];
  const f = (over) => filterOwnerOperations(rows, { ...EMPTY_OWNER_FILTER, ...over }).map((r) => r.docNo);
  assert.equal(f({}).length, 4);
  assert.deepEqual(f({ kind: "loan_in" }), ["TS-2026-000002"]);
  assert.equal(f({ ownerId: O }).length, 3);
  assert.equal(f({ status: "cancelled" }).length, 1);
  assert.deepEqual(f({ search: "rent" }), ["TS-2026-000002"]);
  assert.deepEqual(f({ search: "second" }), ["TS-2026-000004"]);
  assert.equal(f({ from: "2026-11-04", to: "2026-11-12" }).length, 2);
  assert.deepEqual(ownerTotals(rows), { capital_in: 1000, loan_in: 500, loan_repay: 0, drawing: 100, netIn: 1400 });
});

test("actions, route and ledger: flag first, the database does the work, owner rows are locked in the ledger", () => {
  const src = read("src/modules/accounting/actions/ownerFunds.ts");
  assert.match(src, /isOwnerFundsEnabled\(\)/);
  assert.match(src, /guard\("can_manage_finance"\)[\s\S]*post_owner_transaction/);
  assert.match(src, /cancel_owner_transaction/);
  assert.ok(!/\.from\("(transactions|owner_transactions)"\)\.(insert|update|delete)/.test(src));
  assert.match(read("src/app/finance/owner-funds/page.tsx"), /if \(!isOwnerFundsEnabled\(\)\) notFound\(\)/);
  assert.match(read("src/lib/actions/finance.ts"), /"owner_transaction",\n?\s*\]\)/);
  assert.match(read("src/modules/accounting/views/accounting.ts"), /LOCKED_SOURCES = \[[^\]]*"owner_transaction"/);
  assert.equal(formatReferenceTypeLabel("owner_transaction"), "Təsisçi əməliyyatı");
  assert.match(read("src/lib/shell/shell.ts"), /path: "\/finance\/owner-funds"[^}]*flag: "ownerFunds"/);
});

test("the migration: one transaction per operation, loan and balance checks, storno on cancel, nothing deleted", () => {
  const sql = read("supabase/migrations/20261201120000_owner_funds.sql");
  assert.match(sql, /require_permission\('can_manage_finance'\)/);
  assert.match(sql, /_owner_loan_outstanding\(v_owner\) \+ 0\.0001 < v_amount/);
  assert.match(sql, /'Kassa\/bank balansı kifayət etmir'/);
  assert.match(sql, /use_document_date\(v_date\)/);
  assert.match(sql, /'storno', v_row\.id/);
  assert.match(sql, /reverse_journal_entry/);
  assert.match(sql, /'TRANSFER',/, "owner money is neither income nor expense");
  assert.ok(!/DELETE FROM public\.(transactions|journal_entries|owner_transactions)/i.test(sql));
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261201120000_owner_funds/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/owner_funds\.sql/);
});

test("texts in az, en and ru", () => {
  for (const m of [azMessages, enMessages, ruMessages]) {
    assert.ok(m.nav.items.ownerFunds);
    for (const k of OWNER_KINDS) {
      assert.ok(m.ownerFunds[`kind_${k}`], k);
      assert.ok(m.ownerFunds[`help_${k}`], k);
    }
    for (const key of ["new", "owner", "account", "amount", "loanOutstanding", "entryIn", "entryOut", "coa_owner_capital", "coa_owner_loan", "coa_owner_drawings", "cancel", "cancelReason"]) assert.ok(m.ownerFunds[key], key);
    for (const key of ["kindRequired", "ownerRequired", "accountRequired", "notEnough", "moreThanLoan", "futureDate", "reasonRequired"]) assert.ok(m.ownerFunds.errors[key], key);
  }
  assert.ok(!/[А-Яа-я]/.test(JSON.stringify(azMessages.ownerFunds)), "no Cyrillic in az");
});
