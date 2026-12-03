# COA-2: every posting reads its account from a role (no hard-coded account codes)

Check the available skills first, use every one that fits, and say in the PR which ones you used.

Read first: CLAUDE.md, AGENTS.md, docs/generalization/COA-standard-chart-proposal-2026-12-03.md, and the COA-1 PR
(#170, merged): `gl_account_roles`, `gl_account_for_role(text)`, `gl_account_code_for_role(text)`,
`src/lib/accounting/roles.ts`, `tests/coaRoles.test.mjs`.

Branch: `saas/coa-2-roles-wiring` from latest main. One PR. **Journal entries must stay byte-identical.**

## Goal
Remove every hard-coded GL account code from SQL functions and app code. Each place asks for a role
(`gl_account_for_role('ar_customers')`), so COA-3 can recode the chart to the national accounts by only changing
data. No posting, report or screen may change.

## Migration `supabase/migrations/20261210100000_coa_roles_wiring.sql`
(check the prefix is unique on main and open PRs.)
- `CREATE OR REPLACE` the LATEST definition of every function that contains a quoted account code (the list is
  in the COA-1 PR role table and the coaRoles static scan: post_sale_invoice_gl_journal, post_sale_cogs_journal,
  post_purchase_bill_gl_journal, post_cash_transaction, post_cash_transfer, post_owner_transaction,
  _post_payment_lines, create_partner_payment, post_partner_payment_gl_journal, coa_credit_for_cash_in,
  coa_debit_for_cash_out, gl_coa_for_payment_method, post_expense_internal, approve_expense_atomic,
  reimburse_expense_atomic, inventory_count_post, post_initial_balance_journal,
  set_customer/supplier_opening_balance_atomic, process_production_* events, receive/confirm_import_shipment,
  pay_import_payable, _imports_* helpers, _gl_partner_tag, check_partner_ledger_integrity, get_gl_pl_summary,
  guard checks a9/a10 and any other the scan finds).
- Copy each body exactly from its latest definition and change ONLY the code lookup: `resolve_gl_account_id('1200')`
  or `code = '1200'` becomes `gl_account_for_role('ar_customers')` (or `gl_account_code_for_role(...)` where a code
  string is really needed, e.g. report filters). Keep signatures, SECURITY DEFINER, search_path, grants and the
  SEC-2 permission checks (`_require_any_permission`) exactly as they are now.
- Report functions that sum two codes (e.g. get_gl_pl_summary reading 5000 and 5100) use both roles
  (`cogs`, `cogs_legacy`).
- If a function receives an account code as a parameter from the app, keep the parameter for compatibility but
  add a role-based path; list these in the PR.

## App
- Replace hard-coded codes with roles: PaymentDialog.tsx, PaymentFormModal.tsx, DocumentPaymentModal.tsx
  (`counterpartyCode` → a role, resolved server-side), src/lib/finance/ownerFunds.ts, src/lib/payments/paymentLines.ts
  (fx_gain/fx_loss), src/modules/imports/actions/reports.ts (goods_in_transit), src/lib/accounting.ts
  (`accountCode` stays accepted for compatibility; add `accountRole`). Move src/lib/accounting.ts into
  src/lib/accounting/ only if trivial; otherwise leave it and say so.
- Any unit test that asserts a literal code keeps passing (codes did not change); add role assertions next to it.

## Guard
- Extend tests/coaRoles.test.mjs: after this PR, the static scan must find ZERO quoted 4-digit account codes in
  the latest definitions of posting/report functions and in src/ (allow-list only: COA-1 seed rows, the template,
  tests). This keeps new hard-coded codes out in the future.

## Tests
- Same before/after comparison as COA-1: two fresh builds (scripts/db/build-fresh.sh --plain-postgres), one at
  main and one with this branch; run every posting scenario in the SQL suite (sales, purchases, partner
  payments, expenses incl. employee-paid and approval, imports full flow, production events, inventory count,
  opening balances, cash transfers, owner transactions, document date change); compare journal lines
  (account code, debit, credit, partner, memo, source) — must be identical. Put the counts in the PR.
- Missing role test: delete one role in a transaction and show the posting fails with `gl_role_missing:<role>`
  and nothing is written.
- Full SQL suite green, npm run lint:ci, npm test, npm run build green. Generated types: if any RPC signature
  changed, use the db-baseline artifact handoff like COA-1.

## PR text
Persian summary first, then English: what changed, the function list with role per function, the identical-lines
evidence, the guard test, skills used, unrelated problems found (list only). Manual step for Del after merge:
run `supabase/migrations/20261210100000_coa_roles_wiring.sql` in the SQL Editor, then this check (expected: 0):
```sql
select count(*) as functions_with_codes
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public'
  and p.prosrc ~ '''(1000|1100|1200|1300|1350|1360|1410|2100|2150|2400|2500|3000|3100|3900|4000|4100|4950|4960|4990|5000|5100|6100|6190|6250|6260)'''
  and p.proname not in ('gl_account_for_role','gl_account_code_for_role');
```
If the count is not 0, list the function names (the PR must explain any expected exception).
UI rules touched: none. Feature flag: not needed (no behaviour change).
