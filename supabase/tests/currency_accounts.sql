-- Checks supabase/migrations/20261231170000_currency_accounts.sql (CUR-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. Any failed check raises an exception; the last line prints
-- ALL CHECKS PASSED. Runs in one transaction and rolls it back.

begin;

insert into public.roles (name, permissions, description, is_system)
select 'Cur1 test: finance', '{"can_view_finance": true, "can_manage_finance": true}'::jsonb, 'CUR-1 test', false
where not exists (select 1 from public.roles where name = 'Cur1 test: finance');
insert into public.roles (name, permissions, description, is_system)
select 'Cur1 test: none', '{}'::jsonb, 'CUR-1 test', false
where not exists (select 1 from public.roles where name = 'Cur1 test: none');
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c01-00000000000e', 'cur1-e@example.test', '{"full_name": "Cur1 Finance"}'),
  ('00000000-0000-0000-0c01-00000000000f', 'cur1-f@example.test', '{"full_name": "Cur1 None"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Cur1 test: finance' limit 1)
where id = '00000000-0000-0000-0c01-00000000000e';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Cur1 test: none' limit 1)
where id = '00000000-0000-0000-0c01-00000000000f';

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

select pg_temp.expect('IRR is a currency', exists (select 1 from public.currencies where code = 'IRR'));
select pg_temp.expect('existing accounts are AZN', not exists (select 1 from public.accounts where currency_code <> 'AZN'));
insert into public.exchange_rates (currency_code, rate_date, rate_to_azn, source) values ('IRR', '2001-01-01', 0.0000012, 'manual');
select pg_temp.expect('a tiny rate keeps its digits', (select rate_to_azn from public.exchange_rates where currency_code = 'IRR' and rate_date = '2001-01-01') = 0.0000012);

-- A user without the permission cannot create one.
select pg_temp.as_user('00000000-0000-0000-0c01-00000000000f');
select pg_temp.expect('forbidden', pg_temp.err($q$select public.create_account_currency('CUR1-X', 'Cur1 X', 'Bank', 'USD')$q$) like 'forbidden%');

select pg_temp.as_user('00000000-0000-0000-0c01-00000000000e');
select pg_temp.expect('unknown currency', pg_temp.err($q$select public.create_account_currency('CUR1-X', 'Cur1 X', 'Bank', 'XXX')$q$) like 'invalid_currency%');
create temp table ids as
select public.create_account_currency('CUR1-U', 'Cur1 Bank USD', 'Bank', 'USD') as usd,
       public.create_account_atomic('CUR1-A', 'Cur1 Kassa', 'Kassa', 0) as azn;
select pg_temp.expect('the new account has its currency', (select currency_code from public.accounts where id = (select usd from ids)) = 'USD');
select pg_temp.expect('a plain account is AZN', (select currency_code from public.accounts where id = (select azn from ids)) = 'AZN');

-- No movements yet: the currency can change.
update public.accounts set currency_code = 'EUR' where id = (select usd from ids);
update public.accounts set currency_code = 'USD' where id = (select usd from ids);

-- Nothing posts to a foreign-currency account.
select pg_temp.expect('cash row refused', pg_temp.err(format($q$select public.post_cash_transaction(%L, 'Mədaxil', 10, 'Test', 'cur1')$q$, (select usd from ids))) like 'foreign_account_blocked%');
select pg_temp.expect('opening balance refused', pg_temp.err(format($q$select public.set_account_opening_balance_atomic(%L, 10)$q$, (select usd from ids))) like 'foreign_account_blocked%');
select pg_temp.expect('nothing was booked', not exists (select 1 from public.transactions where account_id = (select usd from ids)) and (select balance from public.accounts where id = (select usd from ids)) = 0);

-- An AZN account posts as before, then keeps its currency.
select public.post_cash_transaction((select azn from ids), 'Mədaxil', 10, 'Test', 'cur1');
select pg_temp.expect('AZN posts', (select balance from public.accounts where id = (select azn from ids)) = 10);
select pg_temp.expect('currency locked', pg_temp.err(format($q$update public.accounts set currency_code = 'USD' where id = %L$q$, (select azn from ids))) like 'account_currency_locked%');
select pg_temp.expect('moving a row to a foreign account refused', pg_temp.err(format($q$update public.transactions set account_id = %L where account_id = %L$q$, (select usd from ids), (select azn from ids))) like 'foreign_account_blocked%');
update public.accounts set name = 'Cur1 Kassa 2', currency_code = 'AZN' where id = (select azn from ids);

-- Every column that names a cash account is guarded (not ledger lines, since CUR-2, revaluations, which are of foreign accounts, or the account an expense is paid from, since CUR-6).
select pg_temp.expect('guards', not exists (
  select 1 from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
   where c.contype = 'f' and c.confrelid = 'public.accounts'::regclass and c.conrelid not in ('public.journal_entry_lines'::regclass, 'public.currency_revaluation_lines'::regclass)
     and not (c.conrelid = 'public.expenses'::regclass and a.attname = 'account_id')
     and not exists (select 1 from pg_trigger t where t.tgrelid = c.conrelid and t.tgname = 'trg_foreign_account_' || a.attname)));

select pg_temp.expect('anon cannot call', not has_function_privilege('anon', 'public.create_account_currency(text, text, text, text)', 'execute'));

rollback;
select 'ALL CHECKS PASSED';
