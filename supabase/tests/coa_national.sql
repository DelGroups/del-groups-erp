-- Checks supabase/migrations/20261211100000_coa_national_chart.sql (COA-3) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints
-- ALL CHECKS PASSED.
--
-- The build applied COA-3 on an empty ledger, so the test first rolls it back
-- (supabase/scripts/coa3_rollback.sql), posts a realistic ledger on the old codes (four cash and bank
-- accounts, opening balances, sales, purchases, payments, expenses, imports, production, inventory
-- count, founder transactions, two accounts the mapping table does not know, lines in a closed
-- period), then:
-- 1a. a move that would change the trial balance raises and leaves nothing;
-- 1. runs the move; the trial balance is identical (per old account, mapped through the map and the
--    cash split), P&L totals unchanged, snapshot diff 0;
-- 2. the chart: every active posting account has a 3-digit national parent, none has a 4-digit code,
--    every role resolves to a national account, merged rows are off and empty, no 'income' type;
-- 3. cash lines are on their own account's sub-account (221 Kassa / 223 Bank), lines without an
--    account on 221.00; unknown accounts got their nearest national account and a map row;
-- 4. after the move: a new cash account gets its own sub-account and a cash posting lands there;
--    coa_remap_account is admin only, refuses closed periods, moves lines and writes an audit row;
-- 5. a second run is a no-op;
-- 6. the rollback restores the start exactly (codes, roles, cash links, trial balance), and the
--    move can run again.

begin;
set local client_min_messages = warning;

insert into public.roles (name, permissions, description, is_system)
select 'COA3 test: finance', '{"can_manage_finance": true}'::jsonb, 'COA-3 test', false
where not exists (select 1 from public.roles where name = 'COA3 test: finance');
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-c0a3-00000000000a', 'coa3-a@example.test', '{"full_name": "COA3 Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-c0a3-00000000000f', 'coa3-f@example.test', '{"full_name": "COA3 Finance", "role_name": "COA3 test: finance"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1)
 where id = '00000000-0000-0000-c0a3-00000000000a';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'COA3 test: finance' limit 1)
 where id = '00000000-0000-0000-c0a3-00000000000f';

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.as_server() returns void language sql as $$
  select set_config('request.jwt.claims', '', true);
$$;

-- 0. Back to the old chart ------------------------------------------------------------------------
\ir ../scripts/coa3_rollback.sql

do $$
begin
  if public.coa_national_active() then raise exception 'FAIL 0: still national after the rollback'; end if;
  if public.gl_account_code_for_role('cash') <> '1100' or public.gl_account_code_for_role('sales_revenue') <> '4000' then
    raise exception 'FAIL 0: roles not on the old codes (cash %, sales %)', public.gl_account_code_for_role('cash'), public.gl_account_code_for_role('sales_revenue');
  end if;
  if exists (select 1 from public.chart_of_accounts where code !~ '^[0-9]{4}$') then raise exception 'FAIL 0: national rows left'; end if;
end $$;

-- Seed: four cash / bank accounts (two linked to 1100 like production, two not linked), two
-- accounts the mapping table does not know, and the ledger.
insert into public.accounts (id, code, name, type, balance, coa_id) values
  ('00000000-0000-0000-c0a3-0000000000a1', 'COA3-K1', 'COA3 Kassa Mərkəz', 'Kassa', 0, (select id from public.chart_of_accounts where code = '1100')),
  ('00000000-0000-0000-c0a3-0000000000a2', 'COA3-K2', 'COA3 Kassa Filial', 'Kassa', 0, null),
  ('00000000-0000-0000-c0a3-0000000000b1', 'COA3-B1', 'COA3 Bank ABB', 'Bank', 0, (select id from public.chart_of_accounts where code = '1100')),
  ('00000000-0000-0000-c0a3-0000000000b2', 'COA3-B2', 'COA3 Bank Kapital', 'Bank', 0, null);
