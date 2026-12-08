-- Checks supabase/migrations/20261231100000_party_link_roles.sql (PARTY-3) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED. Runs in one transaction and
-- rolls it back. Other tests' rows may be in the database, so every check looks only at this test's rows.
--
-- Rows as they are before PARTY-3 (written with triggers off): a customer whose partner was lost, one whose
-- partner was merged away, a supplier without a partner, a partner missing its is_customer flag, a founder,
-- and three consignment shops (one with a settlement customer, one with a supplier's VÖEN, one unknown).

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0d03-00000000000a', 'party3-a@example.test', '{"full_name": "Party3 Admin"}'),
  ('00000000-0000-0000-0d03-00000000000b', 'party3-n@example.test', '{"full_name": "Party3 Nobody"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1)
where id = '00000000-0000-0000-0d03-00000000000a';
update public.profiles set is_active = true, role_id = null where id = '00000000-0000-0000-0d03-00000000000b';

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
create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
grant execute on function pg_temp.expect(text, boolean) to authenticated;
grant execute on function pg_temp.err(text) to authenticated;
-- This test's rows: ids 0d03-…
create or replace function pg_temp.mine(p uuid) returns boolean language sql as $$
  select p::text like '00000000-0000-0000-0d03-%';
$$;

-- With a customer whose partner is fine: its partner comes from the trigger.
insert into public.customers (id, full_name, voen) values ('00000000-0000-0000-0d03-0000000000c1', 'ZQ3 Mebel', '3300000001');
update public.partners set id = '00000000-0000-0000-0d03-0000000000a1' where customer_id = '00000000-0000-0000-0d03-0000000000c1';
-- A supplier with a VÖEN, its partner from the trigger.
insert into public.suppliers (id, full_name, voen) values ('00000000-0000-0000-0d03-0000000000d1', 'ZQ3 Taxta', '33-0000-0002');
update public.partners set id = '00000000-0000-0000-0d03-0000000000a2' where supplier_id = '00000000-0000-0000-0d03-0000000000d1';

set local session_replication_role = replica;
-- No partner at all (as before the triggers existed).
insert into public.customers (id, full_name, phone) values ('00000000-0000-0000-0d03-0000000000c2', 'ZQ3 Lost', '0501112233');
insert into public.suppliers (id, full_name, company_name) values ('00000000-0000-0000-0d03-0000000000d2', 'ZQ3 Daşıma MMC', 'ZQ3 Daşıma MMC');
-- A partner merged away: listed, not changed.
insert into public.customers (id, full_name) values ('00000000-0000-0000-0d03-0000000000c3', 'ZQ3 Merged');
insert into public.partners (id, name, customer_id, is_customer, is_deleted, deleted_at, merged_into_id) values
  ('00000000-0000-0000-0d03-0000000000a3', 'ZQ3 Merged', '00000000-0000-0000-0d03-0000000000c3', true, true, now(),
   '00000000-0000-0000-0d03-0000000000a1');
-- The link without the flag.
insert into public.customers (id, full_name) values ('00000000-0000-0000-0d03-0000000000c4', 'ZQ3 NoFlag');
insert into public.partners (id, name, customer_id, is_customer) values
  ('00000000-0000-0000-0d03-0000000000a4', 'ZQ3 NoFlag', '00000000-0000-0000-0d03-0000000000c4', false);
-- A founder.
insert into public.partners (id, name, entity_type) values ('00000000-0000-0000-0d03-0000000000a5', 'ZQ3 Founder', 'physical');
insert into public.owner_transactions (doc_no, kind, owner_id, amount, doc_date)
values ('ZQ3-OWN-1', 'capital_register', '00000000-0000-0000-0d03-0000000000a5', 100, '2026-12-01');
-- Consignment shops.
insert into public.consignment_partners (id, code, name, company_name, customer_id, voen) values
  ('00000000-0000-0000-0d03-0000000000b1', 'ZQ3-K1', 'ZQ3 Shop One', null, '00000000-0000-0000-0d03-0000000000c1', null),
  ('00000000-0000-0000-0d03-0000000000b2', 'ZQ3-K2', 'ZQ3 Shop Two', 'ZQ3 Taxta MMC', null, '3300000002'),
  ('00000000-0000-0000-0d03-0000000000b3', 'ZQ3-K3', 'ZQ3 Shop Three', null, null, null);
set local session_replication_role = origin;

create temp table before_partners as select * from public.partners;

-- 1. Dry run: lists, changes nothing.
create temp table dry as select * from public.party_link_roles();
do $$
begin
  perform pg_temp.expect('dry: create for the customer without a partner', exists (select 1 from dry
    where action = 'create_partner' and table_name = 'customers' and row_id = '00000000-0000-0000-0d03-0000000000c2' and partner_id is null));
  perform pg_temp.expect('dry: create for the supplier without a partner', exists (select 1 from dry
    where action = 'create_partner' and table_name = 'suppliers' and row_id = '00000000-0000-0000-0d03-0000000000d2'));
  perform pg_temp.expect('dry: merged-away partner listed', exists (select 1 from dry
    where action = 'skip_deleted_partner' and row_id = '00000000-0000-0000-0d03-0000000000c3'
      and partner_id = '00000000-0000-0000-0d03-0000000000a1'));
  perform pg_temp.expect('dry: missing customer flag', exists (select 1 from dry
    where action = 'set_customer' and row_id = '00000000-0000-0000-0d03-0000000000a4'));
  perform pg_temp.expect('dry: founder', exists (select 1 from dry
    where action = 'set_owner' and row_id = '00000000-0000-0000-0d03-0000000000a5'));
  perform pg_temp.expect('dry: shop by its customer', exists (select 1 from dry
    where action = 'link_consignee_customer' and row_id = '00000000-0000-0000-0d03-0000000000b1'
      and partner_id = '00000000-0000-0000-0d03-0000000000a1'));
  perform pg_temp.expect('dry: shop by VÖEN', exists (select 1 from dry
    where action = 'link_consignee_voen' and row_id = '00000000-0000-0000-0d03-0000000000b2'
      and partner_id = '00000000-0000-0000-0d03-0000000000a2'));
  perform pg_temp.expect('dry: new party for the unknown shop', exists (select 1 from dry
    where action = 'create_partner' and table_name = 'consignment_partners' and row_id = '00000000-0000-0000-0d03-0000000000b3'));
  perform pg_temp.expect('dry: no run id', not exists (select 1 from dry where run_id is not null));
  perform pg_temp.expect('dry: partners unchanged', (select count(*) from public.partners) = (select count(*) from before_partners)
    and not exists (select 1 from public.partners p join before_partners b using (id) where to_jsonb(p) <> to_jsonb(b)));
  perform pg_temp.expect('dry: shops unlinked', not exists (select 1 from public.consignment_partners
    where pg_temp.mine(id) and party_id is not null));
end $$;

-- 2. Not for a signed-in user who is not an admin; closed to clients.
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0d03-00000000000b');
do $$
begin
  perform pg_temp.expect('non-admin: no execute', pg_temp.err('select * from public.party_link_roles(true)') like '%permission denied%');
end $$;
reset role;
do $$
begin
  perform pg_temp.expect('functions closed to clients',
    not has_function_privilege('authenticated', 'public.party_link_roles(boolean)', 'execute')
    and not has_function_privilege('anon', 'public.party_link_roles(boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public.party_link_roles_undo(uuid, boolean)', 'execute')
    and has_function_privilege('service_role', 'public.party_link_roles(boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public._party_create_consignee(text, text, text, text, text)', 'execute'));
end $$;
-- A signed-in non-admin calling through a definer path is refused by the function itself.
select pg_temp.as_user('00000000-0000-0000-0d03-00000000000b');
do $$
begin
  perform pg_temp.expect('non-admin refused inside', pg_temp.err('select * from public.party_link_roles()') like 'forbidden%');
end $$;
select set_config('request.jwt.claims', '', true);

-- 3. Apply, as the SQL editor does (no signed-in user).
create temp table run1 as select * from public.party_link_roles(true);
do $$
declare
  v_run uuid := (select run_id from run1 limit 1);
  v_p uuid;
begin
  perform pg_temp.expect('one run id on every row', v_run is not null and (select count(distinct run_id) from run1) = 1);
  v_p := (select partner_id from run1 where table_name = 'customers' and row_id = '00000000-0000-0000-0d03-0000000000c2');
  perform pg_temp.expect('customer partner made', (select is_customer and not is_supplier and customer_id = '00000000-0000-0000-0d03-0000000000c2'
    and name = 'ZQ3 Lost' and phone = '0501112233' from public.partners where id = v_p));
  perform pg_temp.expect('supplier partner made', (select is_supplier and name = 'ZQ3 Daşıma MMC' from public.partners
    where supplier_id = '00000000-0000-0000-0d03-0000000000d2' and is_deleted is not true));
  perform pg_temp.expect('merged-away partner untouched', (select is_deleted from public.partners
    where id = '00000000-0000-0000-0d03-0000000000a3')
    and not exists (select 1 from public.partners where customer_id = '00000000-0000-0000-0d03-0000000000c3'
                    and id <> '00000000-0000-0000-0d03-0000000000a3'));
  perform pg_temp.expect('flag set', (select is_customer from public.partners where id = '00000000-0000-0000-0d03-0000000000a4'));
  perform pg_temp.expect('owner set', (select is_owner from public.partners where id = '00000000-0000-0000-0d03-0000000000a5'));
  perform pg_temp.expect('shop 1 linked to its customer''s partner', (select party_id from public.consignment_partners
    where id = '00000000-0000-0000-0d03-0000000000b1') = '00000000-0000-0000-0d03-0000000000a1');
  perform pg_temp.expect('shop 2 linked by VÖEN', (select party_id from public.consignment_partners
    where id = '00000000-0000-0000-0d03-0000000000b2') = '00000000-0000-0000-0d03-0000000000a2');
  perform pg_temp.expect('consignee role set', (select bool_and(is_consignee) from public.partners
    where id in ('00000000-0000-0000-0d03-0000000000a1', '00000000-0000-0000-0d03-0000000000a2')));
  v_p := (select party_id from public.consignment_partners where id = '00000000-0000-0000-0d03-0000000000b3');
  perform pg_temp.expect('shop 3 got a new party', (select is_consignee and not is_customer and name = 'ZQ3 Shop Three'
    from public.partners where id = v_p));
  perform pg_temp.expect('every change logged', (select count(*) from public.party_migration_log where run_id = v_run)
    >= (select count(*) from run1 where action <> 'skip_deleted_partner'));
  perform pg_temp.expect('shop link logged', exists (select 1 from public.party_migration_log where run_id = v_run
    and table_name = 'consignment_partners' and row_id = '00000000-0000-0000-0d03-0000000000b1' and column_name = 'party_id'
    and old_value = 'null'::jsonb));
end $$;

-- 4. A second run has nothing left for these rows (only the merged-away one is listed again).
do $$
begin
  perform pg_temp.expect('second run: nothing left', not exists (select 1 from public.party_link_roles()
    where pg_temp.mine(row_id) and action <> 'skip_deleted_partner'));
end $$;

-- 5. Undo: a dry run first, then for real. One value changed since (conflict), one partner now used (kept).
update public.partners set is_owner = false where id = '00000000-0000-0000-0d03-0000000000a5';
insert into public.party_contacts (partner_id, kind, value)
select partner_id, 'phone', '0509990000' from run1 where table_name = 'suppliers' and row_id = '00000000-0000-0000-0d03-0000000000d2';
create temp table before_undo as select * from public.partners;

do $$
declare
  v_run uuid := (select run_id from run1 limit 1);
begin
  create temp table undo_dry as select * from public.party_link_roles_undo(v_run);
  perform pg_temp.expect('undo dry: changes nothing', (select count(*) from public.partners) = (select count(*) from before_undo)
    and (select party_id from public.consignment_partners where id = '00000000-0000-0000-0d03-0000000000b1') is not null);
  perform pg_temp.expect('undo dry: would delete the shop''s new party', exists (select 1 from undo_dry
    where action = 'delete_partner' and row_id = (select party_id from public.consignment_partners
                                                  where id = '00000000-0000-0000-0d03-0000000000b3')));

  create temp table undo1 as select * from public.party_link_roles_undo(v_run, true);
  perform pg_temp.expect('undo: changed value kept as conflict', exists (select 1 from undo1
    where action = 'conflict' and row_id = '00000000-0000-0000-0d03-0000000000a5' and column_name = 'is_owner'));
  perform pg_temp.expect('undo: used partner kept', exists (select 1 from undo1
    where action = 'kept_referenced' and row_id = (select partner_id from run1 where row_id = '00000000-0000-0000-0d03-0000000000d2')));
  perform pg_temp.expect('undo: customer partner deleted', not exists (select 1 from public.partners
    where customer_id = '00000000-0000-0000-0d03-0000000000c2'));
  perform pg_temp.expect('undo: flag back', (select is_customer from public.partners where id = '00000000-0000-0000-0d03-0000000000a4') = false);
  perform pg_temp.expect('undo: shops unlinked', not exists (select 1 from public.consignment_partners
    where pg_temp.mine(id) and party_id is not null));
  perform pg_temp.expect('undo: consignee roles back', (select bool_and(not is_consignee) from public.partners
    where id in ('00000000-0000-0000-0d03-0000000000a1', '00000000-0000-0000-0d03-0000000000a2')));
  perform pg_temp.expect('undo: shop 3 party deleted', not exists (select 1 from public.partners where name = 'ZQ3 Shop Three'));
  perform pg_temp.expect('undo: done rows marked, kept ones not', (select count(*) from public.party_migration_log
    where run_id = v_run and undone_at is null) = 2);
  perform pg_temp.expect('undo again: only the two kept rows', (select count(*) from public.party_link_roles_undo(v_run)) = 2);
end $$;

-- 6. Triggers keep new rows linked.
insert into public.consignment_partners (id, code, name, customer_id) values
  ('00000000-0000-0000-0d03-0000000000b4', 'ZQ3-K4', 'ZQ3 Shop Four', '00000000-0000-0000-0d03-0000000000c1');
insert into public.consignment_partners (id, code, name, company_name) values
  ('00000000-0000-0000-0d03-0000000000b5', 'ZQ3-K5', 'ZQ3 Shop Five', 'ZQ3 Beşinci MMC');
do $$
declare
  v_p uuid;
begin
  perform pg_temp.expect('new shop: its customer''s partner', (select party_id from public.consignment_partners
    where id = '00000000-0000-0000-0d03-0000000000b4') = '00000000-0000-0000-0d03-0000000000a1');
  perform pg_temp.expect('new shop: consignee role', (select is_consignee from public.partners
    where id = '00000000-0000-0000-0d03-0000000000a1'));
  v_p := (select party_id from public.consignment_partners where id = '00000000-0000-0000-0d03-0000000000b5');
  perform pg_temp.expect('unknown new shop: its own party', (select is_consignee and name = 'ZQ3 Beşinci MMC'
    from public.partners where id = v_p));
  update public.consignment_partners set customer_id = '00000000-0000-0000-0d03-0000000000c4'
  where id = '00000000-0000-0000-0d03-0000000000b5';
  perform pg_temp.expect('new settlement customer: its partner', (select party_id from public.consignment_partners
    where id = '00000000-0000-0000-0d03-0000000000b5') = '00000000-0000-0000-0d03-0000000000a4');

  insert into public.owner_transactions (doc_no, kind, owner_id, amount, doc_date)
  values ('ZQ3-OWN-2', 'capital_register', '00000000-0000-0000-0d03-0000000000a2', 50, '2026-12-02');
  perform pg_temp.expect('founder transaction: owner role', (select is_owner from public.partners
    where id = '00000000-0000-0000-0d03-0000000000a2'));
end $$;

select 'ALL CHECKS PASSED';
rollback;
