# پاک‌سازی مرحله ۱: امنیت، CI و تایپ‌ها (همه‌ی پرامپت‌ها به ترتیب)

تاریخ: ۲۰۲۶-۱۲-۰۳ · بر اساس گزارش `generalization/AUDIT-1-system-review-2026-12-03.md` و تصمیم‌های Del.

## روش اجرا

- پرامپت‌ها را **به ترتیب** و هر کدام در یک جلسه‌ی Claude Code روی PC جدید اجرا کن (thread «Run ERP prompts on new PC»).
- هر پرامپت یک branch و یک PR می‌سازد. Del خودش PR را باز و merge می‌کند.
- هیچ پرامپتی به دیتابیس production وصل نمی‌شود. تست‌ها روی Postgres محلی اجرا می‌شوند.
- SQL را Del خودش در SQL Editor اجرا می‌کند، به همان ترتیبی که در PR نوشته شده.

| # | پرامپت | branch | SQL روی production؟ |
|---|---|---|---|
| 1 | SEC-1 بستن توابع برای کاربر لاگین‌نکرده | `saas/sec-revoke-anon` | بله، یک فایل |
| 2 | CI-1 تست خودکار روی هر PR + صفر کردن خطاهای lint | `saas/erp-ci` | نه |
| 3 | TYPES-1 تولید تایپ دیتابیس از اسکیمای کامل | `saas/db-types` | نه |
| 4 | TYPES-2 رفع خطاهای تایپ (چند بار، ماژول به ماژول) | `saas/types-<module>` | نه |
| 5 | TYPES-3 خاموش کردن `ignoreBuildErrors` | `saas/types-strict` | نه |
| 6 | SEC-2 چک مجوز در توابع نویسنده + حذف توابع مرده | `saas/sec-function-auth` | بله، یک فایل |

## کارهای دستی Del