insert into public.chart_of_accounts (code, name, account_type, is_active) values
  ('6300', 'Reklam xərcləri', 'expense', true),
  ('1450', 'Verilmiş depozitlər', 'asset', true),
  ('4980', 'Köhnə gəlir hesabı', 'income', true);

create or replace function pg_temp.je(p_date date, p_type text, p_lines jsonb) returns uuid language sql as $$
  select public.create_journal_entry(jsonb_build_object('entry_date', p_date, 'document_type', p_type,
                                                        'description', 'COA3 test ' || p_type, 'lines', p_lines));
$$;
create or replace function pg_temp.l(p_code text, p_debit numeric, p_credit numeric, p_account uuid default null) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('coa_code', p_code, 'debit', p_debit, 'credit', p_credit, 'account_id', p_account));
$$;

do $$
declare
  k1 uuid := '00000000-0000-0000-c0a3-0000000000a1';
  k2 uuid := '00000000-0000-0000-c0a3-0000000000a2';
  b1 uuid := '00000000-0000-0000-c0a3-0000000000b1';
  b2 uuid := '00000000-0000-0000-c0a3-0000000000b2';
begin
  -- January 2026 (closed below).
  perform pg_temp.je('2026-01-02', 'opening_balance', jsonb_build_array(pg_temp.l('1300', 5000, 0), pg_temp.l('2150', 0, 5000)));
  perform pg_temp.je('2026-01-02', 'opening_balance', jsonb_build_array(pg_temp.l('1100', 2000, 0, k1), pg_temp.l('3900', 0, 2000)));
  perform pg_temp.je('2026-01-02', 'opening_balance', jsonb_build_array(pg_temp.l('1200', 800, 0), pg_temp.l('3900', 0, 800)));
  perform pg_temp.je('2026-01-05', 'owner_capital', jsonb_build_array(pg_temp.l('1100', 10000, 0, b1), pg_temp.l('3000', 0, 10000)));
  perform pg_temp.je('2026-01-10', 'sale_invoice', jsonb_build_array(pg_temp.l('1200', 1180, 0), pg_temp.l('4000', 0, 1180)));
  perform pg_temp.je('2026-01-10', 'sale_cogs', jsonb_build_array(pg_temp.l('5000', 600, 0), pg_temp.l('1300', 0, 600)));
  perform pg_temp.je('2026-01-15', 'partner_payment', jsonb_build_array(pg_temp.l('1000', 500, 0, k2), pg_temp.l('1200', 0, 500)));
  perform pg_temp.je('2026-01-20', 'expense', jsonb_build_array(pg_temp.l('6300', 70, 0), pg_temp.l('1100', 0, 70, k1)));
  -- February 2026.
  perform pg_temp.je('2026-02-03', 'purchase', jsonb_build_array(pg_temp.l('1300', 2000, 0), pg_temp.l('1410', 360, 0), pg_temp.l('2100', 0, 2360)));
  perform pg_temp.je('2026-02-04', 'supplier_payment', jsonb_build_array(pg_temp.l('2100', 2360, 0), pg_temp.l('1100', 0, 2360, b1)));
  perform pg_temp.je('2026-02-05', 'expense', jsonb_build_array(pg_temp.l('6100', 300, 0), pg_temp.l('1100', 0, 300, k1)));
  perform pg_temp.je('2026-02-05', 'expense_employee', jsonb_build_array(pg_temp.l('6100', 120, 0), pg_temp.l('2400', 0, 120)));
  perform pg_temp.je('2026-02-06', 'expense', jsonb_build_array(pg_temp.l('6000', 50, 0), pg_temp.l('1100', 0, 50)));
  perform pg_temp.je('2026-02-07', 'import_payment', jsonb_build_array(pg_temp.l('1360', 1500, 0), pg_temp.l('1100', 0, 1500, b2)));
  perform pg_temp.je('2026-02-08', 'import_receipt', jsonb_build_array(pg_temp.l('1300', 1500, 0), pg_temp.l('1360', 0, 1500)));
  perform pg_temp.je('2026-02-08', 'fx', jsonb_build_array(pg_temp.l('1100', 20, 0, b2), pg_temp.l('4960', 0, 20)));
  perform pg_temp.je('2026-02-08', 'fx', jsonb_build_array(pg_temp.l('6260', 15, 0), pg_temp.l('1100', 0, 15, b2)));
  perform pg_temp.je('2026-02-10', 'production_issue', jsonb_build_array(pg_temp.l('1350', 400, 0), pg_temp.l('1300', 0, 400)));
  perform pg_temp.je('2026-02-12', 'production_delivery', jsonb_build_array(pg_temp.l('1200', 700, 0), pg_temp.l('4100', 0, 700)));
  perform pg_temp.je('2026-02-12', 'production_cogs', jsonb_build_array(pg_temp.l('5100', 400, 0), pg_temp.l('1350', 0, 400)));
  perform pg_temp.je('2026-02-14', 'inventory_count', jsonb_build_array(pg_temp.l('1300', 30, 0), pg_temp.l('4950', 0, 30)));
  perform pg_temp.je('2026-02-14', 'inventory_count', jsonb_build_array(pg_temp.l('6250', 25, 0), pg_temp.l('1300', 0, 25)));
  perform pg_temp.je('2026-02-15', 'owner_drawings', jsonb_build_array(pg_temp.l('3100', 200, 0), pg_temp.l('1100', 0, 200, k1)));
  perform pg_temp.je('2026-02-16', 'owner_loan', jsonb_build_array(pg_temp.l('1100', 1000, 0, b1), pg_temp.l('2500', 0, 1000)));
  perform pg_temp.je('2026-02-17', 'other_income', jsonb_build_array(pg_temp.l('1000', 40, 0), pg_temp.l('4990', 0, 40)));
  perform pg_temp.je('2026-02-17', 'other_income', jsonb_build_array(pg_temp.l('1100', 25, 0, k2), pg_temp.l('4980', 0, 25)));
  perform pg_temp.je('2026-02-18', 'other_expense', jsonb_build_array(pg_temp.l('6190', 10, 0), pg_temp.l('1000', 0, 10, k2)));
  perform pg_temp.je('2026-02-19', 'deposit', jsonb_build_array(pg_temp.l('1450', 100, 0), pg_temp.l('1100', 0, 100, b1)));
  perform pg_temp.je('2026-02-20', 'cash_transfer', jsonb_build_array(pg_temp.l('1100', 300, 0, k2), pg_temp.l('1100', 0, 300, k1)));
