-- Checks supabase/migrations/20261231150000_party_documents.sql (PARTY-9) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED. Runs in one transaction and
-- rolls it back. Other tests' rows may be in the database, so every check looks only at this test's rows.
--
-- ZQ9 customers c1, c2 and suppliers d1, d2 (each with its own partner), a shop k1 that settles through c1.
-- One document of each kind.

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0d09-00000000000b', 'party9-n@example.test', '{"full_name": "Party9 Nobody"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = null where id = '00000000-0000-0000-0d09-00000000000b';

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
-- Test ids: 'c1' -> 00000000-0000-0000-0d09-0000000000c1.
create or replace function pg_temp.i(p text) returns uuid language sql immutable as $$
  select ('00000000-0000-0000-0d09-0000000000' || p)::uuid;
$$;
create or replace function pg_temp.cust(p text) returns uuid language sql as $$
  select id from public.partners where customer_id = pg_temp.i(p);
$$;
create or replace function pg_temp.supp(p text) returns uuid language sql as $$
  select id from public.partners where supplier_id = pg_temp.i(p);
$$;
-- One document's counterparty columns.
create or replace function pg_temp.doc(p_tbl text, p_id text, p_col text) returns uuid language plpgsql as $$
declare v uuid;
begin
  execute format('select %I from public.%I where id = $1', p_col, p_tbl) into v using pg_temp.i(p_id);
  return v;
end $$;

insert into public.customers (id, full_name, entity_type, voen) values
  (pg_temp.i('c1'), 'ZQ9 Customer One', 'legal', '9900000001'), (pg_temp.i('c2'), 'ZQ9 Customer Two', 'legal', '9900000002');
insert into public.suppliers (id, full_name, entity_type, voen) values
  (pg_temp.i('d1'), 'ZQ9 Supplier One', 'legal', '9900000003'), (pg_temp.i('d2'), 'ZQ9 Supplier Two', 'legal', '9900000004');
insert into public.consignment_partners (id, code, name, customer_id) values (pg_temp.i('b1'), 'ZQ9-K1', 'ZQ9 Shop', pg_temp.i('c1'));

-- 1. New documents are filled.
insert into public.expenses (id, code, category, amount, supplier_id) values (pg_temp.i('e1'), 'ZQ9-E1', 'ZQ9', 10, pg_temp.i('d1'));
insert into public.expenses (id, code, category, amount) values (pg_temp.i('e2'), 'ZQ9-E2', 'ZQ9', 10);
insert into public.import_shipments (id, supplier_id, carrier_id) values (pg_temp.i('a1'), pg_temp.i('d1'), pg_temp.i('d2'));
insert into public.production_orders (id, project_name, customer_id, supplier_id, subcontractor_id)
values (pg_temp.i('f1'), 'ZQ9', pg_temp.i('c1'), pg_temp.i('d1'), pg_temp.i('d2'));
insert into public.deals (id, title, client_id) values (pg_temp.i('f2'), 'ZQ9', pg_temp.i('c1'));
insert into public.contracts (id, contract_number, party_id, type, title) values
  (pg_temp.i('f3'), 'ZQ9-C1', pg_temp.i('c1'), 'sale', 'ZQ9'), (pg_temp.i('f4'), 'ZQ9-C2', pg_temp.i('d1'), 'purchase', 'ZQ9');
insert into public.consignments (id, code, customer_id) values (pg_temp.i('f5'), 'ZQ9-CN1', pg_temp.i('c1'));
insert into public.consignment_dispatches (id, dispatch_no, partner_id) values (pg_temp.i('f6'), 'ZQ9-D1', pg_temp.i('b1'));

do $$
begin
  perform pg_temp.expect('setup: four cards', (select count(*) from public.partners where customer_id in (pg_temp.i('c1'), pg_temp.i('c2'))
    or supplier_id in (pg_temp.i('d1'), pg_temp.i('d2'))) = 4);
  perform pg_temp.expect('expense', pg_temp.doc('expenses', 'e1', 'party_id') = pg_temp.supp('d1'));
  perform pg_temp.expect('expense without a supplier: empty', pg_temp.doc('expenses', 'e2', 'party_id') is null);
  perform pg_temp.expect('shipment: supplier', pg_temp.doc('import_shipments', 'a1', 'party_id') = pg_temp.supp('d1'));
  perform pg_temp.expect('shipment: carrier', pg_temp.doc('import_shipments', 'a1', 'carrier_party_id') = pg_temp.supp('d2'));
  perform pg_temp.expect('order: customer', pg_temp.doc('production_orders', 'f1', 'customer_party_id') = pg_temp.cust('c1'));
  perform pg_temp.expect('order: supplier', pg_temp.doc('production_orders', 'f1', 'supplier_party_id') = pg_temp.supp('d1'));
  perform pg_temp.expect('order: subcontractor', pg_temp.doc('production_orders', 'f1', 'subcontractor_party_id') = pg_temp.supp('d2'));
  perform pg_temp.expect('deal', pg_temp.doc('deals', 'f2', 'party_id') = pg_temp.cust('c1'));
  perform pg_temp.expect('sale contract', pg_temp.doc('contracts', 'f3', 'counterparty_id') = pg_temp.cust('c1'));
  perform pg_temp.expect('purchase contract', pg_temp.doc('contracts', 'f4', 'counterparty_id') = pg_temp.supp('d1'));
  perform pg_temp.expect('consignment', pg_temp.doc('consignments', 'f5', 'party_id') = pg_temp.cust('c1'));
  perform pg_temp.expect('dispatch: the shop''s card', pg_temp.doc('consignment_dispatches', 'f6', 'party_id') = pg_temp.cust('c1'));
  -- Every column of the list exists, with its trigger.
  perform pg_temp.expect('a trigger per column', not exists (select 1 from public._party_document_columns() d
    where not exists (select 1 from pg_trigger t where t.tgrelid = to_regclass('public.' || d.tbl) and t.tgname = 'trg_party_document_' || d.dst)));
  perform pg_temp.expect('18 columns', (select count(*) from public._party_document_columns()) = 18);
end $$;

-- 2. Edits: another supplier, none; an unrelated edit leaves the column alone.
update public.expenses set supplier_id = pg_temp.i('d2') where id = pg_temp.i('e1');
do $$ begin perform pg_temp.expect('supplier changed', pg_temp.doc('expenses', 'e1', 'party_id') = pg_temp.supp('d2')); end $$;
update public.expenses set supplier_id = null where id = pg_temp.i('e1');
do $$ begin perform pg_temp.expect('supplier removed', pg_temp.doc('expenses', 'e1', 'party_id') is null); end $$;
update public.expenses set supplier_id = pg_temp.i('d1') where id = pg_temp.i('e1');
update public.expenses set party_id = pg_temp.supp('d2') where id = pg_temp.i('e1');
update public.expenses set supplier_id = supplier_id, notes = 'x' where id = pg_temp.i('e1');
do $$ begin perform pg_temp.expect('same supplier saved again', pg_temp.doc('expenses', 'e1', 'party_id') = pg_temp.supp('d2')); end $$;

-- 3. The shop moves to another card and back: its documents follow.
update public.consignment_partners set party_id = pg_temp.cust('c2') where id = pg_temp.i('b1');
do $$ begin perform pg_temp.expect('dispatch follows the shop', pg_temp.doc('consignment_dispatches', 'f6', 'party_id') = pg_temp.cust('c2')); end $$;
update public.consignment_partners set party_id = pg_temp.cust('c1') where id = pg_temp.i('b1');

-- 4. Backfill: e1 points at the wrong card (2), the deal is empty, e3's supplier has no card.
update public.deals set party_id = null where id = pg_temp.i('f2');
insert into public.suppliers (id, full_name, entity_type) values (pg_temp.i('d3'), 'ZQ9 No Card', 'legal');
delete from public.partners where supplier_id = pg_temp.i('d3');
insert into public.expenses (id, code, category, amount, supplier_id) values (pg_temp.i('e3'), 'ZQ9-E3', 'ZQ9', 10, pg_temp.i('d3'));

create temp table dry as select * from public.party_fill_documents();
do $$
begin
  perform pg_temp.expect('dry: lists', exists (select 1 from dry where table_name = 'deals' and action = 'fill')
    and exists (select 1 from dry where table_name = 'expenses' and action = 'correct')
    and exists (select 1 from dry where table_name = 'expenses' and action = 'unresolved'));
  perform pg_temp.expect('dry: no run id', not exists (select 1 from dry where run_id is not null));
  perform pg_temp.expect('dry: nothing changed', pg_temp.doc('deals', 'f2', 'party_id') is null
    and pg_temp.doc('expenses', 'e1', 'party_id') = pg_temp.supp('d2'));
end $$;

create temp table run as select * from public.party_fill_documents(true);
do $$
begin
  perform pg_temp.expect('run: same as the dry run', not exists (
    select table_name, column_name, action, n from dry except select table_name, column_name, action, n from run));
  perform pg_temp.expect('run: filled', pg_temp.doc('deals', 'f2', 'party_id') = pg_temp.cust('c1'));
  perform pg_temp.expect('run: corrected', pg_temp.doc('expenses', 'e1', 'party_id') = pg_temp.supp('d1'));
  perform pg_temp.expect('run: no card, left empty', pg_temp.doc('expenses', 'e3', 'party_id') is null);
  perform pg_temp.expect('run: logged', (select count(*) from public.party_migration_log m where m.run_id = (select run_id from run limit 1)
    and m.step = 'PARTY-9' and m.row_id in (pg_temp.i('f2'), pg_temp.i('e1'))) = 2);
  perform pg_temp.expect('second run: nothing left', not exists (select 1 from public.party_fill_documents() where action in ('fill', 'correct')));
end $$;

-- 5. Undo: the deal changed since is kept, the expense goes back.
update public.deals set party_id = pg_temp.cust('c2') where id = pg_temp.i('f2');
do $$
declare
  v_run uuid := (select run_id from run limit 1);
begin
  perform pg_temp.expect('undo dry', exists (select 1 from public.party_fill_documents_undo(v_run) where table_name = 'expenses' and action = 'restore'));
  perform pg_temp.expect('undo dry: nothing changed', pg_temp.doc('expenses', 'e1', 'party_id') = pg_temp.supp('d1'));
  perform pg_temp.expect('undo: changed since is a conflict', exists (select 1 from public.party_fill_documents_undo(v_run, true)
    where table_name = 'deals' and action = 'conflict'));
  perform pg_temp.expect('undo: put back', pg_temp.doc('expenses', 'e1', 'party_id') = pg_temp.supp('d2'));
  perform pg_temp.expect('undo: changed row kept', pg_temp.doc('deals', 'f2', 'party_id') = pg_temp.cust('c2'));
  perform pg_temp.expect('undo needs a run', pg_temp.err('select * from public.party_fill_documents_undo(null)') like 'run_required%');
end $$;
delete from public.expenses where id = pg_temp.i('e3');
create temp table refill as select * from public.party_fill_documents(true);

-- 6. Merge c1 into c2 (both customers), then undo: every document follows and comes back, with no conflict.
create temp table cards as select pg_temp.cust('c1') as one, pg_temp.cust('c2') as two, pg_temp.supp('d1') as sup;
create temp table m1 as select * from public.merge_parties((select one from cards), (select two from cards), true);
do $$
declare
  k record;
  v_run uuid := (select run_id from m1 limit 1);
begin
  select * into k from cards;
  perform pg_temp.expect('merge: order', pg_temp.doc('production_orders', 'f1', 'customer_party_id') = k.two);
  perform pg_temp.expect('merge: deal', pg_temp.doc('deals', 'f2', 'party_id') = k.two);
  perform pg_temp.expect('merge: contract', pg_temp.doc('contracts', 'f3', 'counterparty_id') = k.two);
  perform pg_temp.expect('merge: dispatch', pg_temp.doc('consignment_dispatches', 'f6', 'party_id') = k.two);
  perform pg_temp.expect('merge: the backfill agrees', not exists (select 1 from public.party_fill_documents() where action in ('fill', 'correct')));
  perform pg_temp.expect('unmerge: no conflict', not exists (select 1 from public.unmerge_parties(v_run, true) where action = 'conflict'));
  perform pg_temp.expect('unmerge: order', pg_temp.doc('production_orders', 'f1', 'customer_party_id') = k.one);
  perform pg_temp.expect('unmerge: deal', pg_temp.doc('deals', 'f2', 'party_id') = k.one);
  perform pg_temp.expect('unmerge: contract', pg_temp.doc('contracts', 'f3', 'counterparty_id') = k.one);
  perform pg_temp.expect('unmerge: dispatch', pg_temp.doc('consignment_dispatches', 'f6', 'party_id') = k.one);
end $$;

-- 7. Merge a supplier card into a customer card (the supplier record is relinked), then undo.
create temp table m2 as select * from public.merge_parties((select sup from cards), (select two from cards), true);
do $$
declare
  k record;
  v_run uuid := (select run_id from m2 limit 1);
begin
  select * into k from cards;
  perform pg_temp.expect('relink: expense', pg_temp.doc('expenses', 'e1', 'party_id') = k.two);
  perform pg_temp.expect('relink: shipment', pg_temp.doc('import_shipments', 'a1', 'party_id') = k.two);
  perform pg_temp.expect('a merged card leads to the live one', public._party_for_document('any', pg_temp.i('d1')) = k.two);
  perform pg_temp.expect('undo relink: no conflict', not exists (select 1 from public.unmerge_parties(v_run, true) where action = 'conflict'));
  perform pg_temp.expect('undo relink: expense', pg_temp.doc('expenses', 'e1', 'party_id') = k.sup);
  perform pg_temp.expect('undo relink: shipment', pg_temp.doc('import_shipments', 'a1', 'party_id') = k.sup);
end $$;

-- 8. Closed to clients; signed-in users must be admins; a deleted card empties the column, never the document.
do $$
begin
  perform pg_temp.expect('grants',
    not has_function_privilege('authenticated', 'public.party_fill_documents(boolean)', 'execute')
    and not has_function_privilege('anon', 'public.party_fill_documents(boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public.party_fill_documents_undo(uuid, boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public._party_for_document(text, uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._party_ref_columns(text)', 'execute')
    and has_function_privilege('service_role', 'public.party_fill_documents(boolean)', 'execute'));
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0d09-00000000000b","role":"authenticated"}', true);
  perform pg_temp.expect('not an admin: refused', pg_temp.err('select * from public.party_fill_documents()') like 'forbidden%');
  perform set_config('request.jwt.claims', '', true);
  delete from public.partners where id = (select sup from cards);
  perform pg_temp.expect('deleted card', exists (select 1 from public.expenses where id = pg_temp.i('e1') and party_id is null
    and supplier_id = pg_temp.i('d1')));
end $$;

select 'ALL CHECKS PASSED';
rollback;