- **بعد از SEC-1:** اجرای فایل SQL در SQL Editor، و بعد یک query کوچک برای تأیید (داخل PR نوشته شده).
- **بعد از CI-1:** در GitHub، در Settings، بخش Branches، یک قانون برای `main` بساز و «Require status checks» را با چک `erp-ci` روشن کن. [لینک مستقیم](https://github.com/delgroups/del-groups-erp/settings/branches)
- اگر شرکت آزمایشی (tenant) در SaaS هست: اجرای workflow `tenant-migrations` بعد از هر SQL، اول با dry run.

## تصمیم فنی که در CI-1 گرفته شده (برای اطلاع Del)

- قانون جدید React به نام `react-hooks/set-state-in-effect` در ۱۱۰ جا خطا می‌دهد. رفع درستش بازنویسی منطق صفحه‌هاست، و این بهتر است همراه با یکپارچه‌سازی UI انجام شود.
- برای همین در CI-1 این یک قانون موقتاً «هشدار» می‌شود و تعداد هشدارها قفل می‌شود، یعنی نمی‌تواند بیشتر شود.
- بقیه‌ی خطاها، از جمله ۸ باگ واقعی `rules-of-hooks`، همان‌جا رفع می‌شوند.

---

## SEC-1: بستن توابع دیتابیس برای کاربر لاگین‌نکرده

```text
First, check the available skills and use every one that fits this task; at the end, say which skills you used.

Task SEC-1: stop the anon role (not logged in) from executing functions in the public schema.

Read CLAUDE.md, AGENTS.md and supabase/baseline/README.md first. Work on a new branch saas/sec-revoke-anon from the latest main.

Background (from an audit of baseline + all migrations built on a local Postgres):
- 216 functions in schema public are executable by role anon; 99 of them are SECURITY DEFINER and not trigger functions, so anyone with the public anon key can call them through /rest/v1/rpc/<name> without logging in, and they bypass RLS.
- 22 of those write data with no permission check, e.g. delete_document_cash_transactions, create_manual_expense_transaction, post_cash_transaction (both overloads), post_sale, void_sale_invoice, void_purchase_invoice, revert_purchase_stock, merge_partners, refresh_customer_ar_balance, refresh_supplier_ap_balance, process_mixed_dimensional_sale, rollback_mixed_dimensional_sale, complete_custom_production_delivery_atomic, create_product_with_bom_atomic, next_*_doc_no, log_erp_event, rate_supplier_delivery, create_safety_stock_request.
- The grants come from supabase/baseline/11_grants.sql, which mirrors production: many functions have explicit "grant execute ... to anon" and "to public".
- 7 SECURITY DEFINER functions have no fixed search_path: _apply_table_rls(regclass,text,text,text), check_payment_permissions(uuid,text), post_cash_transaction(jsonb), post_sale(uuid,uuid,uuid,uuid,jsonb,numeric,text), void_sale_invoice(uuid), complete_custom_production_delivery_atomic(uuid,uuid), void_purchase_invoice(uuid).

What to build:
1. First, find every place the app calls a database function while the user is NOT logged in: login, forgot-password, update-password, auth callback, /api/public-config, the tenant resolution in src/lib/tenant and src/proxy.ts, the control panel (control-panel/) and any GitHub workflow or cron route that uses the anon key. Do not guess; grep for .rpc( and list each call with the client it uses (browser anon client, server user client, service-role admin client). Put this list in the PR description. I expect the list of anon-needed functions to be empty or very short.
2. Write ONE migration supabase/migrations/20261205100000_revoke_anon_function_execute.sql. Check ls supabase/migrations and the open PRs first; if that prefix is taken, pick the next free one. The migration must:
   a. In a DO block, loop over every function in schema public (pg_proc join pg_namespace) and run REVOKE EXECUTE ON FUNCTION ... FROM PUBLIC, anon. Use pg_get_function_identity_arguments so overloads are handled.
   b. GRANT EXECUTE to authenticated and service_role on every function that is not a trigger function. Keep the existing grants for trigger functions unchanged apart from anon/public.
   c. Re-grant anon only for the allowlist from step 1 (keep the allowlist as an array at the top of the migration, with a comment per entry saying why).
   d. ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon; for the roles that create functions (postgres, and supabase_admin if it exists; guard with IF EXISTS checks so it also runs on plain Postgres).
   e. ALTER FUNCTION ... SET search_path = public, pg_temp for the 7 functions listed above (use their exact signatures; skip with a NOTICE if one no longer exists).
   f. Be idempotent: running it twice must not fail.
3. Add supabase/tests/function_grants.sql: it fails (RAISE EXCEPTION) if any non-trigger function in public is executable by anon and not in the allowlist, or if any SECURITY DEFINER function lacks a search_path setting. Wire it into .github/workflows/db-baseline.yml so it runs after scripts/db/build-fresh.sh. Make sure the existing supabase/tests/rls_and_audit.sql still passes.
4. Do not edit supabase/baseline/*.sql by hand (they are generated). Do not change any function body in this task.
5. Test locally: scripts/db/build-fresh.sh --plain-postgres into a local Postgres 17, run the migration a second time, run supabase/tests/*.sql. Then run npm run lint, npm test, npm run build. If supabase CLI and Docker are available, also run supabase start, apply the migration, and check that an anon REST call to /rest/v1/rpc/delete_document_cash_transactions now returns 401/permission denied, while a logged-in user can still open the sales, purchases, cash and payments pages. Never use the production URL or keys for this.
6. PR description (CLAUDE.md rule 11): what changed in plain words; the list from step 1; how it was tested; the manual steps for Del, in order:
   - Run the migration file in the Supabase SQL Editor of the production project (Run, no Save needed).
   - Then run this check and confirm it returns 0 (or only the allowlist count):
     select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prorettype <> 'trigger'::regtype and has_function_privilege('anon', p.oid, 'EXECUTE');
   - Open the ERP, log in, create and void a test sales invoice in a test warehouse, record a payment, and check that the home page, sales list and cash page load.
   - If SaaS tenants exist: run the tenant-migrations workflow, dry run first.
   This is a security fix, so it is not behind a feature flag; say that in the PR (exception to CLAUDE.md rule 6, with the reason). There is no UI change, so no docs/ui-standard.md rules are touched.
```

---

## CI-1: تست خودکار روی هر PR و صفر کردن خطاهای lint

```text
First, check the available skills and use every one that fits this task; at the end, say which skills you used.

Task CI-1: every pull request to main must run lint, tests and build for the ERP app, and main must be green.

Read CLAUDE.md and AGENTS.md first. Work on a new branch saas/erp-ci from the latest main.

Facts today (from an audit on main after PR #158):
- npm test: 1116 tests, all pass.
- npx eslint . fails: 163 errors and 53 warnings. 110 are react-hooks/set-state-in-effect, 38 @typescript-eslint/no-unused-vars, 16 no-explicit-any, 12 exhaustive-deps (warnings), 11 @next/next, 8 react-hooks/rules-of-hooks (all in src/app/settings/barcode/page.client.tsx; these are real bugs: hooks called conditionally), 7 react-hooks/immutability, 4 no-require-imports.
- .github/workflows/deploy.yml builds and deploys after merge but nothing checks the ERP on pull requests (only control-panel.yml and db-baseline.yml exist).
- next.config.ts has typescript.ignoreBuildErrors: true and tsc --noEmit reports about 1030 errors. Do NOT touch that in this task (TYPES-1..3 handle it).

What to do:
1. Fix every lint error except react-hooks/set-state-in-effect, with real fixes, not eslint-disable comments:
   - rules-of-hooks in settings/barcode: restructure so hooks are always called in the same order. Add a test if there is logic to test.
   - unused vars, no-explicit-any (use proper types or unknown), immutability, no-require-imports, @next/next rules.
   Keep behaviour identical. Never change UI text or layout in this task.
2. For react-hooks/set-state-in-effect only: set it to "warn" in eslint.config.mjs with a comment that points to the UI unification work, and add an npm script "lint:ci" that runs eslint with --max-warnings equal to the warning count after your fixes, so the count cannot grow. Put the exact number in the PR description.
3. Add .github/workflows/erp-ci.yml, triggered on pull_request to main and on workflow_dispatch, with one job named erp-ci (ubuntu-24.04, Node version from .nvmrc or package.json engines, else 24, npm cache): npm ci, npm run lint:ci, npm test, npm run build. The build needs only public dummy env values; read src/lib/env.ts and set harmless placeholders for required NEXT_PUBLIC_* values in the workflow env. Never add real secrets. Add a second, non-blocking step (continue-on-error: true) that runs npx tsc --noEmit -p . and prints the error count, so progress on TYPES-2 is visible.
4. Do not change deploy.yml in this task.
5. Run npm run lint:ci, npm test and npm run build locally. All must pass.
6. PR description: what changed, the lint count before/after, how it was tested, and this manual step for Del: GitHub -> Settings -> Branches -> add a rule for main -> Require status checks to pass -> select erp-ci (https://github.com/delgroups/del-groups-erp/settings/branches). List any unrelated problems you found but did not fix (CLAUDE.md rule 12).
```

---

## TYPES-1: تولید تایپ دیتابیس از اسکیمای کامل

```text
First, check the available skills and use every one that fits this task; at the end, say which skills you used.

Task TYPES-1: make the TypeScript database types match the real schema, generated from the repo, never from production.

Read CLAUDE.md, AGENTS.md and supabase/baseline/README.md first. Work on a new branch saas/db-types from the latest main (after CI-1 is merged).

Facts today:
- The schema built by scripts/db/build-fresh.sh (baseline + migrations) has 151 tables and 5 views.
- src/types/supabase.generated.ts knows only 44 tables; src/types/database.types.ts is hand-written (about 1800 lines) and is the type imported by src/lib/supabase.ts, src/lib/supabaseServer.ts and about 240 other files.
- next.config.ts has ignoreBuildErrors: true; tsc --noEmit reports about 1030 errors, mostly TS2339/TS2345/TS2322/TS2769 caused by missing or wrong table types. Biggest files: src/modules/production/actions/production.ts (117), src/modules/inventory/actions/initialBalance.ts (99), src/modules/crm/actions/crm.ts (51), src/modules/consignment/actions/consignment.ts (45), src/modules/contracts/lib/api.ts (43).

What to build:
1. A script scripts/db/gen-types.sh (and npm script "db:types") that builds a fresh local database with scripts/db/build-fresh.sh --plain-postgres (or uses DATABASE_URL if set and local), then runs npx supabase gen types typescript --db-url <local url> --schema public > src/types/supabase.generated.ts. It must refuse any *.supabase.co URL.
2. Regenerate src/types/supabase.generated.ts with it (all 151 tables, views and functions).
3. Make src/types/database.types.ts build on the generated file: export Database from the generated types, and keep the app-level helper types that exist there today (re-express them with Tables<'name'> where possible). Do not change runtime code in this task.
4. In .github/workflows/db-baseline.yml, add a step that regenerates the types and fails if git diff shows src/types/supabase.generated.ts changed (types out of date with migrations). Document in the PR that every future migration PR must run npm run db:types.
5. Run npx tsc --noEmit -p . and put the new error count in the PR description, grouped by folder (the count may go up or down; that is expected). Keep ignoreBuildErrors as is.
6. npm run lint:ci, npm test, npm run build must pass.
7. PR description: what changed, the tsc count before/after by folder, how it was tested. No manual step for Del.
```

---

## TYPES-2: رفع خطاهای تایپ (تکرارشونده، ماژول به ماژول)

این پرامپت را چند بار اجرا کن، هر بار با یک گروه از جدول زیر. ترتیب پیشنهادی (از گزارش TYPES-1 به‌روز کن):

1. `src/lib` (finance، inventory، dashboard، actions)
2. `src/modules/sales` و `purchases`
3. `src/modules/inventory` (+ initialBalance)
4. `src/modules/production`
5. `src/modules/crm`، `contracts` و `consignment`
6. بقیه

```text
First, check the available skills and use every one that fits this task; at the end, say which skills you used.

Task TYPES-2 (<GROUP NAME>): fix all TypeScript errors under <FOLDERS>.

Read CLAUDE.md and AGENTS.md first. Work on a new branch saas/types-<short-group-name> from the latest main.

Rules:
- Run npx tsc --noEmit -p . and fix every error whose file is under <FOLDERS>. Do not touch files outside these folders unless a shared type must change; if so, explain it in the PR.
- Fix with correct types, not with "as any", @ts-ignore or @ts-expect-error. A narrow cast is allowed only where a Supabase query returns a joined shape the generator cannot express; then write a named type for it.
- If an error shows a REAL bug (wrong column name, wrong table, a value that can be null and is used without a check, wrong RPC argument), fix the bug and add a test in tests/ that would have caught it. List every real bug you found in the PR description; this is the most important part of the PR.
- Behaviour, UI text and layout must not change otherwise.
- npm run lint:ci, npm test, npm run build must pass. Put the tsc count before/after (total and for <FOLDERS>) in the PR description.
```

---

## TYPES-3: خاموش کردن ignoreBuildErrors

```text
First, check the available skills and use every one that fits this task; at the end, say which skills you used.

Task TYPES-3: make the build fail on TypeScript errors.

Read CLAUDE.md and AGENTS.md first. Work on a new branch saas/types-strict from the latest main, after all TYPES-2 PRs are merged.

1. Run npx tsc --noEmit -p . If any errors remain, fix them first (same rules as TYPES-2).
2. Remove typescript.ignoreBuildErrors from next.config.ts (read the Next 16 docs in node_modules/next/dist/docs/ about typescript config first).
3. In .github/workflows/erp-ci.yml, make the tsc step blocking (remove continue-on-error).
4. npm run lint:ci, npm test, npm run build must pass.
5. PR description: what changed, how it was tested. No manual step for Del.
```

---

## SEC-2: چک مجوز در توابع نویسنده و حذف توابع مرده

بعد از SEC-1 اجرا شود. لیست حذفی را Del در PR تأیید می‌کند.

```text
First, check the available skills and use every one that fits this task; at the end, say which skills you used.

Task SEC-2: every SECURITY DEFINER function that changes data must check the caller's permission, and functions nothing uses must be removed.

Read CLAUDE.md, AGENTS.md, src/lib/auth/permissionMatrix.ts and the existing permission helpers in SQL (search 04_functions.sql and migrations for current_user_permissions, effective_user_permissions, check_payment_permissions) first. Work on a new branch saas/sec-function-auth from the latest main, after SEC-1 is merged and run in production.

1. Build the full current schema locally (scripts/db/build-fresh.sh --plain-postgres). List every SECURITY DEFINER function in public that is not a trigger function, that INSERTs, UPDATEs or DELETEs, and whose body has no check on auth.uid() or a permission helper. Put the list in the PR.
2. For each one, find its callers: .rpc('<name>' in src/ and control-panel/, calls from other SQL functions, triggers, cron (pg_cron jobs), GitHub workflows and API routes. Mark each as USED or UNUSED.
3. For USED functions: add a permission check at the top that matches the permission the calling page already requires (use the same permission keys as permissionMatrix.ts; add a small SQL helper if one is missing). Calls made with the service-role key (cron, guard agent, assistant jobs) must keep working: allow auth.role() = 'service_role'. Add tests: supabase/tests/function_auth.sql that calls each changed function as a user without the permission and expects an error.
4. For UNUSED functions: do not drop them yet. Write a second migration that drops them, but put it in the PR as a separate file with a clear name, and in the PR description list each function with the evidence that it is unused, so Del can approve or remove entries before merge. Candidates from the audit (verify each one, do not trust this list): create_sale_atomic, create_purchase_atomic, void_sale_atomic, void_purchase_atomic, void_sale_invoice, void_purchase_invoice, record_payment_atomic, process_mixed_dimensional_sale, rollback_mixed_dimensional_sale, and the older overload of post_cash_transaction if one is unused.
5. One migration per DB change (CLAUDE.md rule 3): use two files, e.g. 20261206100000_function_permission_checks.sql and 20261206110000_drop_unused_functions.sql; check prefixes against main and open PRs.
6. Test locally as in SEC-1, plus: log in as an admin and as a limited user on a local Supabase (supabase start) and check the sales, purchases, cash, payments, inventory count and production pages still work for the admin and are refused for the limited user where expected.
7. npm run lint:ci, npm test, npm run build must pass.
8. PR description: what changed, the function table (name, USED/UNUSED, permission added), how it was tested, and Del's manual steps in order: run file 1 in SQL Editor, test the listed pages, then run file 2 only if he approved the drop list; tenant-migrations workflow if tenants exist.
```

---

## بعد از این مرحله (برای تصمیم بعدی، پرامپتش هنوز نوشته نشده)

- **ادات در دفتر کل و مدل جدید فاکتور** (`generalization/VAT-model-design-2026-12-03.md`).
- **استانداردسازی چارت حساب و نگاشت حساب‌ها.** اول یک پیشنهاد چارت استاندارد برای تأیید Del.
- **یکپارچه‌سازی UI:** طبق تصمیم Del، اول ماکت تصویری همه‌ی الگوها (دکمه، فرم، لیست، باکس، فیلد، دیالوگ و صفحه‌ی نمونه) برای تأیید Del ساخته می‌شود، و بعد ساخت شروع می‌شود.
