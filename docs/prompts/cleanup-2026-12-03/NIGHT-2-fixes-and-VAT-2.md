# Overnight queue 2 (2026-12-03, Del asleep): FIX-1 test + purchase fixes, then VAT-2

Check the available skills first, use every one that fits, and say in each PR which ones you used.
Never run SQL against production (.env.local points to prod: never use it for DB work). Local Postgres only.
After each: push the branch and send the cloud thread a short report plus the FULL PR body.

---------------------------------------------------------------------------------------------------------------

## FIX-1: invoice_payment_date test + purchase posting bugs found in VAT-1

Branch `saas/fix-1-purchase-layers` from latest origin/main. Migration only if needed:
`supabase/migrations/20261215100000_purchase_layer_fixes.sql` (check prefix is unique on main and open PRs #174 #175).

1. `supabase/tests/invoice_payment_date.sql` fails every day 20:00-24:00 UTC (Baku date vs UTC date). Fix the TEST
   (or the function if the function is wrong: say which) so it passes at any hour. Prove it with faketime or by
   pinning the clock in the test (set a fixed timestamp both before and after 20:00 UTC).
2. `post_purchase_invoice_draft` creates one FIFO layer per product at the LAST line's price when a product is on
   several lines. Fix: one layer per line (or a weighted layer per product: choose the one that matches how sales
   consume layers and say why). Only future postings; no re-posting of old data. Add a read-only query in the PR
   that lists existing purchases affected (count + total cost difference) so Del can decide about history.
3. Purchase additional expenses: investigate if they are counted twice (in total_amount -> 205.01 AND as a cash
   expense by `apply_document_additional_expenses` when paid immediately). Write the exact flow in the PR with a
   sample from the SQL suite (journal lines). If it IS double-counted, fix it so they are booked once (inventory
   cost, i.e. 205.01, and into the FIFO layers proportionally by line value), future postings only, with an affected
   list query for history. If it is NOT double-counted, say so and change nothing.
4. These are bug fixes to postings; no flag, but every changed posting must be shown in the PR (before/after lines)
   and the whole-suite journal comparison with main must show differences ONLY in the cases fixed (list them).
- Tests: extend supabase/tests (new purchase_layer_fixes.sql in db-baseline.yml), npm test, lint:ci (no new
  warnings), tsc, build, full SQL suite (now 54/54 expected).
- PR text Persian first, then English; manual steps for Del.

---------------------------------------------------------------------------------------------------------------

## VAT-2: ƏDV deposit account, VAT to budget, monthly offset (stacked on VAT-1, behind VAT_GL)

Branch `saas/vat-2-deposit-settlement` from `origin/saas/vat-1-gl-split` (PR #174, not merged yet; the PR will be
based on that branch and retargeted to main after #174 merges). Migration
`supabase/migrations/20261216100000_vat_settlement.sql` (unique prefix).

Read first: the VAT-1 PR body (section 2), `accounts.is_vat_account`, `allocateOfficialPaymentSplit`,
`gl_coa_for_cash_account`, expense posting with a VAT account, period lock, owner-funds/COA-5 RPC style
(idempotency key, `_require_any_permission`, audit row).

Accounting (AZ / 1C practice; use finance:journal-entry):
- The ƏDV deposit account stays a treasury account flagged `is_vat_account`; its GL line is its own 223 sub-account
  (already true). Add role `vat_deposit` only if a posting needs it without a chosen account; otherwise say why not.
- New operation table `vat_settlements` (kind, period month, date, amount, cash account, notes, journal id, status,
  idempotency key, created_by) with RLS like other finance tables.
  - `offset` (monthly input VAT offset): Dt 521.01 / Kt 241.01, amount = min(open 521.01 credit, open 241.01 debit)
    for that month by default, editable down, never above either open balance.
  - `pay_budget` (VAT paid to the state budget from the deposit account): Dt 521.01 / Kt cash (deposit sub-account),
    checked against the deposit account balance and the open 521.01 balance.
  - `refund` is NOT in scope (list it as later).
- RPCs (SECURITY DEFINER, `can_manage_finance`, period lock, no future dates, idempotent, audit row, revoked from
  anon): `vat_settlement_preview(month)`, `vat_settlement_post(...)`, `vat_settlement_cancel(id, reason)` (reversal),
  `vat_month_summary(from, to)` returning per month: output VAT (521 credits from sales), input VAT (241 debits),
  offsets, paid to budget, open payable, open receivable (input not yet offset). Must equal the GL.
- All of it works only when `vat_gl_enabled()` is true; otherwise the RPCs raise `vat_gl_disabled`.

UI (behind app flag `VAT_GL`, admin / can_manage_finance, flag off -> 404, not in menu):
- Page `/finance/vat` built ONLY from existing components exactly like COA-4 / owner funds (PageLayout or
  SettingsV2Page pattern used by finance pages, PageHeader, Toolbar, StandardGrid, Dialog, Field, Combobox,
  DateField, Button, Chip, ConfirmDialog). Tokens only, az/en/ru strings, docs/ui-standard.md (list rule ids).
- Grid = `vat_month_summary`; actions per month "Offset input VAT" and "Pay VAT to budget" (dialog with a read-only
  journal preview grid computed by a pure function in src/lib/finance/vatSettlement.ts that tests also use);
  operations list with cancel.
- A small read-only block showing `vat_gl_history_gap()` per month (from VAT-1).

Tests: supabase/tests/vat_settlement.sql (in db-baseline.yml): disabled switch -> vat_gl_disabled; offset limits;
pay limits (deposit balance, open payable); cancel reverses; summary equals GL; permissions; anon no execute;
audit rows. tests/vatSettlement.test.mjs for the preview function and validators. npm test, lint:ci (no new
warnings), tsc, build, full SQL suite. Types: say if they need the handoff.
PR text Persian first, then English: what changed, posting table, flag behaviour, UI rules + exceptions, skills
used, tests, manual steps for Del (migration after VAT-1's; flags only after Del decides), unrelated problems.