end $$;

insert into public.accounting_periods (period_year, period_month, status, closed_at) values (2026, 1, 'closed', now());

-- What the reports said before the move.
create temp table t_tb_before as
select r->>'code' as code, (r->>'closing_debit')::numeric - (r->>'closing_credit')::numeric as net,
       (r->>'period_debit')::numeric as pd, (r->>'period_credit')::numeric as pc
  from jsonb_array_elements(public.get_gl_trial_balance('2026-01-01', '2026-12-31') -> 'rows') r;
create temp table t_pl_before as select public.get_gl_pl_summary('2026-01-01', '2026-12-31') as pl,
                                        public.get_gl_trial_balance('2026-01-01', '2026-12-31') -> 'totals' as totals;
create temp table t_start as
select (select count(*) from public.chart_of_accounts) as coa_rows,
       (select string_agg(id::text || code || name || account_type || COALESCE(parent_id::text, '') || COALESCE(is_active::text, ''), ',' order by id) from public.chart_of_accounts) as coa,
       (select string_agg(role_key || coa_id, ',' order by role_key) from public.gl_account_roles) as roles,
       (select string_agg(id::text || COALESCE(coa_id::text, '-'), ',' order by id) from public.accounts) as links,
       (select string_agg(id::text || coa_id, ',' order by id) from public.journal_entry_lines) as lines;

