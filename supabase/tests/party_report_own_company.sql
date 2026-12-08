-- Checks supabase/migrations/20261229110000_party_report_own_company.sql (PARTY-1b) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED. Runs in one transaction and
-- rolls it back. Other tests' rows may be in the report, so every check looks only at this test's rows.
--
-- On real data, private customers whose company field held our own company name ("Del Groups") were put
-- in one "same name" group. Our own company's name, VÖEN and phone, and placeholder names, are no longer
-- matching keys; real duplicates are still found.

begin;

-- Our company, as the settings pages keep it (profile row exists; settings rows added here).
update public.company_profile set display_name = 'ZQOwn Group', legal_name = 'ZQOwn Holding MMC',
  voen = '1700000001', phone = '+994 12 555 00 01';
insert into public.company_settings (company_name, voen, phone) values ('ZQ Own Trade', '1700000002', '012-555-00-02');

-- Three unrelated private customers with our company in their company field (and our VÖEN / phone).
insert into public.customers (id, full_name, company_name, voen, phone) values
  ('00000000-0000-0000-0d1b-0000000000c1', 'ZQ Anar Cəfərov',  'ZQOwn Group',       '1700000001', null),
  ('00000000-0000-0000-0d1b-0000000000c2', 'ZQ Ayaz Nəftəliyev', 'ZQOwn Holding MMC', null, '+994125550001'),
  ('00000000-0000-0000-0d1b-0000000000c3', 'ZQ Eldar Əliyev',  'ZQ Own Trade',      '1700000002', '0125550002'),
-- Two more with a placeholder as company.
  ('00000000-0000-0000-0d1b-0000000000c4', 'ZQ Səbinə Quliyeva', 'Müştəri', null, null),
  ('00000000-0000-0000-0d1b-0000000000c5', 'ZQ Tural Həsənov',   'Fiziki şəxs', null, null),
  ('00000000-0000-0000-0d1b-0000000000c6', 'ZQ Nigar Məmmədova', 'Müştəri', null, null),
-- A real duplicate: still found, also when it works for our company's group of names.
  ('00000000-0000-0000-0d1b-0000000000c7', 'ZQREALCO MMC', 'ZQOwn Group', null, null),
  ('00000000-0000-0000-0d1b-0000000000c8', 'Zqrealco', null, null, null);

create or replace function pg_temp.expect(p_step text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL %', p_step; end if;
end $$;

create temp table rep as select * from public.party_unification_report();

do $$
declare
  mine uuid[] := array(select ('00000000-0000-0000-0d1b-0000000000c' || n)::uuid from generate_series(1, 8) n);
begin
  perform pg_temp.expect('no group on our company name', not exists (select 1 from rep
    where kind = 'same_name' and group_key in ('same_name:zqowngroup', 'same_name:zqownholding', 'same_name:zqowntrade')));
  perform pg_temp.expect('no group on our VÖEN', not exists (select 1 from rep
    where kind = 'same_voen' and group_key in ('same_voen:1700000001', 'same_voen:1700000002')));
  perform pg_temp.expect('no group on our phone', not exists (select 1 from rep
    where kind = 'same_phone' and customer_id = any (mine)));
  perform pg_temp.expect('no group on a placeholder', not exists (select 1 from rep
    where kind = 'same_name' and group_key in ('same_name:musteri', 'same_name:fizikisexs', 'same_name:partner')));
  perform pg_temp.expect('the private customers are in no duplicate group', not exists (select 1 from rep
    where section = 'duplicate' and customer_id = any (mine[1:6])));
  perform pg_temp.expect('a real duplicate is still found', (select count(distinct customer_id) from rep
    where section = 'duplicate' and group_key = 'same_name:zqrealco' and customer_id = any (mine)) = 2);
end $$;

select 'ALL CHECKS PASSED';
rollback;
