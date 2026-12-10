-- Checks supabase/migrations/20270101100000_global_search_docs.sql (GLOBAL_SEARCH_DOCS) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- An admin finds a quotation, contract, expense (by number or reference), payment (by reference note) and
-- journal entry; each role finds only what its permissions let it read; nobody signed out may search.

begin;
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-05e2-00000000000a', 'gd-a@example.test', '{"full_name": "GD Admin"}'),
  ('00000000-0000-0000-05e2-00000000000b', 'gd-c@example.test', '{"full_name": "GD Crm"}'),
  ('00000000-0000-0000-05e2-00000000000c', 'gd-e@example.test', '{"full_name": "GD Expenses"}'),
  ('00000000-0000-0000-05e2-00000000000d', 'gd-n@example.test', '{"full_name": "GD Nothing"}'),
  ('00000000-0000-0000-05e2-00000000000e', 'gd-f@example.test', '{"full_name": "GD Finance"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-05e2-0000000000f1', 'GD crm', '{"can_view_crm": true}', '{}'),
  ('00000000-0000-0000-05e2-0000000000f2', 'GD expenses', '{"can_view_expenses": true}', '{}'),
  ('00000000-0000-0000-05e2-0000000000f3', 'GD nothing', '{"can_view_hr": true}', '{}'),
  ('00000000-0000-0000-05e2-0000000000f4', 'GD finance', '{"can_view_finance": true}', '{}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1)
where id = '00000000-0000-0000-05e2-00000000000a';
update public.profiles p set is_active = true, role_id = v.r::uuid
from (values ('00000000-0000-0000-05e2-00000000000b', '00000000-0000-0000-05e2-0000000000f1'),
             ('00000000-0000-0000-05e2-00000000000c', '00000000-0000-0000-05e2-0000000000f2'),
             ('00000000-0000-0000-05e2-00000000000d', '00000000-0000-0000-05e2-0000000000f3'),
             ('00000000-0000-0000-05e2-00000000000e', '00000000-0000-0000-05e2-0000000000f4')) v(u, r)
where p.id = v.u::uuid;

-- Only the search is under test: rows go in without the posting triggers.
set local session_replication_role = replica;
insert into public.partners (id, name, full_name, is_customer) values
  ('00000000-0000-0000-05e2-0000000000c1', 'GD Tərəfdaş', 'GD Tərəfdaş', true);
insert into public.accounts (id, code, name, type) values ('00000000-0000-0000-05e2-0000000000a1', 'GD-1', 'GD kassa', 'Kassa');
insert into public.deals (id, title, company_name) values ('00000000-0000-0000-05e2-000000000d01', 'GD mətbəx', 'GD');
insert into public.quotations (id, deal_id, quote_number) values
  ('00000000-0000-0000-05e2-000000000001', '00000000-0000-0000-05e2-000000000d01', 'GDQ-90417');
insert into public.contracts (id, contract_number, party_id, type, title, party_name, contract_date) values
  ('00000000-0000-0000-05e2-000000000002', 'GDK-90417', '00000000-0000-0000-05e2-0000000000c1', 'sale', 'Mebel', 'GD Tərəfdaş', date '2026-11-02');
insert into public.expenses (id, code, category, amount, reference_no, payee, expense_date) values
  ('00000000-0000-0000-05e2-000000000003', 'GDX-90417', 'İcarə', 10, 'EQ-55512', 'Azərişıq', date '2026-11-03');
-- 21:30 UTC is the next day in Baku.
insert into public.payments (id, partner_id, amount, payment_type, payment_method, cash_account_id, reference_note, payment_date) values
  ('00000000-0000-0000-05e2-000000000004', '00000000-0000-0000-05e2-0000000000c1', 5, 'in', 'cash',
   '00000000-0000-0000-05e2-0000000000a1', 'GDP 90417', timestamptz '2026-11-04 21:30+00');
insert into public.journal_entries (id, entry_no, entry_date, source_type, document_type, document_id, description) values
  ('00000000-0000-0000-05e2-000000000005', 'GDJ-90417', date '2026-11-05', 'expense', 'expense', '00000000-0000-0000-05e2-000000000003', 'İcarə'),
  ('00000000-0000-0000-05e2-000000000006', 'GDJ-90418', date '2026-11-06', 'manual', 'manual', null, 'Əl ilə');
set local session_replication_role = origin;

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.found(p_query text) returns text language sql as $$
  select coalesce(string_agg(h ->> 'kind', ',' order by h ->> 'kind'), '-')
  from jsonb_array_elements(public.global_search(p_query, 5)) h where h ->> 'id' like '00000000-0000-0000-05e2-%'
$$;
create or replace function pg_temp.hit(p_query text, p_kind text) returns jsonb language sql as $$
  select h from jsonb_array_elements(public.global_search(p_query, 5)) h
  where h ->> 'kind' = p_kind and h ->> 'id' like '00000000-0000-0000-05e2-%'
$$;

select pg_temp.as_user('00000000-0000-0000-05e2-00000000000a');
set local role authenticated;
do $$
declare v text; h jsonb;
begin
  v := pg_temp.found('90417');
  if v <> 'contract,expense,journal_entry,payment,quotation' then raise exception 'FAIL admin: %', v; end if;
  v := pg_temp.found('eq 55512');
  if v <> 'expense' then raise exception 'FAIL expense reference: %', v; end if;
  h := pg_temp.hit('gdq90417', 'quotation');
  if h ->> 'open_id' <> '00000000-0000-0000-05e2-000000000d01' or h ->> 'subtitle' <> 'GD mətbəx' then raise exception 'FAIL quotation: %', h; end if;
  h := pg_temp.hit('gdp90417', 'payment');
  if h ->> 'date' <> '2026-11-05' or h ->> 'subtitle' <> 'GD Tərəfdaş' then raise exception 'FAIL payment: %', h; end if;
  h := pg_temp.hit('gdj90417', 'journal_entry');
  if h ->> 'open_kind' <> 'expense' or h ->> 'open_id' <> '00000000-0000-0000-05e2-000000000003' then raise exception 'FAIL journal: %', h; end if;
  h := pg_temp.hit('gdj90418', 'journal_entry');
  if h is null or h ->> 'open_kind' is not null then raise exception 'FAIL manual journal: %', h; end if;
end $$;
reset role;

-- Each role finds only what it may read.
create temp table expected (u uuid, kinds text) on commit drop;
grant select on expected to authenticated;
insert into expected values
  ('00000000-0000-0000-05e2-00000000000b', 'quotation'),
  ('00000000-0000-0000-05e2-00000000000c', 'expense'),
  ('00000000-0000-0000-05e2-00000000000d', '-'),
  ('00000000-0000-0000-05e2-00000000000e', 'journal_entry,payment');
set local role authenticated;
do $$
declare r record; v text;
begin
  for r in select * from expected loop
    perform pg_temp.as_user(r.u);
    v := pg_temp.found('90417');
    if v <> r.kinds then raise exception 'FAIL role %: % instead of %', r.u, v, r.kinds; end if;
  end loop;
end $$;
reset role;

do $$
begin
  if has_function_privilege('anon', 'public.global_search(text, integer)', 'EXECUTE') then raise exception 'FAIL anon may search'; end if;
  if not has_function_privilege('authenticated', 'public.global_search(text, integer)', 'EXECUTE') then raise exception 'FAIL authenticated may not search'; end if;
  if (select prosecdef from pg_proc where oid = 'public.global_search(text, integer)'::regprocedure) then raise exception 'FAIL not SECURITY INVOKER'; end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
