-- Checks supabase/migrations/20261231130000_party_lookup.sql (PARTY-7) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED. Runs in one transaction and
-- rolls it back. Other tests' rows may be in the database, so every check looks only at this test's rows.
--
-- ZQ7 Compet: a supplier only. A customer lookup typed "zq7 comp" lists it under other counterparties;
-- picking it gives the same counterparty a customer record (no second card). ZQ7 Both: customer + supplier,
-- never listed. ZQ7 Gone: merged away, never listed.

begin;

insert into public.roles (name, permissions, description, is_system)
select 'Party7 test: customers', '{"can_view_customers": true, "can_manage_customers": true}'::jsonb, 'PARTY-7 test', false
where not exists (select 1 from public.roles where name = 'Party7 test: customers');
insert into public.roles (name, permissions, description, is_system)
select 'Party7 test: viewer', '{"can_view_customers": true}'::jsonb, 'PARTY-7 test', false
where not exists (select 1 from public.roles where name = 'Party7 test: viewer');

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0d07-00000000000e', 'party7-e@example.test', '{"full_name": "Party7 Editor"}'),
  ('00000000-0000-0000-0d07-00000000000c', 'party7-v@example.test', '{"full_name": "Party7 Viewer"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Party7 test: customers' limit 1)
where id = '00000000-0000-0000-0d07-00000000000e';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Party7 test: viewer' limit 1)
where id = '00000000-0000-0000-0d07-00000000000c';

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

-- S1: a supplier only (its partner from the trigger).
insert into public.suppliers (id, full_name, company_name, phone, voen, entity_type, address)
values ('00000000-0000-0000-0d07-0000000000d1', 'ZQ7 Compet', 'ZQ7 Compet MMC', '+994 50 777 00 01', '7700000001', 'legal', 'Bakı');
update public.partners set director_name = 'Rəşad', default_price_tier = 'wholesale'
where supplier_id = '00000000-0000-0000-0d07-0000000000d1';
-- C2 + S2 on one partner.
insert into public.customers (id, full_name, entity_type) values ('00000000-0000-0000-0d07-0000000000c2', 'ZQ7 Both', 'legal');
insert into public.suppliers (id, full_name, entity_type) values ('00000000-0000-0000-0d07-0000000000d2', 'ZQ7 Both', 'legal');
delete from public.partners where supplier_id = '00000000-0000-0000-0d07-0000000000d2';
update public.partners set supplier_id = '00000000-0000-0000-0d07-0000000000d2', is_supplier = true
where customer_id = '00000000-0000-0000-0d07-0000000000c2';
-- S3: merged away.
insert into public.suppliers (id, full_name, entity_type) values ('00000000-0000-0000-0d07-0000000000d3', 'ZQ7 Gone', 'legal');
update public.partners set merged_into_id = (select id from public.partners where customer_id = '00000000-0000-0000-0d07-0000000000c2'),
  is_deleted = true, deleted_at = now()
where supplier_id = '00000000-0000-0000-0d07-0000000000d3';

create temp table s1 as select id from public.partners where supplier_id = '00000000-0000-0000-0d07-0000000000d1';

-- 1. The lookup (service role: no user).
do $$
declare
  v_s1 uuid := (select id from s1);
begin
  perform pg_temp.expect('customer lookup finds the supplier-only counterparty, with its roles',
    exists (select 1 from public.party_lookup_others('customer', 'zq7 comp') x where x.partner_id = v_s1 and x.roles = array['supplier']
      and x.voen = '7700000001'));
  perform pg_temp.expect('by phone digits', exists (select 1 from public.party_lookup_others('customer', '777 00 01') x where x.partner_id = v_s1));
  perform pg_temp.expect('by VÖEN', exists (select 1 from public.party_lookup_others('customer', '7700000001') x where x.partner_id = v_s1));
  perform pg_temp.expect('a counterparty with the role is not listed',
    not exists (select 1 from public.party_lookup_others('customer', 'zq7 both')));
  perform pg_temp.expect('supplier lookup skips a counterparty that is a supplier', not exists (select 1 from public.party_lookup_others('supplier', 'zq7 comp')));
  perform pg_temp.expect('a merged counterparty is not listed', not exists (select 1 from public.party_lookup_others('customer', 'zq7 gone')));
  perform pg_temp.expect('one letter lists nothing', not exists (select 1 from public.party_lookup_others('customer', 'z')));
  perform pg_temp.expect('wildcards are plain text', not exists (select 1 from public.party_lookup_others('customer', 'zq7%comp')));
  perform pg_temp.expect('a wrong role is refused', pg_temp.err($q$select * from public.party_lookup_others('owner', 'zq7')$q$) like 'invalid_role%');
