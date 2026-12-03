# COA-1: chart of accounts structure, account roles and the Azerbaijan national chart template

Check the available skills first, use every one that fits, and say in the PR which ones you used.

Read first: CLAUDE.md, AGENTS.md, docs/generalization/COA-standard-chart-proposal-2026-12-03.md (on branch
claude/project-thread-k1egav: `git fetch origin claude/project-thread-k1egav` then
`git show origin/claude/project-thread-k1egav:docs/generalization/COA-standard-chart-proposal-2026-12-03.md`;
copy it and `docs/generalization/az-nas-chart.csv` from that branch into your branch).

Branch: `saas/coa-1-roles` from latest main. One PR. **This PR must not change any posting, report or screen.**

## Goal
Lay the foundation for the standard chart: (1) richer chart_of_accounts columns, (2) an account-role table so
functions ask for a role instead of a hard-coded code, (3) a country chart template holding the official
Azerbaijan national chart (Hesablar planı, NAS No.1 appendix 2, MoF order İ-38, 2006-04-18). Roles are seeded
to exactly the accounts the current code posts to, so behaviour is identical.

## Migration `supabase/migrations/20261209100000_coa_structure_roles.sql`
(prefix checked unique on main and open PRs on 2026-12-03; re-check with `ls supabase/migrations`.)

1. `chart_of_accounts` new nullable/defaulted columns (no data change except defaults):
   - `legacy_code text` (unique when not null), `is_group boolean not null default false`
     (posting allowed only when false), `normal_side text check (normal_side in ('debit','credit'))`,
     `statement text check (statement in ('balance','pnl'))`, `is_system boolean not null default false`,
     `sort_order int`, `name_i18n jsonb not null default '{}'` (keys az/en/ru).
   - Backfill `normal_side` and `statement` for existing rows from `account_type` (asset/expense → debit;
     liability/equity/revenue/income → credit; contra → opposite of its parent section, leave null if unknown;
     codes starting 1-3 → balance, 4-6 → pnl in the CURRENT 4-digit scheme). Mark every account that a
     function or app file references as `is_system = true`.
   - Do NOT rename codes, merge duplicates, or normalise income/revenue here (that is COA-3).
2. `gl_account_roles`: `role_key text primary key`, `coa_id uuid not null references chart_of_accounts(id)`,
   `description text`, `updated_at timestamptz default now()`, `updated_by uuid`. RLS on: select for
   authenticated; insert/update/delete only admin or `can_manage_finance` (use the existing
   `_require_any_permission` pattern / existing finance policies). Audit trigger if the project has a generic one.
3. `gl_account_for_role(p_role text) returns uuid` STABLE SECURITY DEFINER, `search_path = public`: returns the
   role's active coa_id; if missing or inactive, raise with a stable message `gl_role_missing:<role_key>` (the
   app maps it through i18n). Grant execute to authenticated and service_role. Also
   `gl_account_code_for_role(p_role text) returns text` for code that still needs a code during COA-2.
4. Seed roles. **Derive them from the latest definition of every SQL function and every app file that uses a
   fixed account code** (grep the migrations for quoted 4-digit codes and take the LAST definition of each
   function; app files: PaymentDialog.tsx, PaymentFormModal.tsx, DocumentPaymentModal.tsx,
   src/lib/finance/ownerFunds.ts, src/lib/payments/paymentLines.ts, src/modules/imports/actions/reports.ts,
   src/lib/accounting.ts). Each distinct meaning gets one role key; if two codes are used for the same meaning
   (e.g. 4000 vs 4100, 5000 vs 5100, 1000 vs 1100) seed the role to the code the posting functions actually
   use today and list the other in the PR. Suggested keys: cash, ar_customers, ap_suppliers, inventory_goods,
   wip, goods_in_transit, vat_input, grni, employee_payable, owner_loan, owner_capital, owner_drawings,
   opening_balance, sales_revenue, cogs, inventory_surplus, inventory_shortage, fx_gain, fx_loss,
   other_income, other_expense, general_expense. Add a markdown table in the PR: role → code → every
   function/file that uses it.
5. Templates: `coa_templates (code text pk, country text, name text, version text, source_url text)` and
   `coa_template_accounts (template_code text references coa_templates, code text, parent_code text, level int,
   is_group bool, account_type text, normal_side text, statement text, name_i18n jsonb, primary key
   (template_code, code))`. Seed template `AZ-NAS` from docs/generalization/az-nas-chart.csv (198 rows: sections,
   groups, 144 posting accounts; name_az from the official list; add en and ru translations of each name and
   say in the PR they need accountant review). Source URL:
   https://www.taxes.gov.az/uploads/muhasibat/1116.pdf. Read-only for authenticated, writable by service_role.
   Seed via the migration (generate the INSERT from the CSV with a small script in scripts/db/, commit both).
   The template is stored only; nothing applies it to the live chart in this PR.

## App
- `src/lib/accounting/roles.ts`: `GlRole` string-union type of all role keys and
  `getAccountIdForRole(client, role)` calling the RPC. Not used by existing code yet (COA-2 wires it).
- i18n (az, en, ru) for the error `gl_role_missing`.
- Regenerate types: `npm run db:types` needs Docker; if it is not available, push the branch and use the CI
  dispatch/artifact flow from TYPES-1 (workflow "db-baseline", artifact "supabase-generated-types").

## Tests
- `supabase/tests/coa_roles.sql`: every seeded role resolves; missing role raises `gl_role_missing:x`;
  a non-finance user cannot update gl_account_roles; template AZ-NAS has 198 rows, 144 with is_group=false,
  every parent_code exists; codes 221, 223, 211, 531, 601, 701, 241, 521, 533 exist.
- `tests/coaRoles.test.mjs`: every role used in seeds is in the GlRole union and vice versa; the seed covers
  every quoted 4-digit code found in the latest function definitions (static scan), so COA-2 cannot miss one.
- Comparison: build the DB fresh (scripts/db/build-fresh.sh), post one sale, purchase, payment, expense,
  cash transfer and owner transaction before/after the migration and show journal lines are identical.

## Before the PR
npm run lint, npm test, npm run build must pass; CI green. PR text (Persian summary first, then English):
what changed, how tested, the role table, the duplicate list, and the manual step for Del: run
`supabase/migrations/20261209100000_coa_structure_roles.sql` in the SQL Editor after merge, then this check
(expected: roles > 0, 198, 0):
```sql
select (select count(*) from gl_account_roles) as roles,
       (select count(*) from coa_template_accounts where template_code='AZ-NAS') as template_rows,
       (select count(*) from gl_account_roles r left join chart_of_accounts c on c.id=r.coa_id where c.id is null or not c.is_active) as broken_roles;
```
UI rules touched: none. Feature flag: not needed (no behaviour change).
