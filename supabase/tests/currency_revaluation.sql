-- Checks supabase/migrations/20261231190000_currency_revaluation.sql (CUR-3) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. Any failed check raises an exception; the last line prints
-- ALL CHECKS PASSED. Runs in one transaction and rolls it back.

begin;

insert into public.roles (name, permissions, description, is_system)
select 'Cur3 test: finance', '{"can_view_finance": true, "can_manage_finance": true}'::jsonb, 'CUR-3 test', false
where not exists (select 1 from public.roles where name = 'Cur3 test: finance');
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c03-00000000000a', 'cur3-a@example.test', '{"full_name": "Cur3 Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0c03-00000000000e', 'cur3-e@example.test', '{"full_name": "Cur3 Finance"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1)
where id = '00000000-0000-0000-0c03-00000000000a';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Cur3 test: finance' limit 1)
where id = '00000000-0000-0000-0c03-00000000000e';

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.expect(p_step text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL %', p_step; end if;
end $$;
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return '';
exception when others then
  return sqlerrm;
end $$;
-- The ledger's cash balance of one account.
create or replace function pg_temp.cash(p uuid) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0) from public.journal_entry_lines l where l.account_id = p;
$$;
create or replace function pg_temp.bal(p uuid) returns text language sql as $$
  select trim(to_char(a.balance_fc, 'FM999999990.00')) || '/' || trim(to_char(a.balance, 'FM999999990.00')) from public.accounts a where a.id = p;
$$;
-- Alarms of one Guard check on one account.
create or replace function pg_temp.alarms(p_check text, p uuid) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from public.guard_check_%s(''{}''::jsonb, null) where entity_id = $1', p_check) into n using p;
  return n;
end $$;

-- The days are in the past, in open periods.
delete from public.exchange_rates where currency_code in ('USD', 'EUR', 'IRR');
delete from public.accounting_periods where (period_year, period_month) in ((2026, 9), (2026, 10), (2026, 11));
insert into public.exchange_rates (currency_code, rate_date, rate_to_azn, source) values
  ('USD', '2026-09-01', 1.7, 'cbar'), ('USD', '2026-10-31', 1.8, 'cbar'), ('USD', '2026-11-30', 1.75, 'cbar'),
  ('EUR', '2026-10-30', 2, 'cbar');

select pg_temp.as_user('00000000-0000-0000-0c03-00000000000a');
create temp table ids as
select public.create_account_currency('C3U', 'Cur3 USD', 'Bank', 'USD') as usd,
       public.create_account_currency('C3E', 'Cur3 EUR', 'Bank', 'EUR') as eur,
       public.create_account_currency('C3R', 'Cur3 IRR', 'Kassa', 'IRR') as irr,
       public.create_account_atomic('C3A', 'Cur3 Kassa', 'Kassa', 5000) as azn;

-- On 1 September: 1000 USD at 1.70, 100 EUR at 2.10, rials at 0.000002.
select public.use_document_date('2026-09-01');
select public._post_cash_fc(usd, 'Mədaxil', 1000, 1.7, 'Sair gəlir', 'C3') from ids;
select public._post_cash_fc(eur, 'Mədaxil', 100, 2.1, 'Sair gəlir', 'C3') from ids;
select public._post_cash_fc(irr, 'Mədaxil', 10000000, 0.000002, 'Sair gəlir', 'C3') from ids;
select set_config('app.document_date', '', true);

-- ─── Who, when ───────────────────────────────────────────────────────────────

select pg_temp.as_user('00000000-0000-0000-0c03-00000000000e');
select pg_temp.expect('preview is for admins', pg_temp.err($q$select public.revaluation_preview('2026-10-31')$q$) like 'forbidden%');
select pg_temp.expect('post is for admins', pg_temp.err($q$select public.post_revaluation('2026-10-31', null)$q$) like 'forbidden%');
select pg_temp.expect('cancel is for admins', pg_temp.err($q$select public.cancel_revaluation(gen_random_uuid(), 'test')$q$) like 'forbidden%');
select pg_temp.as_user('00000000-0000-0000-0c03-00000000000a');
select pg_temp.expect('no date', pg_temp.err($q$select public.post_revaluation(null, null)$q$) like 'revaluation_date%');
select pg_temp.expect('a future day', pg_temp.err($q$select public.post_revaluation(public.document_today() + 1, null)$q$) like 'revaluation_future%');
insert into public.accounting_periods (period_year, period_month, status) values (2026, 10, 'closed');
select pg_temp.expect('a closed period: preview', pg_temp.err($q$select public.revaluation_preview('2026-10-31')$q$) like 'period_closed%');
select pg_temp.expect('a closed period: post', pg_temp.err($q$select public.post_revaluation('2026-10-31', null)$q$) like 'period_closed%');
delete from public.accounting_periods where (period_year, period_month) = (2026, 10);

-- ─── Preview ─────────────────────────────────────────────────────────────────

create or replace function pg_temp.pv(p_date date, p uuid) returns text language sql as $$
  select (r ->> 'state') || ' ' || coalesce(r ->> 'difference', '-') from jsonb_array_elements(public.revaluation_preview(p_date)) r where r ->> 'account_id' = p::text;
$$;
select pg_temp.expect('preview USD +100', pg_temp.pv('2026-10-31', (select usd from ids)) = 'ok 100.00');
select pg_temp.expect('preview EUR -10', pg_temp.pv('2026-10-31', (select eur from ids)) = 'ok -10.00');
select pg_temp.expect('preview IRR has no rate', pg_temp.pv('2026-10-31', (select irr from ids)) = 'no_rate -');
select pg_temp.expect('no AZN account', pg_temp.pv('2026-10-31', (select azn from ids)) is null);
select pg_temp.expect('the rate''s day', (select r ->> 'rate_date' = '2026-10-30' from jsonb_array_elements(public.revaluation_preview('2026-10-31')) r where r ->> 'account_id' = (select eur::text from ids)));
select pg_temp.expect('before the money came', pg_temp.pv('2026-08-31', (select usd from ids)) is null);
select pg_temp.expect('a preview posts nothing', pg_temp.bal((select usd from ids)) = '1000.00/1700.00');

-- ─── Post ────────────────────────────────────────────────────────────────────

select pg_temp.expect('what was seen must still be true', pg_temp.err($q$select public.post_revaluation('2026-10-31', 1)$q$) like 'revaluation_changed%');
create temp table run1 as select public.post_revaluation('2026-10-31',
  (select sum((r ->> 'difference')::numeric) from jsonb_array_elements(public.revaluation_preview('2026-10-31')) r where r ->> 'state' = 'ok')) as r;
select pg_temp.expect('USD revalued', pg_temp.bal((select usd from ids)) = '1000.00/1800.00');
select pg_temp.expect('EUR revalued', pg_temp.bal((select eur from ids)) = '100.00/200.00');
select pg_temp.expect('IRR left alone', pg_temp.bal((select irr from ids)) = '10000000.00/20.00');
select pg_temp.expect('ledger follows', pg_temp.cash((select usd from ids)) = 1800 and pg_temp.cash((select eur from ids)) = 200);
select pg_temp.expect('one entry on that day', (select count(*) = 1 and bool_and(entry_date = '2026-10-31') from public.journal_entries where source_type = 'currency_revaluation' and source_id = (select (r ->> 'revaluation_id')::uuid from run1)));
select pg_temp.expect('the entry balances', (select sum(debit) = sum(credit) from public.journal_entry_lines where journal_entry_id = (select (r ->> 'journal_entry_id')::uuid from run1)));
select pg_temp.expect('gain and loss', (select sum(credit) from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id where c.code = public.gl_account_code_for_role('fx_gain') and l.journal_entry_id = (select (r ->> 'journal_entry_id')::uuid from run1)) = 100
  and (select sum(debit) from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id where c.code = public.gl_account_code_for_role('fx_loss') and l.journal_entry_id = (select (r ->> 'journal_entry_id')::uuid from run1)) = 10);
select pg_temp.expect('no cash row', not exists (select 1 from public.transactions where source_type = 'currency_revaluation'));
select pg_temp.expect('the next document is dated today', coalesce(current_setting('app.document_date', true), '') = '');

-- Again on the same day: nothing. An earlier day: refused per account. The next day: nothing to do at the same rate.
select pg_temp.expect('once per day', pg_temp.pv('2026-10-31', (select usd from ids)) = 'done 0.00');
select pg_temp.expect('again posts nothing', (public.post_revaluation('2026-10-31', null) ->> 'accounts')::int = 0);
select pg_temp.expect('an earlier day', pg_temp.pv('2026-10-15', (select usd from ids)) like 'later%');
select pg_temp.expect('an earlier day posts nothing', (public.post_revaluation('2026-10-15', null) ->> 'accounts')::int = 0);
select pg_temp.expect('the same rate', pg_temp.pv('2026-11-01', (select usd from ids)) = 'same 0.00');
-- A rial rate typed later: only that account is left for the day.
insert into public.exchange_rates (currency_code, rate_date, rate_to_azn, source) values ('IRR', '2026-10-31', 0.000003, 'manual');
select pg_temp.expect('an account with a late rate', (public.post_revaluation('2026-10-31', 10) ->> 'accounts')::int = 1 and pg_temp.bal((select irr from ids)) = '10000000.00/30.00');

-- ─── The checks that read the AZN balance ────────────────────────────────────

select pg_temp.expect('guard C2 is quiet', pg_temp.alarms('c2', (select usd from ids)) = 0 and pg_temp.alarms('c2', (select eur from ids)) = 0);
select pg_temp.expect('guard A9 is quiet', pg_temp.alarms('a9', (select usd from ids)) = 0);
update public.accounts set balance = balance + 5 where id = (select usd from ids);
select pg_temp.expect('guard C2 still sees a wrong balance', pg_temp.alarms('c2', (select usd from ids)) = 1);
select public.reconcile_account_balance_atomic((select usd from ids));
select pg_temp.expect('reconcile keeps the revaluation', pg_temp.bal((select usd from ids)) = '1000.00/1800.00');

-- All 1000 dollars leave at 1.85 (1850 AZN, more than the 1800 of the books): not below zero.
select public.use_document_date('2026-11-10');
select public._post_cash_fc(usd, 'Məxaric', 1000, 1.85, 'Sair xərclər', 'C3') from ids;
select set_config('app.document_date', '', true);
select pg_temp.expect('empty in dollars', pg_temp.bal((select usd from ids)) = '0.00/-50.00');
select pg_temp.expect('guard C1 is quiet', pg_temp.alarms('c1', (select usd from ids)) = 0);
create temp table mv as select t.id, t.account_id, coalesce(t.transaction_date, t.created_at) as ts from public.transactions t
 where t.account_id = (select usd from ids) and t.type = 'Məxaric';
select pg_temp.expect('a day with the money: no shortage', not exists (select 1 from public._cash_timeline_violations(
  (select jsonb_agg(jsonb_build_object('key', 'transactions:' || id, 'account_id', account_id, 'amount', -1850, 'old_ts', ts, 'new_ts', ts - interval '10 days')) from mv))));
select pg_temp.expect('before the money came: a shortage in AZN at that day''s rate', (select min(shortfall) = 1700 from public._cash_timeline_violations(
  (select jsonb_agg(jsonb_build_object('key', 'transactions:' || id, 'account_id', account_id, 'amount', -1850, 'old_ts', ts, 'new_ts', timestamptz '2026-08-20 12:00+04')) from mv))));
-- An AZN account as before.
select pg_temp.expect('an AZN account is as before', (select count(*) from public._cash_events((select azn from ids))) = 1
  and (select amount from public._cash_events((select azn from ids))) = 5000);

-- The empty account's leftover goes at the end of the month.
create temp table run2 as select public.post_revaluation('2026-11-30', null) as r;
select pg_temp.expect('an empty account is worth zero', pg_temp.bal((select usd from ids)) = '0.00/0.00' and pg_temp.cash((select usd from ids)) = 0);
select pg_temp.expect('guard is quiet after it', pg_temp.alarms('c2', (select usd from ids)) = 0 and pg_temp.alarms('c1', (select usd from ids)) = 0);

-- ─── Reverse ─────────────────────────────────────────────────────────────────

create or replace function pg_temp.cancel(p text, p_reason text) returns jsonb language sql as $$ select public.cancel_revaluation(p::uuid, p_reason); $$;
select pg_temp.expect('a reason', pg_temp.err(format('select public.cancel_revaluation(%L, ''x'')', (select r ->> 'revaluation_id' from run2))) like 'revaluation_reason%');
select pg_temp.expect('the newest first', pg_temp.err(format('select public.cancel_revaluation(%L, ''wrong rate'')', (select r ->> 'revaluation_id' from run1))) like 'revaluation_later%');
insert into public.accounting_periods (period_year, period_month, status) values (2026, 11, 'closed');
select pg_temp.expect('not in a closed period', pg_temp.err(format('select public.cancel_revaluation(%L, ''wrong rate'')', (select r ->> 'revaluation_id' from run2))) like 'period_closed%');
delete from public.accounting_periods where (period_year, period_month) = (2026, 11);
select pg_temp.cancel((select r ->> 'revaluation_id' from run2), 'wrong rate');
select pg_temp.expect('back to before', pg_temp.bal((select usd from ids)) = '0.00/-50.00' and pg_temp.cash((select usd from ids)) = -50);
select pg_temp.expect('the reversal is on that day', (select e.entry_date = '2026-11-30' from public.currency_revaluations v join public.journal_entries e on e.id = v.cancel_journal_entry_id where v.id = (select (r ->> 'revaluation_id')::uuid from run2)));
select pg_temp.expect('not twice', pg_temp.err(format('select public.cancel_revaluation(%L, ''again'')', (select r ->> 'revaluation_id' from run2))) like 'revaluation_not_found%');
select pg_temp.cancel((select r ->> 'revaluation_id' from run1), 'wrong rate');
select pg_temp.expect('EUR back too', pg_temp.bal((select eur from ids)) = '100.00/210.00');
select pg_temp.expect('guard is quiet after a reversal', pg_temp.alarms('c2', (select usd from ids)) = 0 and pg_temp.alarms('a9', (select eur from ids)) = 0);
select pg_temp.expect('the day is free again', pg_temp.pv('2026-10-31', (select eur from ids)) = 'ok -10.00');

-- ─── The monthly run ─────────────────────────────────────────────────────────

select set_config('request.jwt.claims', '', true);
select pg_temp.expect('the server posts', (public.revaluation_scheduled('2026-10-31') ->> 'accounts')::int >= 2 and pg_temp.bal((select eur from ids)) = '100.00/200.00');
select pg_temp.expect('the server posts once', (public.revaluation_scheduled('2026-10-31') ->> 'accounts')::int = 0);
select pg_temp.expect('rights', not has_function_privilege('authenticated', 'public.revaluation_scheduled(date)', 'execute')
  and not has_function_privilege('authenticated', 'public._post_revaluation(date, numeric)', 'execute')
  and not has_table_privilege('authenticated', 'public.currency_revaluations', 'select')
  and has_function_privilege('authenticated', 'public.post_revaluation(date, numeric)', 'execute')
  and not has_function_privilege('anon', 'public.post_revaluation(date, numeric)', 'execute'));

rollback;
select 'ALL CHECKS PASSED';
