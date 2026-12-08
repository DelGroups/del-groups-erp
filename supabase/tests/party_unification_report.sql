-- Checks supabase/migrations/20261229100000_party_unification_report.sql (PARTY-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED.
-- Leaves test rows behind: run it on a throwaway database only. Other tests' rows may also be in the
-- report, so every check looks only at the rows of this test (names and numbers made for it).
--
-- ZQCOMPETO three times (customer with VÖEN, supplier with the same VÖEN, customer without), its consignment
-- shop linked to the first customer; ZQUMICO twice; ZQLamiyə as customer and supplier with one phone; and
-- one record for each link problem.

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0d01-00000000000a', 'party-a@example.test', '{"full_name": "Party Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0d01-00000000000b', 'party-n@example.test', '{"full_name": "Party Nobody"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0d01-00000000000a';
update public.profiles set role_id = null where id = '00000000-0000-0000-0d01-00000000000b';

-- The triggers make a partner for each customer and supplier.
insert into public.customers (id, full_name, company_name, voen, phone, balance) values
  ('00000000-0000-0000-0d01-0000000000c1', 'ZQCOMPETO MMC', null, '99-1234-5670', '+994 70 411 22 33', 150),
  ('00000000-0000-0000-0d01-0000000000c2', 'Zqcompeto', null, null, null, 0),
  ('00000000-0000-0000-0d01-0000000000c3', 'ZQUMICO', null, null, null, 0),
  ('00000000-0000-0000-0d01-0000000000c4', 'Zqumico MMC', null, null, null, 0),
  ('00000000-0000-0000-0d01-0000000000c5', 'ZQLamiyə', null, null, '070-499-88-77', 0),
  ('00000000-0000-0000-0d01-0000000000c6', 'ZQNoPartner', null, null, null, 0),
  ('00000000-0000-0000-0d01-0000000000c7', 'ZQStale', null, null, '070-422-00-01', 0);
insert into public.suppliers (id, full_name, company_name, voen, phone, balance) values
  ('00000000-0000-0000-0d01-0000000000d1', 'Zq Competo', 'ZQCOMPETO', '9912345670', null, 80),
  ('00000000-0000-0000-0d01-0000000000d2', 'ZQLamiye Kosmetika', null, null, '+994 70 499 88 77', 0);

-- ZQNoPartner loses its partner; ZQStale gets a new phone after its partner was made (not copied).
delete from public.partners where customer_id = '00000000-0000-0000-0d01-0000000000c6';
-- (Triggers off: since PARTY-4 an edit reaches the partner at once; this is the state before it.)
set session_replication_role = replica;
update public.customers set phone = '070-422-00-02' where id = '00000000-0000-0000-0d01-0000000000c7';
set session_replication_role = origin;
-- ZQMerged: its partner was merged away (deleted). A deleted ZQCOMPETO partner that must not count;
-- two placeholder partners without names.
insert into public.customers (id, full_name) values ('00000000-0000-0000-0d01-0000000000c8', 'ZQMerged');
update public.partners set is_deleted = true, deleted_at = now() where customer_id = '00000000-0000-0000-0d01-0000000000c8';
insert into public.partners (id, name, full_name, is_deleted, deleted_at) values
  ('00000000-0000-0000-0d01-0000000000e2', 'ZQCOMPETO', 'ZQCOMPETO', true, now());
insert into public.partners (id, name) values
  ('00000000-0000-0000-0d01-0000000000e3', 'Partner'),
  ('00000000-0000-0000-0d01-0000000000e4', 'Partner');

-- The consignment shop of ZQCOMPETO (same counterparty) and one shop with no customer.
insert into public.consignment_partners (id, code, name, customer_id) values
  ('00000000-0000-0000-0d01-0000000000f1', 'ZQ-K1', 'ZQCOMPETO', '00000000-0000-0000-0d01-0000000000c1'),
  ('00000000-0000-0000-0d01-0000000000f2', 'ZQ-K2', 'ZQ Alone Shop', null);
-- Documents of the first ZQCOMPETO: a draft sale and a consignment dispatch.
insert into public.sales (id, customer_id, status, total_amount) values
  ('00000000-0000-0000-0d01-0000000000a1', '00000000-0000-0000-0d01-0000000000c1', 'draft', 10);
insert into public.consignment_dispatches (dispatch_no, partner_id) values ('ZQ-D1', '00000000-0000-0000-0d01-0000000000f1');

create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return '';
exception when others then
  return sqlerrm;
end $$;
create or replace function pg_temp.expect(p_step text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL %', p_step; end if;
end $$;
create temp table rep as select * from public.party_unification_report();
create or replace function pg_temp.pid(p_customer uuid) returns uuid language sql as $$
  select id from public.partners where customer_id = p_customer and is_deleted is not true order by created_at, id limit 1;
$$;

do $$
declare
  c1 uuid := '00000000-0000-0000-0d01-0000000000c1';
  r record;
begin
  -- Name: the three ZQCOMPETO counterparties, once each; the shop and the deleted partner add none.
  perform pg_temp.expect('same name: three ZQCOMPETO', (select count(*) from rep where section = 'duplicate' and group_key = 'same_name:zqcompeto') = 3);
  perform pg_temp.expect('same name: entities are distinct', (select count(distinct entity_key) from rep where group_key = 'same_name:zqcompeto') = 3);
  perform pg_temp.expect('same name: the deleted partner is left out',
    not exists (select 1 from rep where partner_id = '00000000-0000-0000-0d01-0000000000e2'));
  -- VÖEN: customer and supplier with one VÖEN (written differently).
  perform pg_temp.expect('same VÖEN: two', (select count(*) from rep where group_key = 'same_voen:9912345670') = 2);
  -- Phone: ZQLamiyə (customer) and ZQLamiye Kosmetika (supplier).
  perform pg_temp.expect('same phone: two', (select count(*) from rep where group_key = 'same_phone:704998877') = 2);
  -- UMICO: two customers ("UMICO" = "Umico MMC").
  perform pg_temp.expect('same name: two ZQUMICO', (select count(*) from rep where group_key = 'same_name:zqumico') = 2);
  -- The placeholder name is not a match.
  perform pg_temp.expect('placeholder name ignored', not exists (select 1 from rep where group_key = 'same_name:partner'));

  -- The first ZQCOMPETO: partner + customer + consignment shop as one counterparty, its documents and balance.
  select * into r from rep where group_key = 'same_name:zqcompeto' and customer_id = c1;
  perform pg_temp.expect('counterparty: partner and customer', r.partner_id = pg_temp.pid(c1));
  perform pg_temp.expect('counterparty: roles ' || array_to_string(r.roles, ','), r.roles = array['customer', 'consignee']);
  perform pg_temp.expect('counterparty: its shop', r.consignee_ids = array['00000000-0000-0000-0d01-0000000000f1'::uuid]);
  perform pg_temp.expect('counterparty: VÖEN digits, phone', r.voen = '9912345670' and r.phone = '+994 70 411 22 33');
  perform pg_temp.expect('counterparty: 1 sale + 1 dispatch', r.documents = 2);
  perform pg_temp.expect('counterparty: stored receivable', r.receivable = 150 and r.payable is null);
  select * into r from rep where group_key = 'same_voen:9912345670' and supplier_id = '00000000-0000-0000-0d01-0000000000d1';
  perform pg_temp.expect('supplier side: roles and payable', r.roles = array['supplier'] and r.payable = 80 and r.documents = 0);
end $$;

-- Link problems.
do $$
begin
  perform pg_temp.expect('customer without partner', exists (select 1 from rep where section = 'link' and kind = 'customer_no_partner'
    and customer_id = '00000000-0000-0000-0d01-0000000000c6' and partner_id is null and name = 'ZQNoPartner' and details is null));
  perform pg_temp.expect('customer whose partner was merged away', exists (select 1 from rep where kind = 'customer_no_partner'
    and customer_id = '00000000-0000-0000-0d01-0000000000c8' and details = 'deleted_partner'));
  perform pg_temp.expect('partner out of date: phone only', (select details from rep where kind = 'partner_out_of_date'
    and partner_id = pg_temp.pid('00000000-0000-0000-0d01-0000000000c7')) = 'phone');
  perform pg_temp.expect('a fresh partner is not out of date', not exists (select 1 from rep where kind = 'partner_out_of_date'
    and partner_id = pg_temp.pid('00000000-0000-0000-0d01-0000000000c1')));
  perform pg_temp.expect('shop without a customer', exists (select 1 from rep where kind = 'consignee_unlinked'
    and consignee_ids = array['00000000-0000-0000-0d01-0000000000f2'::uuid] and roles = array['consignee'] and name = 'ZQ Alone Shop'));
  perform pg_temp.expect('the linked shop is not reported', not exists (select 1 from rep where kind = 'consignee_unlinked'
    and '00000000-0000-0000-0d01-0000000000f1'::uuid = any(consignee_ids)));
end $$;

-- Read-only, admins only, server only.
do $$
declare
  v_err text;
  v_before bigint := (select count(*) from public.partners) + (select count(*) from public.customers) + (select count(*) from public.suppliers);
begin
  perform set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0d01-00000000000b", "role": "authenticated"}', true);
  v_err := pg_temp.err('select count(*) from public.party_unification_report()');
  perform set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0d01-00000000000a", "role": "authenticated"}', true);
  perform pg_temp.expect('an admin may run it', pg_temp.err('select count(*) from public.party_unification_report()') = '');
  perform set_config('request.jwt.claims', '', true);
  perform pg_temp.expect('not an admin: ' || v_err, v_err like 'forbidden:%');
  perform pg_temp.expect('writes nothing', v_before = (select count(*) from public.partners) + (select count(*) from public.customers) + (select count(*) from public.suppliers));
  perform pg_temp.expect('server only',
    not has_function_privilege('anon', 'public.party_unification_report()', 'execute')
    and not has_function_privilege('authenticated', 'public.party_unification_report()', 'execute')
    and has_function_privilege('service_role', 'public.party_unification_report()', 'execute'));
  perform pg_temp.expect('declared STABLE, SECURITY DEFINER with a fixed search_path', (select provolatile = 's' and prosecdef and proconfig is not null
    from pg_proc where oid = 'public.party_unification_report()'::regprocedure));
end $$;

select 'ALL CHECKS PASSED';
