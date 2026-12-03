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

// ── COA-5: founder operations the 1C way (FOUNDER_1C). The preview mirrors _post_owner_transaction_1c
//    (supabase/migrations/20261212100000_founder_1c_model.sql); supabase/tests/founder_1c.sql checks the database.
import {
  EMPTY_FOUNDER_OPEN,
  FOUNDER_FILTER_GROUPS,
  FOUNDER_KINDS,
  FOUNDER_KIND_GROUPS,
  OFFSET_FROM,
  OFFSET_TO,
  capitalSplit,
  drawingSplit,
  founderCashDirection,
  founderFilterGroup,
  founderJournalPreview,
  founderNet,
  founderOperationAmount,
  founderWarnings,
  offsetLimit,
  settlementAmount,
  validateFounderForm,
  withdrawalTotals,
} from "../src/lib/finance/ownerFunds.ts";
import { isFounder1cEnabled } from "../src/lib/features/founder1c.ts";

// National codes the COA-3 / COA-5 migrations give the roles.
const NAT = {
  cash: "221.00",
  owner_capital: "301.01",
  owner_capital_unpaid: "302.01",
  owner_loan: "504.01",
  owner_drawings: "217.01",
  loan_to_owner: "233.01",
  owner_receivable: "211.02",
  dividends_payable: "534.01",
  retained_earnings_prior: "343.01",
  sales_revenue: "601.01",
  vat_output: "521.01",
  cogs: "701.01",
  inventory_goods: "205.01",
  other_expense: "731.01",
};
const CASH = "221.05";
const open = (o = {}) => ({ ...EMPTY_FOUNDER_OPEN, ...o });
const j = (lines) => lines.map((l) => `${l.code}:${l.debit}/${l.credit}`).join(",");
const balanced = (lines) => Math.abs(lines.reduce((s, l) => s + l.debit - l.credit, 0)) < 0.005;
const G = "33333333-3333-4333-8333-333333333333";
const W = "44444444-4444-4444-8444-444444444444";

test("FOUNDER_1C is off unless true", () => {
  assert.equal(isFounder1cEnabled({}), false);
  assert.equal(isFounder1cEnabled({ FOUNDER_1C: "1" }), false);
  assert.equal(isFounder1cEnabled({ FOUNDER_1C: " TRUE " }), true);
});

test("11 kinds, each in one cash group and one filter group", () => {
  assert.equal(FOUNDER_KINDS.length, 11);
  assert.deepEqual(FOUNDER_KIND_GROUPS.flatMap((g) => g.kinds).sort(), [...FOUNDER_KINDS].sort());
  for (const k of FOUNDER_KINDS) assert.ok(FOUNDER_FILTER_GROUPS.includes(founderFilterGroup(k)), k);
  assert.equal(founderCashDirection("capital_register"), null);
  assert.equal(founderCashDirection("loan_out_return"), "in");
  assert.equal(founderCashDirection("dividend_pay"), "out");
  assert.equal(founderCashDirection("offset"), null);
});

test("journal preview: every money kind on its national codes, balanced", () => {
  const p = (kind, amount, o = open(), extra = {}) => founderJournalPreview({ kind, amount, ...extra }, o, NAT, CASH);
  const cases = {
    capital_register: "302.01:1000/0,301.01:0/1000",
    loan_in: `${CASH}:1000/0,504.01:0/1000`,
    loan_repay: `504.01:1000/0,${CASH}:0/1000`,
    loan_out: `233.01:1000/0,${CASH}:0/1000`,
    loan_out_return: `${CASH}:1000/0,233.01:0/1000`,
    dividend_declare: "343.01:1000/0,534.01:0/1000",
    dividend_pay: `534.01:1000/0,${CASH}:0/1000`,
    capital_in: `${CASH}:1000/0,301.01:0/1000`,
    drawing: `217.01:1000/0,${CASH}:0/1000`,
  };
  for (const [kind, want] of Object.entries(cases)) {
    const lines = p(kind, 1000);
    assert.equal(j(lines), want, kind);
    assert.ok(balanced(lines), kind);
  }
  // Without the account's own code the cash role's code is used.
  assert.equal(j(founderJournalPreview({ kind: "loan_in", amount: 5 }, open(), NAT)), "221.00:5/0,504.01:0/5");
});

