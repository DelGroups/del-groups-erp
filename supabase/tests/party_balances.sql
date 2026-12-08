-- Checks supabase/migrations/20261231140000_party_balances.sql (PARTY-8) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED. Runs in one transaction and
-- rolls it back. Other tests' rows may be in the database, so every check looks only at this test's rows.
--
-- ZQ8 Both: customer (opening 150, stored 150) + supplier (opening 200, stored 200) on one card: no difference,
-- net -50. ZQ8 Drift: customer opening 80 but stored 50: listed, delta 30. ZQ8 Gone: merged away, not listed.

begin;

insert into public.roles (name, permissions, description, is_system)
select 'Party8 test: customers', '{"can_view_customers": true}'::jsonb, 'PARTY-8 test', false
where not exists (select 1 from public.roles where name = 'Party8 test: customers');
insert into public.roles (name, permissions, description, is_system)
select 'Party8 test: reports', '{"can_view_financial_reports": true}'::jsonb, 'PARTY-8 test', false
where not exists (select 1 from public.roles where name = 'Party8 test: reports');

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0d08-00000000000c', 'party8-c@example.test', '{"full_name": "Party8 Customers"}'),
  ('00000000-0000-0000-0d08-00000000000f', 'party8-f@example.test', '{"full_name": "Party8 Reports"}'),
  ('00000000-0000-0000-0d08-00000000000b', 'party8-n@example.test', '{"full_name": "Party8 Nobody"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Party8 test: customers' limit 1)
where id = '00000000-0000-0000-0d08-00000000000c';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Party8 test: reports' limit 1)
where id = '00000000-0000-0000-0d08-00000000000f';
update public.profiles set is_active = true, role_id = null where id = '00000000-0000-0000-0d08-00000000000b';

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

insert into public.customers (id, full_name, entity_type, opening_balance, balance)
values ('00000000-0000-0000-0d08-0000000000c1', 'ZQ8 Both', 'legal', 150, 150),
       ('00000000-0000-0000-0d08-0000000000c2', 'ZQ8 Drift', 'legal', 80, 50),
       ('00000000-0000-0000-0d08-0000000000c3', 'ZQ8 Gone', 'legal', 10, 0);
insert into public.suppliers (id, full_name, entity_type, opening_balance, balance)
values ('00000000-0000-0000-0d08-0000000000d1', 'ZQ8 Both', 'legal', 200, 200);
delete from public.partners where supplier_id = '00000000-0000-0000-0d08-0000000000d1';
update public.partners set supplier_id = '00000000-0000-0000-0d08-0000000000d1', is_supplier = true
where customer_id = '00000000-0000-0000-0d08-0000000000c1';
update public.partners set merged_into_id = (select id from public.partners where customer_id = '00000000-0000-0000-0d08-0000000000c1'),
  is_deleted = true, deleted_at = now()
where customer_id = '00000000-0000-0000-0d08-0000000000c3';

create temp table ids as
select (select id from public.partners where customer_id = '00000000-0000-0000-0d08-0000000000c1') as both_id,
       (select id from public.partners where customer_id = '00000000-0000-0000-0d08-0000000000c2') as drift_id,
       (select id from public.partners where customer_id = '00000000-0000-0000-0d08-0000000000c3') as gone_id;

-- 1. Service role: both sides.
do $$
declare
  i record;
  b record;
begin
  select * into i from ids;
  select * into b from public.party_balances() x where x.party_id = i.both_id;
  perform pg_temp.expect('one card, both sides, net', b.customer_id = '00000000-0000-0000-0d08-0000000000c1'
    and b.supplier_id = '00000000-0000-0000-0d08-0000000000d1' and b.receivable = 150 and b.payable = 200 and b.net = -50
    and b.as_of is not null);
  perform pg_temp.expect('customer only: payable 0', exists (select 1 from public.party_balances() x where x.party_id = i.drift_id
    and x.receivable = 80 and x.payable = 0 and x.net = 80));
  perform pg_temp.expect('merged card not listed', not exists (select 1 from public.party_balances() x where x.party_id = i.gone_id));

  perform pg_temp.expect('difference listed with its delta', exists (select 1 from public.party_balance_differences() d
    where d.party_id = i.drift_id and d.ledger_receivable = 80 and d.stored_receivable = 50 and d.delta_receivable = 30
      and d.ledger_payable is null and d.delta_payable = 0));
  perform pg_temp.expect('matching card not listed', not exists (select 1 from public.party_balance_differences() d where d.party_id = i.both_id));
end $$;

-- 2. A user who sees customers only: receivable, no payable, no net; no comparison report.
select pg_temp.as_user('00000000-0000-0000-0d08-00000000000c');
do $$
declare
  i record;
  b record;
begin
  select * into i from ids;
  select * into b from public.party_balances() x where x.party_id = i.both_id;
  perform pg_temp.expect('customers viewer: receivable only', b.receivable = 150 and b.payable is null and b.net is null);
  perform pg_temp.expect('customers viewer: no comparison', pg_temp.err('select * from public.party_balance_differences()') like 'forbidden%');
end $$;

-- 3. Financial reports: both sides and the comparison.
select pg_temp.as_user('00000000-0000-0000-0d08-00000000000f');
do $$
declare
  i record;
begin
  select * into i from ids;
  perform pg_temp.expect('reports: both sides', exists (select 1 from public.party_balances() x where x.party_id = i.both_id and x.net = -50));
  perform pg_temp.expect('reports: comparison', exists (select 1 from public.party_balance_differences() d where d.party_id = i.drift_id));
end $$;

-- 4. Nobody: refused. Grants.
select pg_temp.as_user('00000000-0000-0000-0d08-00000000000b');
do $$
begin
  perform pg_temp.expect('no rights: refused', pg_temp.err('select * from public.party_balances()') like 'forbidden%');
end $$;
select set_config('request.jwt.claims', '', true);
do $$
begin
  perform pg_temp.expect('grants',
    not has_function_privilege('anon', 'public.party_balances(date)', 'execute')
    and not has_function_privilege('anon', 'public.party_balance_differences(date)', 'execute')
    and has_function_privilege('authenticated', 'public.party_balances(date)', 'execute')
    and not has_function_privilege('authenticated', 'public._party_balance_access()', 'execute'));
end $$;

select 'ALL CHECKS PASSED';
rollback;