-- 1a. A move that changes the trial balance is refused and leaves nothing ---------------------------
-- A test trigger adds 1 to the debit of each line the move re-points, so the "after" balances differ
-- from the "before" ones. The move must raise its trial-balance error and commit nothing.
create function public._coa3_test_skew() returns trigger language plpgsql as $f$
begin
  if new.coa_id is distinct from old.coa_id and new.debit > 0 then new.debit := new.debit + 1; end if;
  return new;
end $f$;
create trigger _coa3_test_skew before update on public.journal_entry_lines
  for each row execute function public._coa3_test_skew();
do $$
declare v_err text;
begin
  begin
    perform public._coa_national_apply();
    raise exception 'FAIL 1a: a move that changed the trial balance was kept';
  exception when others then
    v_err := sqlerrm;
  end;
  if v_err not like 'COA-3: the trial balance changed%' then raise exception 'FAIL 1a: wrong error: %', v_err; end if;
end $$;
drop trigger _coa3_test_skew on public.journal_entry_lines;
drop function public._coa3_test_skew();
do $$
begin
  if public.coa_national_active() then raise exception 'FAIL 1a: active after the refused move'; end if;
  if exists (select 1 from public.coa_migration_runs where reverted_at is null and completed_at is null) then raise exception 'FAIL 1a: a run row was kept'; end if;
  if exists (select 1 from public.chart_of_accounts where code = '221.00') then raise exception 'FAIL 1a: national rows were kept'; end if;
  if (select string_agg(id::text || code || name || account_type || COALESCE(parent_id::text, '') || COALESCE(is_active::text, ''), ',' order by id) from public.chart_of_accounts) <> (select coa from t_start)
     or (select string_agg(role_key || coa_id, ',' order by role_key) from public.gl_account_roles) <> (select roles from t_start)
     or (select string_agg(id::text || COALESCE(coa_id::text, '-'), ',' order by id) from public.accounts) <> (select links from t_start)
     or (select string_agg(id::text || coa_id, ',' order by id) from public.journal_entry_lines) <> (select lines from t_start) then
    raise exception 'FAIL 1a: the refused move changed the chart, roles, links or lines';
  end if;
  if exists (select 1 from public.coa_migration_map where applied_at is not null and reason not like 'auto%') then raise exception 'FAIL 1a: map marked applied'; end if;
end $$;

-- 1. The move -------------------------------------------------------------------------------------
do $$
declare
  v_run uuid;
  v_bad text;