test("capital pays 302 first, the excess to 301; a drawing takes 504 first, the rest to 217", () => {
  const o = open({ capitalUnpaid: 400, loanPayable: 300 });
  assert.deepEqual(capitalSplit(700, o), { unpaidPart: 400, newPart: 300 });
  assert.equal(j(founderJournalPreview({ kind: "capital_in", amount: 700 }, o, NAT, CASH)), `${CASH}:700/0,302.01:0/400,301.01:0/300`);
  assert.equal(j(founderJournalPreview({ kind: "capital_in", amount: 100 }, o, NAT, CASH)), `${CASH}:100/0,302.01:0/100`);
  assert.deepEqual(drawingSplit(500, o), { loanPart: 300, drawingPart: 200 });
  assert.equal(j(founderJournalPreview({ kind: "drawing", amount: 500 }, o, NAT, CASH)), `504.01:300/0,217.01:200/0,${CASH}:0/500`);
  assert.equal(j(founderJournalPreview({ kind: "drawing", amount: 200 }, o, NAT, CASH)), `504.01:200/0,${CASH}:0/200`);
  assert.deepEqual(drawingSplit(50, open()), { loanPart: 0, drawingPart: 50 });
});

test("goods taken: sale mode (receivable, revenue, VAT, cost) with settlement limits; free mode (expense)", () => {
  const lines = [
    { productId: G, warehouseId: W, quantity: 6, price: 20, unitCost: 13 },
    { productId: G, warehouseId: W, quantity: 2, price: 15, unitCost: 7 },
  ];
  assert.deepEqual(withdrawalTotals(lines, 18), { net: 150, vat: 27, cost: 92 });
  const sale = (settle, o) => founderJournalPreview({ kind: "product_withdrawal", amount: 0, mode: "sale", settle, lines, vatRate: 18 }, o, NAT);
  assert.equal(j(sale("debt", open({ loanPayable: 100 }))), "211.02:177/0,601.01:0/150,521.01:0/27,701.01:92/0,205.01:0/92");
  // Settled against the loan only up to what the company owes (100 of 177).
  assert.equal(settlementAmount(177, "loan", open({ loanPayable: 100 })), 100);
  assert.equal(j(sale("loan", open({ loanPayable: 100 }))), "211.02:177/0,601.01:0/150,521.01:0/27,701.01:92/0,205.01:0/92,504.01:100/0,211.02:0/100");
  assert.equal(j(sale("dividend", open({ dividendsPayable: 500 }))).endsWith("534.01:177/0,211.02:0/177"), true);
  assert.equal(settlementAmount(177, "dividend", open()), 0);
  assert.equal(j(sale("dividend", open())), "211.02:177/0,601.01:0/150,521.01:0/27,701.01:92/0,205.01:0/92");
  for (const s of ["debt", "loan", "dividend"]) assert.ok(balanced(sale(s, open({ loanPayable: 100, dividendsPayable: 50 }))), s);
  assert.equal(founderOperationAmount({ kind: "product_withdrawal", amount: 0, mode: "sale", lines, vatRate: 18 }), 177);
  // Free: expense at cost, VAT on the market value entered as the price.
  const free = founderJournalPreview({ kind: "product_withdrawal", amount: 0, mode: "free", lines, vatRate: 18 }, open(), NAT);
  assert.equal(j(free), "731.01:92/0,205.01:0/92,731.01:27/0,521.01:0/27");
  assert.ok(balanced(free));
  assert.equal(founderOperationAmount({ kind: "product_withdrawal", amount: 0, mode: "free", lines, vatRate: 18 }), 119);
  // A VAT-exempt company: no VAT lines.
  assert.equal(j(founderJournalPreview({ kind: "product_withdrawal", amount: 0, mode: "sale", lines, vatRate: 0 }, open(), NAT)), "211.02:150/0,601.01:0/150,701.01:92/0,205.01:0/92");
});

