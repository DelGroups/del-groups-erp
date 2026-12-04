# I18N-1: hardcoded Azerbaijani UI text -> src/i18n (no visible change in az)

Check the available skills first, use every one that fits, say in the PR which ones you used.
Never touch production. Branch `saas/i18n-1-hardcoded-text` from latest origin/main. No migration.

Goal (AUDIT-1 finding: ~83 files with hardcoded Azeri text): every user-visible string goes through src/i18n
(CLAUDE.md rule 8), so en/ru users see their language. In Azerbaijani the screen must look EXACTLY the same
(same text, same punctuation) — this is not a visual change.

Scope of this PR (keep it reviewable): the modules most used by staff: sales, purchases, finance/accounting,
inventory/warehouse, partners. Leave the rest for I18N-2 and list the remaining files with counts in the PR.
- Find candidates with a script (Azerbaijani letters ə ı ö ü ğ ç ş Ə İ etc. in JSX text, string props like
  title/placeholder/label/aria-label, toast/error messages, column headers). Ignore comments, test fixtures,
  SQL, data values, i18n files themselves.
- Reuse existing keys when the same text exists; new keys follow the existing naming in src/i18n.
- Add en and ru translations (accounting terms: use standard terms, e.g. ƏDV = VAT / НДС).
- Add a unit test / lint guard that fails when NEW hardcoded Azerbaijani text appears in the migrated folders
  (allowlist for the rest until I18N-2).
- Do not change component structure, styling or behaviour.
- Checks: npm test, lint:ci (no new warnings), tsc, build. A quick before/after screenshot of 3 key screens in
  az (sales invoice form, purchase list, partner card) to prove nothing changed visually, if you can run the app
  locally WITHOUT production data (skip and say so if not possible; never point at prod).
- PR text Persian first, then English: what moved, counts per module, remaining files, tests, skills used,
  UI rules touched (TXT-*), manual steps (none expected).

IMPORTANT: Del is merging PRs #174-#180 this morning. If I send you a conflict/retarget task, pause this, do it,
then come back.