begin
  v_run := public._coa_national_apply();
  if v_run is null then raise exception 'FAIL 1: the move did not run'; end if;
  if not public.coa_national_active() then raise exception 'FAIL 1: not active'; end if;
  if exists (select 1 from public.coa_migration_snapshot where run_id = v_run and abs(diff) > 0.005) then
    raise exception 'FAIL 1: snapshot diff';
  end if;
  if (select count(*) from public.coa_migration_snapshot where run_id = v_run) < 20 then raise exception 'FAIL 1: snapshot too small'; end if;

  -- The trial balance per old account = the national accounts it went to (cash: 221.* + 223.*).
  with after as (
    select r->>'code' as code, (r->>'closing_debit')::numeric - (r->>'closing_credit')::numeric as net,
           (r->>'period_debit')::numeric as pd, (r->>'period_credit')::numeric as pc
      from jsonb_array_elements(public.get_gl_trial_balance('2026-01-01', '2026-12-31') -> 'rows') r
  ),
  key_after as (
    select case when code ~ '^22[13]\.' then 'cash' else code end as k, sum(net) net, sum(pd) pd, sum(pc) pc from after group by 1
  ),
  key_before as (
    select case when m.new_code = '221.00' then 'cash' else m.new_code end as k, sum(b.net) net, sum(b.pd) pd, sum(b.pc) pc
      from t_tb_before b join public.coa_migration_map m on m.old_code = b.code group by 1
  )
  select string_agg(coalesce(a.k, b.k) || ': ' || coalesce(b.net, 0) || ' -> ' || coalesce(a.net, 0), '; ') into v_bad
    from key_after a full join key_before b on a.k = b.k
   where abs(coalesce(a.net, 0) - coalesce(b.net, 0)) + abs(coalesce(a.pd, 0) - coalesce(b.pd, 0)) + abs(coalesce(a.pc, 0) - coalesce(b.pc, 0)) > 0.005;
  if v_bad is not null then raise exception 'FAIL 1: trial balance differs: %', v_bad; end if;
  -- Period turnover totals are identical. (Closing debit/credit column totals may grow: a cash account
  -- with a credit balance is no longer netted inside the shared 1100; every balance above is equal.)
  if (public.get_gl_trial_balance('2026-01-01', '2026-12-31') -> 'totals') - 'closing_debit' - 'closing_credit'
     <> (select totals - 'closing_debit' - 'closing_credit' from t_pl_before) then
    raise exception 'FAIL 1: trial balance totals % vs %', public.get_gl_trial_balance('2026-01-01', '2026-12-31') -> 'totals', (select totals from t_pl_before);
  end if;
  if public.get_gl_pl_summary('2026-01-01', '2026-12-31') <> (select pl from t_pl_before) then
    raise exception 'FAIL 1: P&L % vs %', public.get_gl_pl_summary('2026-01-01', '2026-12-31'), (select pl from t_pl_before);
  end if;
  -- Closed January lines moved too, and the log says so.
  if (select sum(closed_period_lines) from public.coa_migration_log where run_id = v_run and step = 'period_lock') < 1 then
    raise exception 'FAIL 1: no closed-period line logged';
  end if;
end $$;

-- 2. The chart ------------------------------------------------------------------------------------
do $$
declare
  v_bad text;
