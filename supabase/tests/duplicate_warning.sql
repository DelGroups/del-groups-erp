-- Checks supabase/migrations/20261226100000_duplicate_warning.sql (DUP-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- One transaction, rolled back; any failed check raises an exception; the last line prints ALL CHECKS PASSED.

begin;
set local client_min_messages = warning;

insert into public.roles (name, permissions, description, is_system)
select 'DUP1 test: none', '{}'::jsonb, 'DUP-1 test', false
where not exists (select 1 from public.roles where name = 'DUP1 test: none');
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0d01-00000000000a', 'dup1-a@example.test', '{"full_name": "Dilarə Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0d01-000000000000', 'dup1-n@example.test', '{"full_name": "Dilarə None", "role_name": "DUP1 test: none"}')
on conflict (id) do nothing;
update public.profiles set is_active = true,
       role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1)
 where id = '00000000-0000-0000-0d01-00000000000a';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'DUP1 test: none')
 where id = '00000000-0000-0000-0d01-000000000000';

insert into public.products (id, code, name, stock, unit) values
  ('00000000-0000-0000-0d01-000000000001', 'DUP-AREN', 'Aren 2.3 Ag', 12, 'Ədəd'),
  ('00000000-0000-0000-0d01-000000000002', 'DUP-AGAC', 'Ağac Üzük', 3, 'Ədəd'),
  ('00000000-0000-0000-0d01-000000000003', 'DUP-EIF', 'Eiffel Standard', 7, 'Ədəd');
insert into public.customers (id, code, full_name, name, company_name, voen, phone, balance) values
  ('00000000-0000-0000-0d01-0000000000c1', 'DUP-C1', 'Competo', 'COMPETO MMC', 'COMPETO MMC', '1234567891', '+994 50 123 45 67', 150),
  ('00000000-0000-0000-0d01-0000000000c2', 'DUP-C2', 'Əli Həsənov', 'Əli Həsənov', null, null, '055 765 43 21', 0);
insert into public.suppliers (id, code, full_name, company_name, voen, phone, balance) values
  ('00000000-0000-0000-0d01-0000000000d1', 'DUP-S1', 'Umico', 'UMICO MMC', '9988776655', null, 40);
insert into public.partners (id, code, name, full_name, voen, phone, is_customer, is_supplier, is_deleted) values
  ('00000000-0000-0000-0d01-0000000000e1', 'DUP-P1', 'Kristal Şüşə', 'Kristal Şüşə', '5544332211', null, true, false, false),
  ('00000000-0000-0000-0d01-0000000000e2', 'DUP-P2', 'Köhnə Partnyor', 'Köhnə Partnyor', null, null, true, false, true);

-- The matches as "match:code" for one call, best first.
create or replace function pg_temp.found(p_entity text, p_name text, p_voen text default null, p_phone text default null,
                                         p_exclude uuid default null) returns text[] language sql as $$
  select coalesce(array_agg(c.match || ':' || c.code), '{}')
  from public.find_duplicate_candidates(p_entity, p_name, p_voen, p_phone, p_exclude, 5) c
  where c.code like 'DUP-%';
$$;
create or replace function pg_temp.expect(p_what text, p_got text[], p_want text[]) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then
    raise exception 'FAIL %: got %, want %', p_what, p_got, p_want;
  end if;
end $$;

-- ── The keys ────────────────────────────────────────────────────────────────
do $$
begin
  if public.duplicate_name_key('Aren 2.3 Ag') <> public.duplicate_name_key('Aren-2.3-Ag')
     or public.duplicate_name_key('Aren 2.3 Ag') <> public.duplicate_name_key(' AREN 2.3AG. ') then
    raise exception 'FAIL name key: punctuation, case and spaces must not matter';
  end if;
  if public.duplicate_name_key('Ağac Üzük') <> 'agacuzuk' or public.duplicate_name_key('ŞÜŞƏ İÇLİK') <> 'suseiclik' then
    raise exception 'FAIL name key: Azerbaijani letters (%)', public.duplicate_name_key('ŞÜŞƏ İÇLİK');
  end if;
  if public.duplicate_party_name('Şirkət UMICO MMC') <> 'umico' then
    raise exception 'FAIL party name: %', public.duplicate_party_name('Şirkət UMICO MMC');
  end if;
  if public.duplicate_phone_key('+994 (50) 123-45-67') <> public.duplicate_phone_key('050 123 45 67')
     or public.duplicate_phone_key('12-34') is not null then
    raise exception 'FAIL phone key';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0d01-00000000000a","role":"authenticated"}', true);

