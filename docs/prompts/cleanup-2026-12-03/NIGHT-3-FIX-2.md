# Overnight queue 3 (2026-12-03, Del asleep): FIX-2 small posting/data-integrity bugs found tonight

Check the available skills first, use every one that fits, and say in the PR which ones you used.
Never run SQL against production (.env.local points to prod). Local Postgres only.
Branch `saas/fix-2-entry-date-integrity` from latest origin/main. Migration
`supabase/migrations/20261217100000_entry_date_integrity.sql` (unique on main and open PRs #174-#177).
Use the LATEST definition of every function you redefine (check open PRs #174 VAT-1 and #176 FIX-1 too: if a function
is redefined there, do NOT touch it here, list it instead, so the PRs don't conflict).

1. Journal entry date at night: `create_journal_entry` (and any other place) uses the UTC date for "today"
   postings, so entries posted 00:00-04:00 Baku get the previous day while the document has the Baku date. Make
   "today" = `document_today()` (Baku) everywhere a journal date defaults to today. Check period lock, reports,
   and tests that may depend on the UTC date. Future postings only; add a read-only query that counts existing
   entries whose entry_date differs from their document's date (by month), so Del can decide about history.
2. `RAISE EXCEPTION 'x' USING ..., MESSAGE = ...` -> "RAISE option already specified: MESSAGE" in
   `process_invoice_payment_event` and the same pattern elsewhere (grep all latest definitions). Fix so the intended
   error code/message reaches the app (keep the error codes the app/i18n already maps).
3. Mojibake ('Æ\x8f' instead of 'Ə') in user-facing messages of latest function bodies (grep all; fix only text).
   If a function is redefined in #176, list it instead.
4. `invoice_amend_in_progress()` callers that rely on NULL: wrap with coalesce(…, false) where safe (skip ones
   redefined in #176, list them).
5. Sales official fields (`vat_mode`, `vat_amount`, `subtotal_amount`, `grand_total`, `is_official`) are written
   AFTER posting by `persistSaleOfficialFields`; if that call fails the invoice is posted without them. Make it
   atomic: either store them in the draft header before posting (as purchases do) or in the same RPC. Smallest
   safe change; prove with a test that a failure leaves nothing half-done.
6. Immediate purchase path (`process_purchase_receipt_event`) stores no VAT fields: if it is redefined in #176, do
   NOT change it here; write the exact proposed change in the PR as a follow-up.
- Whole-suite journal comparison with main (COA-2 style): differences only where expected (list them).
- Tests: supabase/tests/entry_date_integrity.sql in db-baseline.yml (pin the clock at 21:30 UTC to prove item 1);
  npm test, lint:ci (no new warnings), tsc, build, full SQL suite. Types handoff if the generator output changes.
- PR text Persian first, then English: what changed, before/after, tests, skills used, manual steps for Del,
  unrelated problems (list only).
After it: push and send me a short report plus the FULL PR body.