begin
  select string_agg(c.code, ', ') into v_bad from public.chart_of_accounts c
    left join public.chart_of_accounts p on p.id = c.parent_id
   where c.is_active and not c.is_group and (p.code is null or p.code !~ '^[0-9]{3}$' or not p.is_group);
  if v_bad is not null then raise exception 'FAIL 2: posting accounts without a 3-digit national parent: %', v_bad; end if;
  select string_agg(code, ', ') into v_bad from public.chart_of_accounts where is_active and not is_group and code ~ '^[0-9]{4}$';
  if v_bad is not null then raise exception 'FAIL 2: 4-digit posting accounts: %', v_bad; end if;
  select string_agg(role_key, ', ') into v_bad from public.gl_account_roles where public.gl_account_code_for_role(role_key) !~ '^[0-9]{3}\.[0-9]{2}$';
  if v_bad is not null then raise exception 'FAIL 2: roles not national: %', v_bad; end if;
  if (select count(*) from public.gl_account_roles) <> 39 then raise exception 'FAIL 2: % roles', (select count(*) from public.gl_account_roles); end if;
  if public.gl_account_code_for_role('cash') <> '221.00' or public.gl_account_code_for_role('cash_legacy') <> '221.00'
     or public.gl_account_code_for_role('sales_revenue_legacy') <> '601.01' or public.gl_account_code_for_role('cogs_legacy') <> '701.01'
     or public.gl_account_code_for_role('owner_drawings') <> '217.01' or public.gl_account_code_for_role('other_income') <> '611.01'
     or public.gl_account_code_for_role('vat_output') <> '521.01' or public.gl_account_code_for_role('sales_returns') <> '602.01' then
    raise exception 'FAIL 2: role targets';
  end if;
  -- Merged rows: off, empty, kept.
  select string_agg(c.code, ', ') into v_bad from public.chart_of_accounts c
   where c.code in ('1000', '4100', '4990', '5100', '6000')
     and (c.is_active or exists (select 1 from public.journal_entry_lines l where l.coa_id = c.id));
  if v_bad is not null or (select count(*) from public.chart_of_accounts where code in ('1000', '4100', '4990', '5100', '6000')) <> 5 then
    raise exception 'FAIL 2: merged rows %', v_bad;
  end if;
  -- Survivors keep their id and the old code.
  if (select legacy_code from public.chart_of_accounts where code = '221.00') <> '1100'
     or (select legacy_code from public.chart_of_accounts where code = '601.01') <> '4000'
     or (select legacy_code from public.chart_of_accounts where code = '217.01') <> '3100' then
    raise exception 'FAIL 2: legacy codes';
  end if;
  if exists (select 1 from public.chart_of_accounts where account_type = 'income') then raise exception 'FAIL 2: income type left'; end if;
  if (select account_type from public.chart_of_accounts where code = '217.01') <> 'asset'
     or (select account_type from public.chart_of_accounts where code = '244.01') <> 'asset'
     or (select name_i18n ->> 'en' from public.chart_of_accounts where code = '731.02') <> 'Inventory count shortage' then
    raise exception 'FAIL 2: national attributes';
  end if;
  if (select count(*) from public.chart_of_accounts where is_group) <> 198 then raise exception 'FAIL 2: % groups', (select count(*) from public.chart_of_accounts where is_group); end if;
  -- Guard rules A9 / A10 no longer carry old codes in their params (the roles decide).
  if exists (select 1 from public.guard_rules where params ?| array['cash_codes', 'receivable_code', 'payable_code']) then
    raise exception 'FAIL 2: guard params %', (select jsonb_object_agg(code, params) from public.guard_rules where params ?| array['cash_codes', 'receivable_code', 'payable_code']);
  end if;
  -- No function or view still names an old 4-digit account code (they would find nothing after the move).
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.prosrc ~ '''[1-6][0-9]{3}''')
     or exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relkind in ('v', 'm') and pg_get_viewdef(c.oid) ~ '''[1-6][0-9]{3}''') then
    raise exception 'FAIL 2: old literal codes in %', (
      select string_agg(x, ', ') from (
        select p.proname::text x from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.prosrc ~ '''[1-6][0-9]{3}'''
        union all
        select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind in ('v', 'm') and pg_get_viewdef(c.oid) ~ '''[1-6][0-9]{3}''') q);
  end if;
end $$;

-- 3. Cash split and unknown accounts ------------------------------------------------------------
do $$
declare
  v_bad text;
begin
  select string_agg(a.name, ', ') into v_bad from public.accounts a join public.chart_of_accounts c on c.id = a.coa_id
   where a.id::text like '00000000-0000-0000-c0a3-%'
     and (c.code !~ case when a.type = 'Bank' then '^223\.[0-9]{2}$' else '^221\.[0-9]{2}$' end or c.code = '221.00' or c.name <> a.name);
  if v_bad is not null or (select count(*) from public.accounts a join public.chart_of_accounts c on c.id = a.coa_id where a.id::text like '00000000-0000-0000-c0a3-%') <> 4 then
    raise exception 'FAIL 3: cash accounts without their own sub-account: %', v_bad;
  end if;
  -- Every line with a cash account sits on that account's sub-account; lines without one on 221.00.
  if exists (select 1 from public.journal_entry_lines l join public.accounts a on a.id = l.account_id
              join public.chart_of_accounts c on c.id = l.coa_id
              where c.code ~ '^22[13]\.' and l.coa_id <> a.coa_id) then
    raise exception 'FAIL 3: cash lines not on their own sub-account';
  end if;
  if (select count(*) from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id
       where c.code = '221.00' and l.account_id is null) <> 2 then
    raise exception 'FAIL 3: lines without an account on 221.00: %', (select count(*) from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id where c.code = '221.00');
  end if;
  -- Kassa Mərkəz: 2000 - 70 - 300 - 200 - 300 = 1130.
  if (select sum(l.debit - l.credit) from public.journal_entry_lines l join public.accounts a on a.coa_id = l.coa_id
       where a.id = '00000000-0000-0000-c0a3-0000000000a1') <> 1130 then
    raise exception 'FAIL 3: Kassa Mərkəz sub-account balance';
  end if;
  -- Unknown accounts: nearest national account by type, own sub-account, map row with the reason.
  if (select new_code from public.coa_migration_map where old_code = '6300') <> '731.04'
     or (select new_code from public.coa_migration_map where old_code = '1450') <> '245.01'
     or (select new_code from public.coa_migration_map where old_code = '4980') <> '611.03'
     or (select reason from public.coa_migration_map where old_code = '6300') not like 'auto (COA-3)%'
     or (select name from public.chart_of_accounts where code = '731.04') <> 'Reklam xərcləri'
     or (select account_type from public.chart_of_accounts where code = '611.03') <> 'revenue' then
    raise exception 'FAIL 3: unknown accounts %', (select jsonb_object_agg(old_code, new_code) from public.coa_migration_map where reason like 'auto%');
  end if;