test("offset: Dt company debt / Kt founder debt, limited by both open balances", () => {
  const o = open({ drawings: 120, loanReceivable: 300, goodsReceivable: 40, loanPayable: 200, dividendsPayable: 90 });
  assert.equal(offsetLimit(o, "owner_drawings", "owner_loan"), 120);
  assert.equal(offsetLimit(o, "loan_to_owner", "dividends_payable"), 90);
  assert.equal(offsetLimit(open(), "owner_receivable", "owner_loan"), 0);
  assert.equal(j(founderJournalPreview({ kind: "offset", amount: 40, offsetFrom: "owner_receivable", offsetTo: "owner_loan" }, o, NAT)), "504.01:40/0,211.02:0/40");
  for (const from of OFFSET_FROM) for (const to of OFFSET_TO) assert.ok(balanced(founderJournalPreview({ kind: "offset", amount: 10, offsetFrom: from, offsetTo: to }, o, NAT)));
  assert.deepEqual(founderNet(o), { companyOwes: 290, founderOwes: 460, net: -170 });
});

test("the 1C form checks founder, account for money kinds only, open balances, offsets, goods lines, date", () => {
  const today = "2026-12-04";
  const base = { kind: "loan_in", ownerId: O, accountId: ACC, amount: "100", date: today, mode: "sale", settle: "debt", offsetFrom: null, offsetTo: null, lines: [] };
  const ctx = { accountBalance: 1000, open: open({ loanPayable: 50, loanReceivable: 30, dividendsPayable: 20, drawings: 10 }), today };
  assert.deepEqual(validateFounderForm(base, ctx), {});
  assert.deepEqual(validateFounderForm({ ...base, kind: "capital_register", accountId: null }, ctx), {});
  assert.equal(validateFounderForm({ ...base, accountId: null }, ctx).account, "ownerFunds.errors.accountRequired");
  assert.equal(validateFounderForm({ ...base, kind: "loan_repay", amount: "51" }, ctx).amount, "ownerFunds.errors.moreThanLoan");
  assert.equal(validateFounderForm({ ...base, kind: "loan_out_return", amount: "31" }, ctx).amount, "ownerFunds.f1c.errors.moreThanLent");
  assert.equal(validateFounderForm({ ...base, kind: "dividend_pay", amount: "21" }, ctx).amount, "ownerFunds.f1c.errors.moreThanDividend");
  assert.equal(validateFounderForm({ ...base, kind: "drawing", amount: "1001" }, ctx).amount, "ownerFunds.errors.notEnough");
  const off = { ...base, kind: "offset", accountId: null, offsetFrom: "owner_drawings", offsetTo: "dividends_payable" };
  assert.deepEqual(validateFounderForm({ ...off, amount: "10" }, ctx), {});
  assert.equal(validateFounderForm({ ...off, amount: "11" }, ctx).amount, "ownerFunds.f1c.errors.moreThanOffset");
  assert.equal(validateFounderForm({ ...off, offsetFrom: null }, ctx).offsetFrom, "ownerFunds.f1c.errors.offsetFromRequired");
  const goods = { ...base, kind: "product_withdrawal", accountId: null, amount: "" };
  assert.equal(validateFounderForm(goods, ctx).lines, "ownerFunds.f1c.errors.linesRequired");
  assert.equal(validateFounderForm({ ...goods, lines: [{ productId: G, warehouseId: null, quantity: 1, price: 1, unitCost: 0 }] }, ctx).lines, "ownerFunds.f1c.errors.linesRequired");
  assert.deepEqual(validateFounderForm({ ...goods, lines: [{ productId: G, warehouseId: W, quantity: 1, price: 0, unitCost: 0 }] }, ctx), {});
  assert.equal(validateFounderForm({ ...base, date: "2026-12-05" }, ctx).date, "ownerFunds.errors.futureDate");
  assert.equal(validateFounderForm({ ...base, ownerId: null }, ctx).owner, "ownerFunds.errors.ownerRequired");
});

