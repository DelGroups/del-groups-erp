# COA-3: move the live chart to the Azerbaijan national chart (data only, recorded and reversible)

Check the available skills first, use every one that fits, and say in the PR which ones you used.

Read first: CLAUDE.md, AGENTS.md, docs/generalization/COA-standard-chart-proposal-2026-12-03.md (sections 4, 6, 9),
the COA-1 (#170) and COA-2 (#171) PRs. After COA-2 no function or app file holds an account code; every posting
asks `gl_account_for_role` / `gl_account_code_for_role`, cash lines use the cash account's `accounts.coa_id`
(`gl_coa_for_cash_account`) where it applies.

Branch: `saas/coa-3-national-chart` from latest main. One PR. Migration
`supabase/migrations/20261211100000_coa_national_chart.sql` (check the prefix is unique).

**Del's decision (2026-12-03):** no separate accountant review; use the mapping below (aligned with 1C practice for
Azerbaijan), but record it in the database so any line can be changed later.

## 1. Mapping (store it, don't hard-code it)
Create `coa_migration_map (old_code text pk, new_code text not null, new_name_az text, reason text,
applied_at timestamptz, applied_by uuid)` and seed it with:

| old | new | name (az) | note |
|---|---|---|---|
| 1100, 1000 | 221.00 (fallback) + one sub-account per cash/bank account | Kassa (bölüşdürülməmiş) | see section 2 |
| 1200 | 211.01 | Alıcılar və sifarişçilərin qısamüddətli debitor borcları | |
| 1300 | 205.01 | Mallar | |
| 1350 | 202.01 | İstehsalat məsrəfləri | |
| 1360 | 205.02 | Yolda olan mallar | |
| 1410 | 241.01 | Əvəzləşdirilən ƏDV | |
| 2100 | 531.01 | Malsatan və podratçılara qısamüddətli kreditor borcları | |
| 2150 | 538.01 | Alınmış, fakturası gözlənilən mallar | |
| 2400 | 244.01 | Təhtəlhesab şəxslərlə hesablaşmalar | 1C: 71 |
| 2500 | 504.01 | Təsisçidən alınmış borclar | 1C: 66.03 |
| 3000 | 301.01 | Nominal (nizamnamə) kapital | 1C: 80 |
| 3100 | 217.01 | Təsisçinin borcu (götürmələr) | 1C: 76/73 — no "drawings" in an LLC; it is the founder's debt to the company |
| 3900 | 343.01 | Keçmiş illər üzrə bölüşdürülməmiş mənfəət (ilkin qalıqlar) | 1C: 000 → 84 |
| 4000, 4100 | 601.01 | Satış | merge |
| 4950, 4990 | 611.01 | Sair əməliyyat gəlirləri | |
| 4960 | 611.02 | Məzənnə fərqi gəliri | 1C: 91.01 |
| 5000, 5100 | 701.01 | Satışın maya dəyəri | merge |
| 6000, 6100 | 721.01 | İnzibati xərclər | 1C: 26 |
| 6190, 6250 | 731.01 / 731.02 | Sair əməliyyat xərcləri / İnventarizasiya çatışmazlığı | 1C: 91.02 / 94 |
| 6260 | 731.03 | Məzənnə fərqi xərci | 1C: 91.02 |

Any account in the live chart that is not in the table: list it in the PR; map it to the nearest national
account by its type and name, and add the row to the map table.

## 2. How the data moves (no journal re-posting)
1. Insert the national groups and parents from the AZ-NAS template (coa_template_accounts) as `is_group = true`,
   and the posting sub-accounts above (`XXX.NN`) with `name_i18n` from the template (en/ru) plus the az name.
2. **Recode in place** where one old account maps to one new one: update `code`, `name`, `name_i18n`, `parent_id`,
   set `legacy_code = old code`. The row keeps its id, so all history moves with it.
3. **Merges** (1000→1100 row, 4000+4100, 5000+5100, 6000+6100, 4950+4990, 6190+6250 only if they map to the same
   new account): re-point `journal_entry_lines.coa_id` from the merged row to the surviving row, deactivate the
   empty row (never delete), record each moved line count in `coa_migration_log`.
4. **Cash split:** for every row in `public.accounts` create a sub-account under 221 (type cash/kassa) or 223
   (type bank) named after the account (221.01, 221.02 … / 223.01 …), set `accounts.coa_id` to it, and re-point
   the journal lines that carry that `account_id` and sit on the old cash/bank accounts. Lines with no account_id
   go to 221.00. Before the migration, Del must check which accounts are banks (pre-check query in the PR,
   section "Manual steps"); the migration reads `accounts.type`.