end $$;

-- 4. After the move: new cash account, cash posting, remap (all undone at the savepoint) -----------
savepoint after_move;
do $$
declare
  v_acc uuid;
  v_sub text;
  v_entry uuid;
  v_res jsonb;
  v_err text;
begin
  insert into public.accounts (code, name, type) values ('COA3-B3', 'COA3 Bank Yeni', 'Bank') returning id into v_acc;
  select c.code into v_sub from public.accounts a join public.chart_of_accounts c on c.id = a.coa_id where a.id = v_acc;
  if v_sub !~ '^223\.[0-9]{2}$' or (select count(*) from public.chart_of_accounts where code = v_sub) <> 1 then raise exception 'FAIL 4: new bank account got %', v_sub; end if;
  -- A posting that asks for the shared cash role with this account lands on its sub-account.
  v_entry := pg_temp.je('2026-03-01', 'cash_in', jsonb_build_array(
    pg_temp.l(public.gl_account_code_for_role('cash'), 55, 0, v_acc), pg_temp.l(public.gl_account_code_for_role('other_income'), 0, 55)));
  if (select c.code from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id
       where l.journal_entry_id = v_entry and l.debit > 0) <> v_sub then
    raise exception 'FAIL 4: cash posting not on the sub-account';
  end if;
end $$;

do $$
declare
  v_from uuid := (select id from public.chart_of_accounts where code = '731.04');
  v_to uuid := (select id from public.chart_of_accounts where code = '731.01');
  v_res jsonb;
begin
  -- Not an admin: refused (a finance user too).
  perform pg_temp.as_user('00000000-0000-0000-c0a3-00000000000f');
  begin
    perform public.coa_remap_account(v_from, v_to, 'test');
    raise exception 'FAIL 4: finance user could remap';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.as_user('00000000-0000-0000-c0a3-00000000000a');
  -- 731.04 has a January line (closed): refused.
  begin
    perform public.coa_remap_account(v_from, v_to, 'test');
    raise exception 'FAIL 4: remap went through a closed period';
  exception when invalid_parameter_value then
    if sqlerrm not like '%2026-01%' then raise; end if;
  end;
  begin
    perform public.coa_remap_account(v_from, v_to, '  ');
    raise exception 'FAIL 4: remap without a reason';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.coa_remap_account(v_from, (select id from public.chart_of_accounts where code = '731'), 'to a group');
    raise exception 'FAIL 4: remap to a group';
  exception when invalid_parameter_value then null;
  end;
  update public.accounting_periods set status = 'open' where period_year = 2026 and period_month = 1;
  v_res := public.coa_remap_account(v_from, v_to, 'advertising is other operating expense');
  if (v_res ->> 'lines')::int <> 1 or exists (select 1 from public.journal_entry_lines where coa_id = v_from) then
    raise exception 'FAIL 4: remap result %', v_res;
  end if;
  if (select new_code from public.coa_migration_map where old_code = '6300') <> '731.01'
     or not exists (select 1 from public.audit_logs where action = 'UPDATE' and record_id = v_from and new_values_json ->> 'operation' = 'coa_remap_account')
     or not exists (select 1 from public.coa_migration_log where step = 'remap' and from_coa_id = v_from and line_count = 1) then
    raise exception 'FAIL 4: remap not recorded';
  end if;
  perform pg_temp.as_server();