end $$;

-- 2. Permissions: a viewer sees nothing and cannot add the role; anon has no access.
do $$
begin
  perform pg_temp.expect('anon has no access',
    not has_function_privilege('anon', 'public.party_lookup_others(text, text, integer)', 'execute')
    and not has_function_privilege('anon', 'public.party_add_role(uuid, text)', 'execute')
    and has_function_privilege('authenticated', 'public.party_add_role(uuid, text)', 'execute')
    and not has_function_privilege('authenticated', 'public._party_role_permission(text)', 'execute'));
end $$;
select pg_temp.as_user('00000000-0000-0000-0d07-00000000000c');
do $$
begin
  perform pg_temp.expect('viewer: no other counterparties', not exists (select 1 from public.party_lookup_others('customer', 'zq7 comp')));
  perform pg_temp.expect('viewer: add role refused',
    pg_temp.err(format('select public.party_add_role(%L, %L)', (select id from s1), 'customer')) like 'forbidden%');
end $$;

-- 3. An editor with customer rights adds the customer role.
select pg_temp.as_user('00000000-0000-0000-0d07-00000000000e');
create temp table added as select public.party_add_role((select id from s1), 'customer') as customer_id;
select set_config('request.jwt.claims', '', true);
do $$
declare
  v_s1 uuid := (select id from s1);
  v_c uuid := (select customer_id from added);
  c public.customers;
  p public.partners;
begin
  select * into c from public.customers where id = v_c;
  select * into p from public.partners where id = v_s1;
  perform pg_temp.expect('customer record made from the counterparty', c.full_name = 'ZQ7 Compet' and c.company_name = 'ZQ7 Compet MMC'
    and c.voen = '7700000001' and c.phone = '+994 50 777 00 01' and c.entity_type = 'legal' and c.address = 'Bakı'
    and c.director_name = 'Rəşad' and c.default_price_tier = 'wholesale' and c.code like 'CUST-%');
  perform pg_temp.expect('same counterparty, both roles', p.customer_id = v_c and p.is_customer and p.supplier_id = '00000000-0000-0000-0d07-0000000000d1');
  perform pg_temp.expect('no second card', (select count(*) from public.partners where customer_id = v_c) = 1);
  perform pg_temp.expect('logged', exists (select 1 from public.party_migration_log l where l.step = 'PARTY-7' and l.row_id = v_s1
    and l.column_name = 'customer_id' and l.new_value = to_jsonb(v_c) and l.created_by = '00000000-0000-0000-0d07-00000000000e'));
  perform pg_temp.expect('second call returns the same record', public.party_add_role(v_s1, 'customer') = v_c);
  perform pg_temp.expect('no longer listed', not exists (select 1 from public.party_lookup_others('customer', 'zq7 comp')));
end $$;

-- 4. The supplier role the same way (service role), and refusals.
do $$
declare
  v_p uuid := (select id from public.partners where customer_id = (select customer_id from added));
  v_c2p uuid;
  v_s uuid;
begin
  -- A customer-only counterparty.
  insert into public.customers (id, full_name, phone, entity_type) values ('00000000-0000-0000-0d07-0000000000c4', 'ZQ7 Buyer', '0507770004', 'physical');
  select id into v_c2p from public.partners where customer_id = '00000000-0000-0000-0d07-0000000000c4';
  perform pg_temp.expect('supplier lookup finds the customer-only one', exists (select 1 from public.party_lookup_others('supplier', 'zq7 buy') x
    where x.partner_id = v_c2p and x.roles = array['customer']));
  v_s := public.party_add_role(v_c2p, 'supplier');
  perform pg_temp.expect('supplier record made and linked', exists (select 1 from public.suppliers s where s.id = v_s and s.full_name = 'ZQ7 Buyer'
    and s.phone = '0507770004' and s.code like 'SUP-%')
    and (select supplier_id from public.partners where id = v_c2p) = v_s
    and (select count(*) from public.partners where supplier_id = v_s) = 1);
  perform pg_temp.expect('a merged counterparty is refused',
    pg_temp.err(format('select public.party_add_role(%L, %L)', (select id from public.partners where supplier_id = '00000000-0000-0000-0d07-0000000000d3'), 'customer'))
      like 'partner_not_found%');
  perform pg_temp.expect('a wrong role is refused', pg_temp.err(format('select public.party_add_role(%L, %L)', v_p, 'owner')) like 'invalid_role%');
end $$;

select 'ALL CHECKS PASSED';
rollback;
