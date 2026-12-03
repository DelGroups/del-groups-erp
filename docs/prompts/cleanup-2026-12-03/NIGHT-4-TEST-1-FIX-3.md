# Overnight queue 4 (2026-12-03, Del asleep): TEST-1 suite-order trap, then FIX-3 immediate purchase path

Check the available skills first, use every one that fits, say in each PR which ones you used.
Never run SQL against production. Local Postgres only. After each: push, send me a short report + FULL PR body.

## TEST-1: SQL suite tests must not leave stale function bodies (no app/DB behaviour change)
Branch `saas/test-1-suite-isolation` from latest origin/main. No migration.
- The tests you listed in FIX-2 (journal_entry_no.sql, imports_core.sql, imports_fx.sql, imports_posting.sql,
  gl_partner_tags.sql, partner_ledger_test.sql, and any other you find, incl. coa_roles.sql / VAT-1 re-applies)
  re-run older migrations and COMMIT them, so later tests in db-baseline.yml run against stale code.
- Fix the tests (run their re-applies inside a transaction that is rolled back, or re-apply the latest
  migrations after them, whichever is simplest and robust), so the DB after each test equals the DB before it.
- Add a CI guard: after the suite, compare a hash of every public function body (pg_get_functiondef) with the hash
  right after build-fresh; fail if they differ (list the changed functions).
- Prove: full suite green, and the guard fails on purpose if one test commits an old migration.
- Only test files, CI workflow and scripts/db. PR Persian then English.

## FIX-3: immediate purchase path (stacked on FIX-1, PR #176)
Branch `saas/fix-3-purchase-immediate-vat` from `origin/saas/fix-1-purchase-layers`. Migration
`supabase/migrations/20261218100000_purchase_immediate_fields.sql` (unique).
Apply the follow-up you proposed in the FIX-2 PR (#178) "Proposed follow-up for process_purchase_receipt_event":
official/VAT fields stored in the INSERT; submitPurchaseImmediate sends them in the header and drops the post-RPC
write; CURRENT_DATE -> document_today(); mojibake; the RAISE fixes in process_purchase_receipt_event AND
post_purchase_invoice_draft (latest = FIX-1 bodies). Test in supabase/tests (pin clock 21:30 UTC like FIX-2),
whole-suite journal comparison with the FIX-1 branch, npm test, lint:ci, tsc, build, full suite. Types handoff if
the generator output changes. PR Persian then English; note it is stacked on #176 (retarget after merge) and that
with VAT-1's switch on, the immediate path will now split VAT too.
