-- Checks supabase/migrations/20261231110000_party_identity_sync.sql (PARTY-4) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED. Runs in one transaction and
-- rolls it back. Other tests' rows may be in the database, so every check looks only at this test's rows.
--
-- Partners that kept old details (edits made with the triggers off, as before PARTY-4): a renamed customer,
-- a customer + supplier on one partner with two VÖENs (conflict), a customer that takes its phone from its
-- supplier, and a consignment shop's own party.

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0d04-00000000000b', 'party4-n@example.test', '{"full_name": "Party4 Nobody"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = null where id = '00000000-0000-0000-0d04-00000000000b';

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
create or replace function pg_temp.p(p_customer uuid) returns public.partners language sql as $$
  select * from public.partners where customer_id = p_customer;
$$;

-- C1: a customer, its partner from the trigger.
insert into public.customers (id, full_name, phone, voen, entity_type, director_name)
values ('00000000-0000-0000-0d04-0000000000c1', 'ZQ4 Old Name', '0501000001', '4400000001', 'legal', null);
-- C2 + S2 on one partner, two VÖENs.
insert into public.customers (id, full_name, voen, entity_type) values ('00000000-0000-0000-0d04-0000000000c2', 'ZQ4 Both', '4400000002', 'legal');
insert into public.suppliers (id, full_name, voen, entity_type) values ('00000000-0000-0000-0d04-0000000000d2', 'ZQ4 Both', '4400000099', 'legal');
delete from public.partners where supplier_id = '00000000-0000-0000-0d04-0000000000d2';
update public.partners set supplier_id = '00000000-0000-0000-0d04-0000000000d2', is_supplier = true
where customer_id = '00000000-0000-0000-0d04-0000000000c2';
-- C3 without a phone, its supplier S3 (same partner) with one.
insert into public.customers (id, full_name, entity_type) values ('00000000-0000-0000-0d04-0000000000c3', 'ZQ4 Fill', 'legal');
insert into public.suppliers (id, full_name, phone, entity_type) values ('00000000-0000-0000-0d04-0000000000d3', 'ZQ4 Fill', '0553000003', 'legal');
delete from public.partners where supplier_id = '00000000-0000-0000-0d04-0000000000d3';
update public.partners set supplier_id = '00000000-0000-0000-0d04-0000000000d3', is_supplier = true
where customer_id = '00000000-0000-0000-0d04-0000000000c3';
-- K1: a consignment shop with its own party (PARTY-3 trigger).
insert into public.consignment_partners (id, code, name, company_name, phone)
values ('00000000-0000-0000-0d04-0000000000b1', 'ZQ4-K1', 'ZQ4 Shop', 'ZQ4 Shop MMC', '0124000001');

-- Edits made before PARTY-4 (triggers off): the partners keep the old details.
set local session_replication_role = replica;
update public.customers set full_name = 'ZQ4 New Name', phone = '0501000009', director_name = 'Rəşad Əliyev',
  default_price_tier = 'wholesale', custom_fields = '{"region": "Gəncə"}' where id = '00000000-0000-0000-0d04-0000000000c1';
update public.consignment_partners set phone = '0124000009', company_name = 'ZQ4 Shop New MMC'
where id = '00000000-0000-0000-0d04-0000000000b1';
set local session_replication_role = origin;

create temp table k1 as select party_id from public.consignment_partners where id = '00000000-0000-0000-0d04-0000000000b1';

-- 1. Dry run: lists, changes nothing.
create temp table dry as select * from public.party_sync_identity();
do $$
declare
  v_c1 uuid := (pg_temp.p('00000000-0000-0000-0d04-0000000000c1')).id;
  v_c2 uuid := (pg_temp.p('00000000-0000-0000-0d04-0000000000c2')).id;
  v_c3 uuid := (pg_temp.p('00000000-0000-0000-0d04-0000000000c3')).id;
  v_k1 uuid := (select party_id from k1);
begin
  perform pg_temp.expect('dry: renamed customer', exists (select 1 from dry where partner_id = v_c1 and column_name = 'name'
    and old_value = '"ZQ4 Old Name"' and new_value = '"ZQ4 New Name"'));
  perform pg_temp.expect('dry: customer phone, director, tier, custom fields', (select count(*) from dry where partner_id = v_c1
    and column_name in ('phone', 'director_name', 'default_price_tier', 'custom_fields', 'full_name')) = 5);
  perform pg_temp.expect('dry: two VÖENs listed as a conflict', exists (select 1 from dry where partner_id = v_c2
    and action = 'conflict' and column_name = 'voen' and detail like '%4400000002%4400000099%'));
  perform pg_temp.expect('dry: phone from the supplier', exists (select 1 from dry where partner_id = v_c3
    and column_name = 'phone' and new_value = '"0553000003"'));
  perform pg_temp.expect('dry: shop party', (select count(*) from dry where partner_id = v_k1
    and column_name in ('phone', 'company_name', 'name')) = 3);
  perform pg_temp.expect('dry: nothing changed', (pg_temp.p('00000000-0000-0000-0d04-0000000000c1')).name = 'ZQ4 Old Name');
  perform pg_temp.expect('dry: no run id', not exists (select 1 from dry where run_id is not null));
end $$;

-- 2. Closed to clients; a signed-in non-admin is refused.
do $$
begin
  perform pg_temp.expect('functions closed to clients',
    not has_function_privilege('authenticated', 'public.party_sync_identity(boolean)', 'execute')
    and not has_function_privilege('anon', 'public.party_sync_identity(boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public.party_sync_identity_undo(uuid, boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public._party_apply_identity(uuid)', 'execute')
    and has_function_privilege('service_role', 'public.party_sync_identity(boolean)', 'execute'));
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0d04-00000000000b","role":"authenticated"}', true);
do $$
begin
  perform pg_temp.expect('non-admin refused', pg_temp.err('select * from public.party_sync_identity()') like 'forbidden%');
end $$;
select set_config('request.jwt.claims', '', true);

-- 3. Apply.
create temp table run1 as select * from public.party_sync_identity(true);
do $$
declare
  v_run uuid := (select run_id from run1 limit 1);
  c1 public.partners := pg_temp.p('00000000-0000-0000-0d04-0000000000c1');
  c2 public.partners := pg_temp.p('00000000-0000-0000-0d04-0000000000c2');
  c3 public.partners := pg_temp.p('00000000-0000-0000-0d04-0000000000c3');
  k public.partners;
begin
  select * into k from public.partners where id = (select party_id from k1);
  perform pg_temp.expect('apply: customer details copied', c1.name = 'ZQ4 New Name' and c1.full_name = 'ZQ4 New Name'
    and c1.phone = '0501000009' and c1.director_name = 'Rəşad Əliyev' and c1.default_price_tier = 'wholesale'
    and c1.custom_fields ->> 'region' = 'Gəncə' and c1.voen = '4400000001');
  perform pg_temp.expect('apply: conflicting VÖEN unchanged', c2.voen = '4400000002');
  perform pg_temp.expect('apply: phone from the supplier', c3.phone = '0553000003');
  perform pg_temp.expect('apply: shop party', k.phone = '0124000009' and k.company_name = 'ZQ4 Shop New MMC' and k.name = 'ZQ4 Shop New MMC');
  perform pg_temp.expect('apply: logged', (select count(*) from public.party_migration_log where run_id = v_run)
    = (select count(*) from run1 where action = 'update'));
  perform pg_temp.expect('second run: only the conflict left', not exists (select 1 from public.party_sync_identity() x
    where x.partner_id in (c1.id, c2.id, c3.id, k.id) and x.action <> 'conflict'));
end $$;

-- 4. Undo: one value changed since is kept.
update public.partners set director_name = 'Hand edit' where customer_id = '00000000-0000-0000-0d04-0000000000c1';
do $$
declare
  v_run uuid := (select run_id from run1 limit 1);
begin
  perform pg_temp.expect('undo dry: changes nothing', (select count(*) from public.party_sync_identity_undo(v_run)) > 0
    and (pg_temp.p('00000000-0000-0000-0d04-0000000000c1')).name = 'ZQ4 New Name');
  create temp table undo1 as select * from public.party_sync_identity_undo(v_run, true);
  perform pg_temp.expect('undo: changed value kept', exists (select 1 from undo1 where action = 'conflict' and column_name = 'director_name')
    and (pg_temp.p('00000000-0000-0000-0d04-0000000000c1')).director_name = 'Hand edit');
  perform pg_temp.expect('undo: old details back', (pg_temp.p('00000000-0000-0000-0d04-0000000000c1')).name = 'ZQ4 Old Name'
    and (pg_temp.p('00000000-0000-0000-0d04-0000000000c1')).phone = '0501000001'
    and (pg_temp.p('00000000-0000-0000-0d04-0000000000c3')).phone is null);
  perform pg_temp.expect('undo: only the kept row left', (select count(*) from public.party_migration_log
    where run_id = v_run and undone_at is null) = 1);
end $$;

-- 5. Triggers: an edit reaches the partner at once; a balance change does not touch it.
set local session_replication_role = replica;
update public.partners set updated_at = '2000-01-01' where customer_id = '00000000-0000-0000-0d04-0000000000c1';
set local session_replication_role = origin;
update public.customers set balance = balance + 10 where id = '00000000-0000-0000-0d04-0000000000c1';
do $$
begin
  perform pg_temp.expect('balance change: partner untouched', (pg_temp.p('00000000-0000-0000-0d04-0000000000c1')).updated_at = '2000-01-01');
end $$;
update public.customers set full_name = 'ZQ4 Live Name', voen = '4400000011' where id = '00000000-0000-0000-0d04-0000000000c1';
update public.suppliers set phone = '0553000033' where id = '00000000-0000-0000-0d04-0000000000d3';
update public.consignment_partners set phone = '0124000077' where id = '00000000-0000-0000-0d04-0000000000b1';
update public.suppliers set voen = '4400000088' where id = '00000000-0000-0000-0d04-0000000000d2';
do $$
begin
  perform pg_temp.expect('customer edit copied', (pg_temp.p('00000000-0000-0000-0d04-0000000000c1')).name = 'ZQ4 Live Name'
    and (pg_temp.p('00000000-0000-0000-0d04-0000000000c1')).voen = '4400000011');
  perform pg_temp.expect('supplier edit fills the customer''s empty phone',
    (pg_temp.p('00000000-0000-0000-0d04-0000000000c3')).phone = '0553000033');
  perform pg_temp.expect('shop edit copied', (select phone from public.partners where id = (select party_id from k1)) = '0124000077');
  perform pg_temp.expect('conflicting VÖEN still not overwritten', (pg_temp.p('00000000-0000-0000-0d04-0000000000c2')).voen = '4400000002');
end $$;

select 'ALL CHECKS PASSED';
rollback;
