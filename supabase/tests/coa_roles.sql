-- Checks supabase/migrations/20261209100000_coa_structure_roles.sql (COA-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints
-- ALL CHECKS PASSED.
--
-- 1. Every seeded role resolves to an active account, and gl_account_code_for_role agrees.
-- 2. A missing role, or a role whose account is inactive, raises gl_role_missing:<role>.
-- 3. A logged-in user without can_manage_finance cannot change gl_account_roles; a finance user can.
-- 4. The AZ-NAS template has 198 rows, 144 posting accounts, every parent exists, and the key
--    national codes are there.
-- 5. The new chart_of_accounts columns are filled for every existing account.
-- 6. COA-2: postings read their accounts from roles; a missing role stops the posting with
--    gl_role_missing:<role> and writes nothing; moving a role moves the posting; no function in
--    public hard-codes an account code.

begin;
set local client_min_messages = warning;

insert into public.roles (name, permissions, description, is_system)
select v.name, v.perms::jsonb, 'COA-1 test', false
  from (values
    ('COA1 test: sales', '{"can_create_invoice": true}'),
    ('COA1 test: finance', '{"can_manage_finance": true}')
  ) as v(name, perms)
 where not exists (select 1 from public.roles r where r.name = v.name);
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-c0a1-000000000005', 'coa1-s@example.test', '{"full_name": "COA1 Sales", "role_name": "COA1 test: sales"}'),
  ('00000000-0000-0000-c0a1-00000000000f', 'coa1-f@example.test', '{"full_name": "COA1 Finance", "role_name": "COA1 test: finance"}')
on conflict (id) do nothing;
update public.profiles p set is_active = true, role_id = r.id
  from (values
    ('00000000-0000-0000-c0a1-000000000005'::uuid, 'COA1 test: sales'),
    ('00000000-0000-0000-c0a1-00000000000f'::uuid, 'COA1 test: finance')
  ) as v(id, role_name)
  join public.roles r on r.name = v.role_name
 where p.id = v.id;

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.as_server() returns void language sql as $$
  select set_config('request.jwt.claims', '', true);
$$;
-- The error a statement fails with ('ok' when it succeeds). Runs as the role set before it.
create or replace function pg_temp.error_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;
grant execute on function pg_temp.error_of(text) to authenticated;

-- 1: every seeded role resolves -------------------------------------------------------------------
do $$
declare
  r record;
  n int := 0;
begin
  for r in select g.role_key, c.id, c.code from public.gl_account_roles g join public.chart_of_accounts c on c.id = g.coa_id loop
    if public.gl_account_for_role(r.role_key) is distinct from r.id then
      raise exception 'FAIL gl_account_for_role(%) did not return its account', r.role_key;
    end if;
    if public.gl_account_code_for_role(r.role_key) is distinct from r.code then
      raise exception 'FAIL gl_account_code_for_role(%) is not %', r.role_key, r.code;
    end if;
    n := n + 1;
  end loop;
  -- 25 roles from COA-1, 14 from COA-3 and 3 from COA-5; since COA-3 they point at the national chart.
  if n <> 42 then raise exception 'FAIL expected 42 seeded roles, found %', n; end if;
  if public.gl_account_code_for_role('cash') <> '221.00' or public.gl_account_code_for_role('ar_customers') <> '211.01'
     or public.gl_account_code_for_role('ap_suppliers') <> '531.01' or public.gl_account_code_for_role('owner_drawings') <> '217.01' then
    raise exception 'FAIL a role points at the wrong code';
  end if;
  if exists (select 1 from public.gl_account_roles g join public.chart_of_accounts c on c.id = g.coa_id where not c.is_system) then
    raise exception 'FAIL an account with a role is not marked is_system';
  end if;
  -- A logged-in user can resolve roles (the function is granted to authenticated).
  perform pg_temp.as_user('00000000-0000-0000-c0a1-000000000005');
  execute 'set local role authenticated';
  if public.gl_account_code_for_role('cash') <> '221.00' then raise exception 'FAIL authenticated cannot resolve cash'; end if;
  execute 'reset role';
  perform pg_temp.as_server();
  if has_function_privilege('anon', 'public.gl_account_for_role(text)', 'EXECUTE') then
    raise exception 'FAIL anon can execute gl_account_for_role';
  end if;
end $$;

-- 2: missing or inactive role -------------------------------------------------------------------
do $$
declare
  e text;
begin
  e := pg_temp.error_of($q$select public.gl_account_for_role('x')$q$);
  if e <> 'P0002 gl_role_missing:x' then raise exception 'FAIL missing role: %', e; end if;
  e := pg_temp.error_of($q$select public.gl_account_code_for_role('x')$q$);
  if e not like '%gl_role_missing:x' then raise exception 'FAIL missing role (code): %', e; end if;
  update public.chart_of_accounts set is_active = false where code = '611.01';
  e := pg_temp.error_of($q$select public.gl_account_for_role('other_income')$q$);
  if e <> 'P0002 gl_role_missing:other_income' then raise exception 'FAIL inactive account: %', e; end if;
  update public.chart_of_accounts set is_active = true where code = '611.01';
end $$;

-- 3: only finance changes roles ---------------------------------------------------------------
do $$
declare
  e text;
  n int;
  other uuid := (select id from public.chart_of_accounts where code = '222.01');
begin
  perform pg_temp.as_user('00000000-0000-0000-c0a1-000000000005');
  execute 'set local role authenticated';
  if (select count(*) from public.gl_account_roles) <> 42 then raise exception 'FAIL a logged-in user cannot read roles'; end if;
  update public.gl_account_roles set coa_id = other where role_key = 'cash';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL a non-finance user updated gl_account_roles'; end if;
  e := pg_temp.error_of(format($q$insert into public.gl_account_roles (role_key, coa_id) values ('test_role', %L)$q$, other));
  if e not like '42501%' then raise exception 'FAIL a non-finance user inserted a role: %', e; end if;
  delete from public.gl_account_roles where role_key = 'cash';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL a non-finance user deleted a role'; end if;
  execute 'reset role';
  perform pg_temp.as_server();
  if public.gl_account_code_for_role('cash') <> '221.00' then raise exception 'FAIL cash changed'; end if;

  perform pg_temp.as_user('00000000-0000-0000-c0a1-00000000000f');
  execute 'set local role authenticated';
  update public.gl_account_roles set coa_id = other where role_key = 'cash';
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL a finance user could not update a role'; end if;
  execute 'reset role';
  perform pg_temp.as_server();
  if public.gl_account_code_for_role('cash') <> '222.01' then raise exception 'FAIL finance update did not apply'; end if;
  if (select updated_by from public.gl_account_roles where role_key = 'cash') is distinct from '00000000-0000-0000-c0a1-00000000000f'::uuid then
    raise exception 'FAIL updated_by is not the finance user';
  end if;
  if not exists (select 1 from public.audit_logs where table_name = 'gl_account_roles') then
    raise exception 'FAIL the role change was not audited';
  end if;

  -- Templates are read-only for logged-in users.
  perform pg_temp.as_user('00000000-0000-0000-c0a1-00000000000f');
  execute 'set local role authenticated';
  if (select count(*) from public.coa_template_accounts where template_code = 'AZ-NAS') <> 198 then
    raise exception 'FAIL a logged-in user cannot read the template';
  end if;
  e := pg_temp.error_of($q$update public.coa_template_accounts set level = 9 where code = '221'$q$);
  if e not like '42501%' then raise exception 'FAIL a logged-in user changed the template: %', e; end if;
  execute 'reset role';
  perform pg_temp.as_server();
end $$;

-- 4: AZ-NAS template --------------------------------------------------------------------------
do $$
declare
  missing text;
begin
  if (select count(*) from public.coa_template_accounts where template_code = 'AZ-NAS') <> 198 then
    raise exception 'FAIL AZ-NAS does not have 198 rows';
  end if;
  if (select count(*) from public.coa_template_accounts where template_code = 'AZ-NAS' and not is_group) <> 144 then
    raise exception 'FAIL AZ-NAS does not have 144 posting accounts';
  end if;
  select string_agg(a.code, ', ') into missing
    from public.coa_template_accounts a
   where a.template_code = 'AZ-NAS' and a.parent_code is not null
     and not exists (select 1 from public.coa_template_accounts p where p.template_code = a.template_code and p.code = a.parent_code);
  if missing is not null then raise exception 'FAIL AZ-NAS rows with a missing parent: %', missing; end if;
  select string_agg(c, ', ') into missing
    from unnest(array['221','223','211','531','601','701','241','521','533']) c
   where not exists (select 1 from public.coa_template_accounts a where a.template_code = 'AZ-NAS' and a.code = c and not a.is_group);
  if missing is not null then raise exception 'FAIL AZ-NAS posting accounts missing: %', missing; end if;
  if exists (select 1 from public.coa_template_accounts where template_code = 'AZ-NAS'
              and (coalesce(name_i18n->>'az', '') = '' or coalesce(name_i18n->>'en', '') = '' or coalesce(name_i18n->>'ru', '') = '')) then
    raise exception 'FAIL an AZ-NAS row has no az/en/ru name';
  end if;
end $$;

-- 5: new chart_of_accounts columns --------------------------------------------------------------
do $$
begin
  if exists (select 1 from public.chart_of_accounts where normal_side is null or statement is null or name_i18n->>'az' is null) then
    raise exception 'FAIL an account has no normal_side, statement or az name';
  end if;
  -- Since COA-3 these accounts carry national codes (old code in legacy_code).
  if (select normal_side from public.chart_of_accounts where legacy_code = '1200') <> 'debit'
     or (select normal_side from public.chart_of_accounts where legacy_code = '2100') <> 'credit'
     or (select statement from public.chart_of_accounts where legacy_code = '4000') <> 'pnl'
     or (select statement from public.chart_of_accounts where legacy_code = '3000') <> 'balance' then
    raise exception 'FAIL normal_side/statement backfill is wrong';
  end if;
  if (select is_system from public.chart_of_accounts where code = '6000') then
    raise exception 'FAIL 6000 is unreferenced and must not be is_system';
  end if;
  -- An account added later gets the same defaults.
  insert into public.chart_of_accounts (code, name, account_type) values ('2990', 'COA1 test payable', 'liability');
  if (select normal_side || '/' || statement || '/' || (name_i18n->>'az') from public.chart_of_accounts where code = '2990')
     <> 'credit/balance/COA1 test payable' then
    raise exception 'FAIL a new account did not get normal_side/statement/name_i18n';
  end if;
end $$;

-- 6: postings read their accounts from roles (COA-2, 20261210100000_coa_roles_wiring.sql) ----------
-- Earlier tests in the suite re-apply older migrations (and with them older function versions), so
-- the COA-2 migration is applied again here (and COA-3 after it, which replaces the reports again,
-- then COA-5, which adds the founder branch to post_owner_transaction);
-- this also checks that both run twice without errors.
set local client_min_messages = warning;
\ir ../migrations/20261210100000_coa_roles_wiring.sql
\ir ../migrations/20261211100000_coa_national_chart.sql
\ir ../migrations/20261212100000_founder_1c_model.sql
\ir ../migrations/20261213100000_vat_gl_split.sql
insert into public.accounts (id, code, name, type, balance) values
  ('00000000-0000-0000-c0a1-0000000000a1', 'COA1-K', 'COA1 Kassa', 'Cash', 0)
on conflict (id) do nothing;
do $$
declare
  acc uuid := '00000000-0000-0000-c0a1-0000000000a1';
  lines_before bigint;
  tx_before bigint;
  e text;
  saved record;
begin
  -- With the role: "Digər mədaxil" posts Dr the cash box's own sub-account (COA-3: a new cash account
  -- gets one under 221) / Cr 611.01 (other_income).
  perform public.post_cash_transaction(acc, 'Mədaxil', 100, 'Digər mədaxil', 'COA-2 test');
  if (select string_agg(c.code || ':' || l.debit || '/' || l.credit, ',' order by c.code)
        from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id
        join public.journal_entries je on je.id = l.journal_entry_id
       where je.memo like '%COA-2 test%' or je.description like '%COA-2 test%' or l.line_memo like '%COA-2 test%')
     is distinct from (select c.code from public.accounts a join public.chart_of_accounts c on c.id = a.coa_id where a.id = acc and c.code like '221.%')
                      || ':100.00/0.00,611.01:0.00/100.00' then
    raise exception 'FAIL cash-in did not post <221.xx>/611.01: %', (select string_agg(c.code || ':' || l.debit || '/' || l.credit, ',')
        from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id
        join public.journal_entries je on je.id = l.journal_entry_id where je.memo like '%COA-2 test%' or je.description like '%COA-2 test%');
  end if;

  -- Without the role the posting fails with gl_role_missing:other_income and writes nothing.
  select * into saved from public.gl_account_roles where role_key = 'other_income';
  delete from public.gl_account_roles where role_key = 'other_income';
  lines_before := (select count(*) from public.journal_entry_lines);
  tx_before := (select count(*) from public.transactions);
  begin
    perform public.post_cash_transaction(acc, 'Mədaxil', 50, 'Digər mədaxil', 'COA-2 missing role');
    e := 'ok';
  exception when others then
    e := sqlerrm;
  end;
  if e <> 'gl_role_missing:other_income' then raise exception 'FAIL missing role posting: %', e; end if;
  if (select count(*) from public.journal_entry_lines) <> lines_before or (select count(*) from public.transactions) <> tx_before
     or (select balance from public.accounts where id = acc) <> 100 then
    raise exception 'FAIL a posting with a missing role wrote something';
  end if;
  insert into public.gl_account_roles (role_key, coa_id, description) values (saved.role_key, saved.coa_id, saved.description);

  -- Pointing a role at another account moves the posting there (COA-3 recodes this way).
  update public.gl_account_roles set coa_id = (select id from public.chart_of_accounts where code = '611.02') where role_key = 'other_income';
  perform public.post_cash_transaction(acc, 'Mədaxil', 30, 'Digər mədaxil', 'COA-2 moved role');
  if not exists (select 1 from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id
                   join public.journal_entries je on je.id = l.journal_entry_id
                  where c.code = '611.02' and l.credit = 30 and (je.memo like '%COA-2 moved role%' or je.description like '%COA-2 moved role%')) then
    raise exception 'FAIL the moved role did not post to 611.02';
  end if;
  update public.gl_account_roles set coa_id = saved.coa_id where role_key = 'other_income';

  -- No function in public names an account by its code any more.
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public'
                and p.prosrc ~ '''(1000|1100|1200|1300|1350|1360|1410|2100|2150|2400|2500|3000|3100|3900|4000|4100|4950|4960|4990|5000|5100|6100|6190|6250|6260)'''
                and p.proname not in ('gl_account_for_role', 'gl_account_code_for_role')) then
    raise exception 'FAIL functions still hard-code account codes';
  end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