-- ── Products ────────────────────────────────────────────────────────────────
select pg_temp.expect('product "Aren-2.3-Ag"', pg_temp.found('product', 'Aren-2.3-Ag'), '{exact:DUP-AREN}');
select pg_temp.expect('product "aren 2.3 ag"', pg_temp.found('product', 'aren 2.3 ag'), '{exact:DUP-AREN}');
select pg_temp.expect('product "AGAC UZUK"', pg_temp.found('product', 'AGAC UZUK'), '{exact:DUP-AGAC}');
select pg_temp.expect('product "Aren 2.3 Ag White"', pg_temp.found('product', 'Aren 2.3 Ag White'), '{similar:DUP-AREN}');
select pg_temp.expect('product unrelated', pg_temp.found('product', 'Konik bar'), '{}');
select pg_temp.expect('product too short', pg_temp.found('product', 'A-'), '{}');
-- Editing a product never finds itself.
select pg_temp.expect('product edit', pg_temp.found('product', 'Aren 2.3 Ag', null, null, '00000000-0000-0000-0d01-000000000001'), '{}');
do $$
declare
  r record;
begin
  select * into r from public.find_duplicate_candidates('product', 'Aren-2.3-Ag') c where c.code = 'DUP-AREN';
  if r.name <> 'Aren 2.3 Ag' or r.amount <> 12 or r.detail <> 'Ədəd' or r.score <> 1 then
    raise exception 'FAIL product row: %', row_to_json(r);
  end if;
end $$;

-- ── Customers: name without the legal form, VÖEN, phone ─────────────────────
select pg_temp.expect('customer "Competo"', pg_temp.found('customer', 'competo'), '{exact:DUP-C1}');
select pg_temp.expect('customer VÖEN with spaces', pg_temp.found('customer', 'Yeni Firma', '1234 567 891'), '{voen:DUP-C1}');
select pg_temp.expect('customer phone', pg_temp.found('customer', 'Tamam başqa', null, '0501234567'), '{phone:DUP-C1}');
select pg_temp.expect('customer Azerbaijani', pg_temp.found('customer', 'ELI HESENOV'), '{exact:DUP-C2}');
select pg_temp.expect('customer edit', pg_temp.found('customer', 'Competo', '1234567891', null, '00000000-0000-0000-0d01-0000000000c1'), '{}');
do $$
declare
  r record;
begin
  select * into r from public.find_duplicate_candidates('customer', 'COMPETO') c where c.code = 'DUP-C1';
  if r.amount <> 150 or r.detail <> '1234567891 · +994 50 123 45 67' then
    raise exception 'FAIL customer row: %', row_to_json(r);
  end if;
end $$;

-- ── Suppliers and partners ──────────────────────────────────────────────────
select pg_temp.expect('supplier "Şirkət Umico"', pg_temp.found('supplier', 'Şirkət Umico'), '{exact:DUP-S1}');
select pg_temp.expect('supplier VÖEN', pg_temp.found('supplier', null, '9988776655'), '{voen:DUP-S1}');
select pg_temp.expect('customer is not a supplier', pg_temp.found('supplier', 'Competo'), '{}');
select pg_temp.expect('partner "kristal suse"', pg_temp.found('partner', 'kristal susə'), '{exact:DUP-P1}');
select pg_temp.expect('deleted partner', pg_temp.found('partner', 'Köhnə Partnyor'), '{}');

do $$
begin
  perform public.find_duplicate_candidates('warehouse', 'Anbar');
  raise exception 'FAIL an unknown entity was accepted';
exception when invalid_parameter_value then null;
end $$;

-- ── Row level security: a user without the view permissions sees nothing ────
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0d01-000000000000","role":"authenticated"}', true);
select pg_temp.expect('no permission: products', pg_temp.found('product', 'Aren-2.3-Ag'), '{}');
select pg_temp.expect('no permission: customers', pg_temp.found('customer', 'Competo'), '{}');
reset role;

do $$
begin
  if has_function_privilege('anon', 'public.find_duplicate_candidates(text, text, text, text, uuid, integer)', 'execute') then
    raise exception 'FAIL anon may call find_duplicate_candidates';
  end if;
  if not has_function_privilege('authenticated', 'public.find_duplicate_candidates(text, text, text, text, uuid, integer)', 'execute') then
    raise exception 'FAIL authenticated may not call find_duplicate_candidates';
  end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
