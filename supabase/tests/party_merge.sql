-- Checks supabase/migrations/20261231120000_party_merge.sql (PARTY-5) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED. Runs in one transaction and
-- rolls it back. Other tests' rows may be in the database, so every check looks only at this test's rows.
--
-- ZQ5 Competo twice: the target (a customer, no VÖEN, a primary phone contact) and the source (a customer
-- with VÖEN and phone, a supplier, a sale, a primary phone contact, a founder transaction and a consignment
-- shop). Merged, then put back. A second source with an opening balance keeps its customer row.

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0d05-00000000000b', 'party5-n@example.test', '{"full_name": "Party5 Nobody"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = null where id = '00000000-0000-0000-0d05-00000000000b';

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
create or replace function pg_temp.pid(p_customer uuid) returns uuid language sql as $$
  select id from public.partners where customer_id = p_customer;
$$;

-- Target customer TC and source customer SC; the triggers make their partners PT and PS.
insert into public.customers (id, full_name, entity_type) values ('00000000-0000-0000-0d05-0000000000c1', 'ZQ5 Competo MMC', 'legal');
insert into public.customers (id, full_name, entity_type, voen, phone) values
  ('00000000-0000-0000-0d05-0000000000c2', 'ZQ5 COMPETO', 'legal', '5500000001', '0505550001');
update public.partners set id = '00000000-0000-0000-0d05-0000000000a1' where customer_id = '00000000-0000-0000-0d05-0000000000c1';
update public.partners set id = '00000000-0000-0000-0d05-0000000000a2' where customer_id = '00000000-0000-0000-0d05-0000000000c2';
-- The source is also a supplier (on the same partner).
insert into public.suppliers (id, full_name, entity_type) values ('00000000-0000-0000-0d05-0000000000d2', 'ZQ5 Competo', 'legal');
delete from public.partners where supplier_id = '00000000-0000-0000-0d05-0000000000d2';
update public.partners set supplier_id = '00000000-0000-0000-0d05-0000000000d2', is_supplier = true
where id = '00000000-0000-0000-0d05-0000000000a2';
-- Documents and links of the source.
insert into public.sales (id, customer_id, status, total_amount) values
  ('00000000-0000-0000-0d05-0000000000e1', '00000000-0000-0000-0d05-0000000000c2', 'draft', 10);
insert into public.party_contacts (id, partner_id, kind, value, is_primary) values
  ('00000000-0000-0000-0d05-0000000000f1', '00000000-0000-0000-0d05-0000000000a1', 'phone', '0125550000', true),
  ('00000000-0000-0000-0d05-0000000000f2', '00000000-0000-0000-0d05-0000000000a2', 'phone', '0505550001', true),
  ('00000000-0000-0000-0d05-0000000000f3', '00000000-0000-0000-0d05-0000000000a2', 'email', 'info@zq5.test', true);
insert into public.owner_transactions (id, doc_no, kind, owner_id, amount, doc_date) values
  ('00000000-0000-0000-0d05-0000000000b9', 'ZQ5-OWN-1', 'capital_register', '00000000-0000-0000-0d05-0000000000a2', 100, '2026-12-01');
insert into public.consignment_partners (id, code, name, customer_id) values
  ('00000000-0000-0000-0d05-0000000000b1', 'ZQ5-K1', 'ZQ5 Shop', '00000000-0000-0000-0d05-0000000000c2');

-- As after PARTY-4's one-off copy: every partner carries its customer's / supplier's current details.
do $$ begin perform public._party_apply_identity(id) from public.partners where id::text like '00000000-0000-0000-0d05-%'; end $$;

create temp table snap as
  select 'partners' t, id, to_jsonb(p.*) - 'updated_at' j from public.partners p where id::text like '00000000-0000-0000-0d05-%'
  union all select 'customers', id, to_jsonb(c.*) - 'balance' from public.customers c where id::text like '00000000-0000-0000-0d05-%'
  union all select 'sales', id, to_jsonb(s.*) - 'updated_at' from public.sales s where id::text like '00000000-0000-0000-0d05-%'
  union all select 'contacts', id, to_jsonb(c.*) - 'updated_at' from public.party_contacts c where id::text like '00000000-0000-0000-0d05-%'
  union all select 'owner', id, to_jsonb(o.*) from public.owner_transactions o where id::text like '00000000-0000-0000-0d05-%'
  union all select 'shops', id, to_jsonb(k.*) from public.consignment_partners k where id::text like '00000000-0000-0000-0d05-%';
create or replace function pg_temp.same_as_snap() returns boolean language sql as $$
  select not exists (
    (select t, id, j from snap)
    except
    (select 'partners', id, to_jsonb(p.*) - 'updated_at' from public.partners p where id::text like '00000000-0000-0000-0d05-%'
     union all select 'customers', id, to_jsonb(c.*) - 'balance' from public.customers c where id::text like '00000000-0000-0000-0d05-%'
     union all select 'sales', id, to_jsonb(s.*) - 'updated_at' from public.sales s where id::text like '00000000-0000-0000-0d05-%'
     union all select 'contacts', id, to_jsonb(c.*) - 'updated_at' from public.party_contacts c where id::text like '00000000-0000-0000-0d05-%'
     union all select 'owner', id, to_jsonb(o.*) from public.owner_transactions o where id::text like '00000000-0000-0000-0d05-%'
     union all select 'shops', id, to_jsonb(k.*) from public.consignment_partners k where id::text like '00000000-0000-0000-0d05-%'));
$$;

-- 1. Refusals; closed to clients.
do $$
begin
  perform pg_temp.expect('same partner refused', pg_temp.err($q$select * from public.merge_parties(
    '00000000-0000-0000-0d05-0000000000a1', '00000000-0000-0000-0d05-0000000000a1')$q$) like 'same_partner%');
  perform pg_temp.expect('unknown source refused', pg_temp.err($q$select * from public.merge_parties(
    '00000000-0000-0000-0d05-0000000000ff', '00000000-0000-0000-0d05-0000000000a1')$q$) like 'source_not_found%');
  perform pg_temp.expect('closed to clients',
    not has_function_privilege('authenticated', 'public.merge_parties(uuid, uuid, boolean)', 'execute')
    and not has_function_privilege('anon', 'public.merge_parties(uuid, uuid, boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public.unmerge_parties(uuid, boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public.party_merge_runs(integer)', 'execute')
    and not has_function_privilege('authenticated', 'public._party_move_refs(text, uuid, uuid, uuid, boolean)', 'execute')
    and has_function_privilege('service_role', 'public.merge_parties(uuid, uuid, boolean)', 'execute'));
end $$;
do $$ begin perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0d05-00000000000b","role":"authenticated"}', true); end $$;
do $$
begin
  perform pg_temp.expect('non-admin refused', pg_temp.err($q$select * from public.merge_parties(
    '00000000-0000-0000-0d05-0000000000a2', '00000000-0000-0000-0d05-0000000000a1')$q$) like 'forbidden%');
end $$;
do $$ begin perform set_config('request.jwt.claims', '', true); end $$;

-- 2. Preview: lists, changes nothing.
create temp table dry as select * from public.merge_parties('00000000-0000-0000-0d05-0000000000a2', '00000000-0000-0000-0d05-0000000000a1');
do $$
begin
  perform pg_temp.expect('dry: sale moves to the target customer', exists (select 1 from dry
    where step = 'customers' and action = 'move' and table_name = 'sales' and column_name = 'customer_id' and rows = 1));
  perform pg_temp.expect('dry: shop moves to the target customer', exists (select 1 from dry
    where step = 'customers' and table_name = 'consignment_partners' and column_name = 'customer_id'));
  perform pg_temp.expect('dry: source customer removed', exists (select 1 from dry where step = 'customers' and action = 'remove_row'));
  perform pg_temp.expect('dry: supplier relinked', exists (select 1 from dry where step = 'suppliers' and action = 'relink'));
  perform pg_temp.expect('dry: partner references', (select count(*) from dry where step = 'partners' and table_name in
    ('sales', 'party_contacts', 'owner_transactions', 'consignment_partners')) = 4);
  perform pg_temp.expect('dry: VÖEN and phone filled', (select count(*) from dry where action = 'fill' and column_name in ('voen', 'phone')) = 2);
  perform pg_temp.expect('dry: roles added', exists (select 1 from dry where action = 'add_role' and column_name = 'is_owner'));
  perform pg_temp.expect('dry: nothing changed', pg_temp.same_as_snap());
  perform pg_temp.expect('dry: no run id', not exists (select 1 from dry where run_id is not null));
end $$;

-- 3. Merge.
create temp table run1 as select * from public.merge_parties('00000000-0000-0000-0d05-0000000000a2', '00000000-0000-0000-0d05-0000000000a1', true);
do $$
declare
  t public.partners;
  s public.partners;
begin
  select * into t from public.partners where id = '00000000-0000-0000-0d05-0000000000a1';
  select * into s from public.partners where id = '00000000-0000-0000-0d05-0000000000a2';
  perform pg_temp.expect('sale on the target', (select customer_id = '00000000-0000-0000-0d05-0000000000c1'
    and partner_id = '00000000-0000-0000-0d05-0000000000a1' from public.sales where id = '00000000-0000-0000-0d05-0000000000e1'));
  perform pg_temp.expect('source customer removed', not exists (select 1 from public.customers where id = '00000000-0000-0000-0d05-0000000000c2'));
  perform pg_temp.expect('source retired', s.is_deleted and s.merged_into_id = t.id and s.customer_id is null and s.supplier_id is null);
  perform pg_temp.expect('target got the supplier', t.supplier_id = '00000000-0000-0000-0d05-0000000000d2' and t.is_supplier);
  perform pg_temp.expect('target kept its name, filled VÖEN and phone', t.name = 'ZQ5 Competo MMC' and t.voen = '5500000001'
    and t.phone = '0505550001');
  perform pg_temp.expect('target is an owner now', t.is_owner and (select owner_id from public.owner_transactions
    where id = '00000000-0000-0000-0d05-0000000000b9') = t.id);
  perform pg_temp.expect('contacts moved, one primary phone', (select count(*) from public.party_contacts where partner_id = t.id) = 3
    and (select count(*) from public.party_contacts where partner_id = t.id and kind = 'phone' and is_primary) = 1
    and (select is_primary from public.party_contacts where id = '00000000-0000-0000-0d05-0000000000f3'));
  perform pg_temp.expect('shop on the target', (select customer_id = '00000000-0000-0000-0d05-0000000000c1' and party_id = t.id
    from public.consignment_partners where id = '00000000-0000-0000-0d05-0000000000b1'));
  perform pg_temp.expect('run listed', (select source_id = s.id and target_id = t.id and undone = 0 and changes > 5
    from public.party_merge_runs() where run_id = (select run_id from run1 limit 1)));
end $$;

-- 4. Undo: preview, then for real. Everything comes back.
do $$
declare
  v_run uuid := (select run_id from run1 limit 1);
begin
  perform pg_temp.expect('undo dry: lists', (select count(*) from public.unmerge_parties(v_run)) > 5);
  perform pg_temp.expect('undo dry: nothing changed', not exists (select 1 from public.customers where id = '00000000-0000-0000-0d05-0000000000c2'));
  perform pg_temp.expect('undo: no conflict', not exists (select 1 from public.unmerge_parties(v_run, true) where action = 'conflict'));
  perform pg_temp.expect('undo: all back as before', pg_temp.same_as_snap());
  perform pg_temp.expect('undo: run marked', (select undone = changes from public.party_merge_runs() where run_id = v_run));
end $$;

-- 5. Merge again; a payment-like change after the merge stays (conflict), the rest comes back.
create temp table run2 as select * from public.merge_parties('00000000-0000-0000-0d05-0000000000a2', '00000000-0000-0000-0d05-0000000000a1', true);
insert into public.partners (id, name, entity_type) values ('00000000-0000-0000-0d05-0000000000a9', 'ZQ5 Someone', 'physical');
update public.owner_transactions set owner_id = '00000000-0000-0000-0d05-0000000000a9' where id = '00000000-0000-0000-0d05-0000000000b9';
do $$
declare
  v_run uuid := (select run_id from run2 limit 1);
begin
  perform pg_temp.expect('undo 2: changed row is a conflict', exists (select 1 from public.unmerge_parties(v_run, true)
    where action = 'conflict' and table_name = 'owner_transactions'));
  perform pg_temp.expect('undo 2: changed row kept', (select owner_id from public.owner_transactions
    where id = '00000000-0000-0000-0d05-0000000000b9') = '00000000-0000-0000-0d05-0000000000a9');
  perform pg_temp.expect('undo 2: the rest back', exists (select 1 from public.customers where id = '00000000-0000-0000-0d05-0000000000c2')
    and (select is_deleted from public.partners where id = '00000000-0000-0000-0d05-0000000000a2') = false);
end $$;

-- 6. A source customer with an opening balance keeps its (emptied) row.
insert into public.customers (id, full_name, entity_type, opening_balance) values
  ('00000000-0000-0000-0d05-0000000000c3', 'ZQ5 Competo Köhnə', 'legal', 100);
insert into public.sales (id, customer_id, status, total_amount) values
  ('00000000-0000-0000-0d05-0000000000e3', '00000000-0000-0000-0d05-0000000000c3', 'draft', 5);
do $$
begin
  perform pg_temp.expect('opening balance: row kept', exists (select 1 from public.merge_parties(
    pg_temp.pid('00000000-0000-0000-0d05-0000000000c3'), '00000000-0000-0000-0d05-0000000000a1', true)
    where action = 'keep_row' and detail like 'opening_balance%'));
  perform pg_temp.expect('opening balance: customer still there, its sale moved',
    exists (select 1 from public.customers where id = '00000000-0000-0000-0d05-0000000000c3')
    and (select customer_id from public.sales where id = '00000000-0000-0000-0d05-0000000000e3') = '00000000-0000-0000-0d05-0000000000c1');
end $$;

select 'ALL CHECKS PASSED';
rollback;