test("warnings: interest-free loan, dividend withholding tax", () => {
  assert.deepEqual(founderWarnings("loan_in"), ["ownerFunds.f1c.warn.interestFree"]);
  assert.deepEqual(founderWarnings("dividend_pay"), ["ownerFunds.f1c.warn.dividendTax"]);
  assert.deepEqual(founderWarnings("drawing"), []);
});

test("COA-5 wiring: flag first, model '1c' sent, old path untouched, migration promises", () => {
  const src = read("src/modules/accounting/actions/ownerFunds.ts");
  assert.match(src, /isFounder1cEnabled\(\)/);
  assert.match(src, /model: "1c"/);
  assert.match(read("src/app/finance/owner-funds/page.tsx"), /founder1c=\{isFounder1cEnabled\(\)\}/);
  assert.ok(!/@\/modules\/inventory/.test(read("src/modules/accounting/components/ownerFunds/FounderFundsBody.tsx")), "lots come in as a slot");
  const sql = read("supabase/migrations/20261212100000_founder_1c_model.sql");
  assert.match(sql, /IF COALESCE\(p_payload ->> 'model', ''\) = '1c' THEN\n\s*RETURN public\._post_owner_transaction_1c\(p_payload\);/);
  assert.match(sql, /IF v_o\.model = '1c' THEN\n\s*RETURN public\._cancel_owner_transaction_1c/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\._post_owner_transaction_1c\(JSONB\) FROM PUBLIC, anon, authenticated;/);
  assert.match(sql, /require_permission\('can_manage_finance'\)/);
  assert.match(sql, /use_document_date\(v_date\)/);
  assert.match(sql, /_fifo_consume_for_document/);
  assert.match(sql, /build_and_validate_sale_stock_demand/);
  assert.ok(!/DELETE FROM public\.(transactions|journal_entries|owner_transactions)/i.test(sql));
  assert.ok(!/'(3000|2500|3100|1100)'/.test(sql.replace(/--[^\n]*/g, "")), "roles, not old codes");
  assert.match(read("supabase/scripts/tenant1_preflight.sql"), /20261212100000_founder_1c_model/);
  assert.match(read(".github/workflows/db-baseline.yml"), /supabase\/tests\/founder_1c\.sql/);
});

test("COA-5 texts in az, en and ru", () => {
  for (const m of [azMessages, enMessages, ruMessages]) {
    const f = m.ownerFunds.f1c;
    for (const k of FOUNDER_KINDS) {
      assert.ok(f[`kind_${k}`], k);
      assert.ok(f[`help_${k}`], k);
    }
    for (const g of ["in", "out", "none"]) assert.ok(f[`group_${g}`], g);
    for (const g of FOUNDER_FILTER_GROUPS) assert.ok(f[`fgroup_${g}`], g);
    for (const k of OFFSET_FROM) assert.ok(f[`from_${k}`], k);
    for (const k of OFFSET_TO) assert.ok(f[`to_${k}`], k);
    for (const k of ["main", "vat", "cost", "inventory", "settlement"]) assert.ok(f[`memo_${k}`], k);
    for (const k of ["interestFree", "dividendTax"]) assert.ok(f.warn[k], k);
    for (const k of ["linesRequired", "moreThanLent", "moreThanDividend", "offsetFromRequired", "offsetToRequired", "moreThanOffset", "polywood"]) assert.ok(f.errors[k], k);
    assert.deepEqual(Object.keys(f).sort(), Object.keys(enMessages.ownerFunds.f1c).sort());
  }
  assert.equal(azMessages.ownerFunds.f1c.kind_capital_register, "Kapitalın qeydiyyatı");
  assert.ok(!/[А-Яа-я]/.test(JSON.stringify(azMessages.ownerFunds.f1c)), "no Cyrillic in az");
});
