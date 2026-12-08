-- Checks supabase/migrations/20261230100000_party_roles_contacts.sql (PARTY-2) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED. Runs in one transaction
-- and rolls it back.
--
-- PARTY-2 is additive: partners get role and identity columns with defaults, contacts and a migration log
-- are new tables. An existing partner keeps every value it had; the new columns read as "no role".

begin;

insert into public.roles (name, permissions, description, is_system)
select 'Party test: viewer', '{"can_view_customers": true}'::jsonb, 'PARTY-2 test', false
where not exists (select 1 from public.roles where name = 'Party test: viewer');
insert into public.roles (name, permissions, description, is_system)
select 'Party test: editor', '{"can_view_customers": true, "can_manage_customers": true}'::jsonb, 'PARTY-2 test', false
where not exists (select 1 from public.roles where name = 'Party test: editor');

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0b72-00000000000a', 'party2-a@example.test', '{"full_name": "Party Admin"}'),
  ('00000000-0000-0000-0b72-00000000000c', 'party2-v@example.test', '{"full_name": "Party Viewer"}'),
  ('00000000-0000-0000-0b72-00000000000e', 'party2-e@example.test', '{"full_name": "Party Editor"}'),
  ('00000000-0000-0000-0b72-00000000000b', 'party2-n@example.test', '{"full_name": "Party Nobody"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1)
where id = '00000000-0000-0000-0b72-00000000000a';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Party test: viewer' limit 1)
where id = '00000000-0000-0000-0b72-00000000000c';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Party test: editor' limit 1)
where id = '00000000-0000-0000-0b72-00000000000e';
update public.profiles set is_active = true, role_id = null where id = '00000000-0000-0000-0b72-00000000000b';

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.expect(p_step text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL %', p_step; end if;
end $$;
-- The error a statement raises ('' when it runs).
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return '';
exception when others then
  return sqlerrm;
end $$;
grant execute on function pg_temp.expect(text, boolean) to authenticated;
grant execute on function pg_temp.err(text) to authenticated;
grant execute on function pg_temp.as_user(uuid) to authenticated;

-- A customer as the app creates it: the trigger makes its partner.
insert into public.customers (id, full_name, name, company_name, voen, phone, entity_type)
values ('00000000-0000-0000-0b72-0000000000c1', 'PARTY2 Mebel', 'PARTY2 Mebel', 'PARTY2 Mebel MMC', '1234567890', '+994501112233', 'legal');
-- A partner written the old way (no new column named).
insert into public.partners (id, name, entity_type, is_supplier)
values ('00000000-0000-0000-0b72-0000000000a2', 'PARTY2 Taxta', 'legal', true);

-- 1. Old rows and old inserts read as "no new role"; nothing they had changed.
do $$
declare
  r record;
begin
  select * into r from public.partners where customer_id = '00000000-0000-0000-0b72-0000000000c1';
  perform pg_temp.expect('customer trigger still makes the partner', r.id is not null and r.is_customer and r.voen = '1234567890');
  perform pg_temp.expect('new roles default to false',
    not r.is_consignee and not r.is_owner and not r.is_carrier and not r.is_broker);
  perform pg_temp.expect('identity columns empty', r.director_name is null and r.default_price_tier is null
    and r.custom_fields = '{}'::jsonb and r.merged_into_id is null and r.updated_at is null);

  select * into r from public.partners where id = '00000000-0000-0000-0b72-0000000000a2';
  perform pg_temp.expect('old-style insert keeps its values', r.is_supplier and not r.is_customer and not r.is_owner);

  -- updated_at follows every update.
  update public.partners set is_carrier = true where id = '00000000-0000-0000-0b72-0000000000a2';
  select * into r from public.partners where id = '00000000-0000-0000-0b72-0000000000a2';
  perform pg_temp.expect('update sets updated_at', r.updated_at is not null and r.is_carrier);

  -- merged_into_id: never itself; deleting the survivor clears the pointer.
  perform pg_temp.expect('merged into itself refused', pg_temp.err(
    $q$update public.partners set merged_into_id = id where id = '00000000-0000-0000-0b72-0000000000a2'$q$)
    like '%partners_merged_into_not_self%');
  -- The rules the customers columns have.
  perform pg_temp.expect('unknown price tier refused', pg_temp.err(
    $q$update public.partners set default_price_tier = 'vip' where id = '00000000-0000-0000-0b72-0000000000a2'$q$)
    like '%partners_default_price_tier_check%');
  perform pg_temp.expect('custom_fields must be an object', pg_temp.err(
    $q$update public.partners set custom_fields = '[]' where id = '00000000-0000-0000-0b72-0000000000a2'$q$)
    like '%partners_custom_fields_object%');
  update public.partners set default_price_tier = 'wholesale', director_name = 'Rəşad Əliyev',
    custom_fields = '{"region": "Sumqayıt"}' where id = '00000000-0000-0000-0b72-0000000000a2';
  perform pg_temp.expect('identity columns stored', (select default_price_tier = 'wholesale' and director_name = 'Rəşad Əliyev'
    and custom_fields ->> 'region' = 'Sumqayıt' from public.partners where id = '00000000-0000-0000-0b72-0000000000a2'));
end $$;

-- 2. Contacts: kinds, empty values, one primary per kind, cascade with the partner.
do $$
declare
  v_p uuid := '00000000-0000-0000-0b72-0000000000a2';
begin
  insert into public.party_contacts (partner_id, kind, value, label, is_primary) values
    (v_p, 'phone', '+994502223344', 'Office', true),
    (v_p, 'phone', '+994503334455', 'Director', false),
    (v_p, 'email', 'info@party2.test', null, true),
    (v_p, 'person', 'Elvin Məmmədov', 'Accountant', false);
  perform pg_temp.expect('contacts stored', (select count(*) from public.party_contacts where partner_id = v_p) = 4);
  perform pg_temp.expect('a second primary phone refused', pg_temp.err(format(
    $q$insert into public.party_contacts (partner_id, kind, value, is_primary) values (%L, 'phone', '+994500000000', true)$q$, v_p))
    like '%idx_party_contacts_one_primary%');
  perform pg_temp.expect('unknown kind refused', pg_temp.err(format(
    $q$insert into public.party_contacts (partner_id, kind, value) values (%L, 'fax', '123')$q$, v_p)) like '%check%');
  perform pg_temp.expect('empty value refused', pg_temp.err(format(
    $q$insert into public.party_contacts (partner_id, kind, value) values (%L, 'phone', '  ')$q$, v_p)) like '%check%');

  update public.party_contacts set label = 'Main office' where partner_id = v_p and kind = 'phone' and is_primary;
  perform pg_temp.expect('contact update sets updated_at', (select updated_at is not null from public.party_contacts
    where partner_id = v_p and kind = 'phone' and is_primary));

  -- A merge pointer is cleared when the survivor goes; contacts go with their partner.
  insert into public.partners (id, name, entity_type) values ('00000000-0000-0000-0b72-0000000000a3', 'PARTY2 copy', 'legal');
  insert into public.party_contacts (partner_id, kind, value) values ('00000000-0000-0000-0b72-0000000000a3', 'phone', '+994509998877');
  update public.partners set merged_into_id = v_p where id = '00000000-0000-0000-0b72-0000000000a3';
  perform pg_temp.expect('merge pointer stored',
    (select merged_into_id from public.partners where id = '00000000-0000-0000-0b72-0000000000a3') = v_p);
end $$;

-- 3. Row-level security on contacts, like partners.
set local role authenticated;

select pg_temp.as_user('00000000-0000-0000-0b72-00000000000c');
do $$
begin
  perform pg_temp.expect('viewer sees contacts', (select count(*) from public.party_contacts) >= 5);
  perform pg_temp.expect('viewer cannot add a contact', pg_temp.err(
    $q$insert into public.party_contacts (partner_id, kind, value) values ('00000000-0000-0000-0b72-0000000000a2', 'other', 'x')$q$)
    like '%row-level security%');
  update public.party_contacts set label = 'changed by viewer';
  perform pg_temp.expect('viewer cannot change a contact',
    not exists (select 1 from public.party_contacts where label = 'changed by viewer'));
  perform pg_temp.expect('viewer cannot read the migration log', (select count(*) from public.party_migration_log) = 0);
end $$;

select pg_temp.as_user('00000000-0000-0000-0b72-00000000000e');
do $$
begin
  insert into public.party_contacts (partner_id, kind, value, label)
  values ('00000000-0000-0000-0b72-0000000000a2', 'other', 'Telegram @party2', 'Chat');
  perform pg_temp.expect('editor adds a contact', exists (select 1 from public.party_contacts where value = 'Telegram @party2'));
  delete from public.party_contacts where value = 'Telegram @party2';
  perform pg_temp.expect('editor deletes a contact', not exists (select 1 from public.party_contacts where value = 'Telegram @party2'));
  perform pg_temp.expect('editor cannot write the migration log', pg_temp.err(
    $q$insert into public.party_migration_log (step, run_id, table_name) values ('x', gen_random_uuid(), 'partners')$q$)
    like '%permission denied%');
end $$;

select pg_temp.as_user('00000000-0000-0000-0b72-00000000000b');
do $$
begin
  perform pg_temp.expect('no-role user sees no contact', (select count(*) from public.party_contacts) = 0);
end $$;

reset role;

-- 4. Migration log: written by the server only, read by admins.
insert into public.party_migration_log (step, run_id, table_name, row_id, column_name, old_value, new_value)
values ('PARTY-3', '00000000-0000-0000-0b72-0000000000f1', 'partners', '00000000-0000-0000-0b72-0000000000a2',
        'is_consignee', 'false'::jsonb, 'true'::jsonb);

set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0b72-00000000000a');
do $$
begin
  perform pg_temp.expect('admin reads the migration log', (select count(*) from public.party_migration_log
    where run_id = '00000000-0000-0000-0b72-0000000000f1') = 1);
  perform pg_temp.expect('admin cannot write the log either', pg_temp.err(
    $q$update public.party_migration_log set undone_at = now()$q$) like '%permission denied%');
end $$;
reset role;

-- 5. Deleting the survivor: the pointer is cleared, the copy's contacts stay with the copy until it goes.
do $$
begin
  delete from public.party_contacts where partner_id = '00000000-0000-0000-0b72-0000000000a2';
  delete from public.partners where id = '00000000-0000-0000-0b72-0000000000a2';
  perform pg_temp.expect('merge pointer cleared on delete',
    (select merged_into_id from public.partners where id = '00000000-0000-0000-0b72-0000000000a3') is null);
  delete from public.partners where id = '00000000-0000-0000-0b72-0000000000a3';
  perform pg_temp.expect('contacts deleted with their partner',
    not exists (select 1 from public.party_contacts where partner_id = '00000000-0000-0000-0b72-0000000000a3'));
end $$;

-- 6. Grants.
do $$
begin
  perform pg_temp.expect('anon: no contacts', not has_table_privilege('anon', 'public.party_contacts', 'select'));
  perform pg_temp.expect('anon: no log', not has_table_privilege('anon', 'public.party_migration_log', 'select'));
  perform pg_temp.expect('authenticated: log read only',
    has_table_privilege('authenticated', 'public.party_migration_log', 'select')
    and not has_table_privilege('authenticated', 'public.party_migration_log', 'insert')
    and not has_table_privilege('authenticated', 'public.party_migration_log', 'update')
    and not has_table_privilege('authenticated', 'public.party_migration_log', 'delete'));
  perform pg_temp.expect('RLS on both tables', (select bool_and(relrowsecurity) from pg_class
    where oid in ('public.party_contacts'::regclass, 'public.party_migration_log'::regclass)));
  perform pg_temp.expect('trigger function not callable by users',
    not has_function_privilege('authenticated', 'public.party_touch_updated_at()', 'execute'));
end $$;

select 'ALL CHECKS PASSED';
rollback;