5. **New accounts** (no data yet): 521.01 ƏDV, 521.02 Gəlir vergisi (əməkhaqqı), 521.03 Mənfəət vergisi,
   522.01 DSMF, 522.02 İşsizlikdən sığorta, 522.03 İcbari tibbi sığorta, 533.01 Əməkhaqqı üzrə borclar,
   534.01 Dividend borcları, 344.01 Elan edilmiş dividendlər, 341.01 Hesabat dövrünün xalis mənfəəti,
   222.01 Yolda olan pul köçürmələri, 243.01 Verilmiş avanslar, 543.01 Alınmış avanslar, 233.01 Təsisçiyə
   verilmiş borclar, 302.01 Nizamnamə kapitalının ödənilməmiş hissəsi, 602.01 Satışın qaytarılması və
   güzəştlər, 111.01 / 112.01 Əsas vəsaitlər / amortizasiya, 801.01 Ümumi mənfəət.
6. **Roles:** re-point every role to the new account (`cash` → 221.00, `cash_legacy` → 221.00,
   `sales_revenue`/`sales_revenue_legacy` → 601.01, `cogs`/`cogs_legacy` → 701.01, `owner_drawings` → 217.01,
   etc.). Add new roles for later work: vat_output (521.01), pit_payable, dsmf_payable, unemployment_payable,
   medical_payable, payroll_payable, dividends_payable, dividends_declared, retained_earnings, advances_given,
   advances_received, cash_in_transit, loan_to_owner, sales_returns.
7. Normalise `account_type`: `income` → `revenue` everywhere (keep the CHECK accepting both for one release).
8. Accounting periods: the move updates lines in closed periods. Do it with an explicit, logged bypass inside the
   migration only (e.g. `SET LOCAL erp.coa_migration = 'on'` honoured by the period-lock trigger), never a
   general switch.

## 3. Safety
- **Before/after trial balance:** inside the migration, snapshot per-month balances by old code before the
  move, and after the move compare them with balances by new code mapped back through `coa_migration_map`
  and the cash split. If any amount differs by more than 0.005, `RAISE EXCEPTION` and nothing is committed.
- Save the snapshot in `coa_migration_snapshot` so it can be inspected later.
- **Reversal script:** `supabase/scripts/coa3_rollback.sql` (not a migration) that restores codes, names,
  parents, line coa_ids (from coa_migration_log) and role targets. Test it: migrate → rollback → trial balance
  identical to the start.
- Idempotent: running the migration twice does nothing the second time.
- Admin function `coa_remap_account(p_from uuid, p_to uuid, p_reason text)` (admin only, audited, period-lock
  aware) to move all lines of one account to another later; this is how a future mapping change is applied.

## 4. Reports and screens
- Reports that group by account (OSV/trial balance, P&L, balance sheet, partner ledgers, guard checks) must show
  the new codes and group by national section (first digit) and by group (first two digits). Show
  `legacy_code` in a small extra column in OSV for the transition (i18n header "Köhnə kod" / "Old code" /
  "Старый код").
- No new screen in this PR. The chart settings page is COA-4 (after a mockup). The founder 1C model (section 9
  of the proposal) is COA-5 (after a mockup of the owner-funds form).

## 5. Tests
- SQL test `supabase/tests/coa_national.sql`: seed a realistic dataset (several cash and bank accounts, sales,
  purchases, payments, expenses, imports, production, inventory count, owner transactions, opening balances,
  lines in a closed period), run the migration, assert: trial balance identical; every active posting account
  has a 3-digit national parent; no active posting account has a 4-digit code; all roles resolve to national
  accounts; cash lines are on their own sub-accounts; rollback restores the start exactly; second run is a no-op.
- After the migration, run the whole existing SQL suite again: all new postings land on national accounts and
  every test still passes (update expected codes in tests where they assert old literal codes; list them).
- npm run lint:ci, npm test, npm run build; CI green.

## 6. PR text
Persian summary first, then English. Must include: the final mapping table (incl. any extra accounts found),
the trial-balance evidence, the rollback test, and **Manual steps for Del, in order**:
1. Pre-check (read-only), so Del can fix any bank account typed as cash before running:
   ```sql
   select id, code, name, type, balance from public.accounts order by type, name;
   ```
2. Run the migration file in the SQL Editor.
3. Check (expected: 0 rows / 0 / 0):
   ```sql
   select code, name from chart_of_accounts where is_active and not is_group and code ~ '^[0-9]{4}$';
   select count(*) from gl_account_roles r join chart_of_accounts c on c.id = r.coa_id where c.code !~ '^[0-9]{3}\.';
   select count(*) from coa_migration_snapshot where abs(diff) > 0.005;
   ```
4. Open the trial balance (OSV) and the P&L in the app and check totals are the same as before.
UI rules touched: list them (reports only). Feature flag: not used; this is a data migration Del approved.