end $$;
rollback to savepoint after_move;

-- 5. A second run changes nothing --------------------------------------------------------------
create temp table t_after as
select (select count(*) from public.chart_of_accounts) as coa_rows,
       (select string_agg(id::text || code || COALESCE(parent_id::text, '') || COALESCE(is_active::text, ''), ',' order by id) from public.chart_of_accounts) as coa,
       (select string_agg(id::text || coa_id, ',' order by id) from public.journal_entry_lines) as lines,
       (select count(*) from public.coa_migration_runs) as runs;
do $$
begin
  if public._coa_national_apply() is not null then raise exception 'FAIL 5: second run did something'; end if;
  if (select count(*) from public.chart_of_accounts) <> (select coa_rows from t_after)
     or (select string_agg(id::text || code || COALESCE(parent_id::text, '') || COALESCE(is_active::text, ''), ',' order by id) from public.chart_of_accounts) <> (select coa from t_after)
     or (select string_agg(id::text || coa_id, ',' order by id) from public.journal_entry_lines) <> (select lines from t_after)
     or (select count(*) from public.coa_migration_runs) <> (select runs from t_after) then
    raise exception 'FAIL 5: second run changed the chart or the lines';
  end if;
end $$;

-- 6. Rollback restores the start exactly; the move can run again ---------------------------------
\ir ../scripts/coa3_rollback.sql

do $$
begin
  if public.coa_national_active() then raise exception 'FAIL 6: still active'; end if;
  if (select count(*) from public.chart_of_accounts) <> (select coa_rows from t_start)
     or (select string_agg(id::text || code || name || account_type || COALESCE(parent_id::text, '') || COALESCE(is_active::text, ''), ',' order by id) from public.chart_of_accounts) <> (select coa from t_start) then
    raise exception 'FAIL 6: chart not restored';
  end if;
  if (select string_agg(role_key || coa_id, ',' order by role_key) from public.gl_account_roles) <> (select roles from t_start) then
    raise exception 'FAIL 6: roles not restored';
  end if;
  if (select string_agg(id::text || COALESCE(coa_id::text, '-'), ',' order by id) from public.accounts) <> (select links from t_start) then
    raise exception 'FAIL 6: cash account links not restored';
  end if;
  if (select string_agg(id::text || coa_id, ',' order by id) from public.journal_entry_lines) <> (select lines from t_start) then
    raise exception 'FAIL 6: journal lines not restored';
  end if;
  if exists (
    select 1 from t_tb_before b
      full join (select r->>'code' as code, (r->>'closing_debit')::numeric - (r->>'closing_credit')::numeric as net
                   from jsonb_array_elements(public.get_gl_trial_balance('2026-01-01', '2026-12-31') -> 'rows') r) a on a.code = b.code
     where abs(coalesce(a.net, 0) - coalesce(b.net, 0)) > 0.005) then
    raise exception 'FAIL 6: trial balance not restored';
  end if;
  if (select params ->> 'receivable_code' from public.guard_rules where code = 'A10') is distinct from '1200'
     or (select params -> 'cash_codes' from public.guard_rules where code = 'A9') is distinct from '["1000", "1100"]'::jsonb then
    raise exception 'FAIL 6: guard params not restored';
  end if;
  if public._coa_national_apply() is null then raise exception 'FAIL 6: the move does not run again'; end if;
  if not public.coa_national_active() then raise exception 'FAIL 6: not active after the second move'; end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
