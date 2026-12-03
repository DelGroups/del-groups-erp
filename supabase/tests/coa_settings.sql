-- Checks supabase/migrations/20261214100000_coa_settings.sql (COA-4) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Permissions (admin and finance manager write, a finance viewer cannot even read the page's chart), the
-- chart with balances, next-code generation, add / rename / deactivate / reactivate of sub-accounts only,
-- no deactivation with a balance, a role or a cash/bank account, the role change type check and reason,
-- and an audit row for every write.

begin;

set local client_min_messages = warning;
\ir ../migrations/20261214100000_coa_settings.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c04-00000000000a', 'coa4-a@example.test', '{"full_name": "Arzu Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0c04-00000000000f', 'coa4-f@example.test', '{"full_name": "Fərid Maliyyə"}'),
  ('00000000-0000-0000-0c04-00000000000b', 'coa4-v@example.test', '{"full_name": "Vəfa Baxış"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0c04-0000000000f1', 'COA4 finance', '{"can_manage_finance": true, "can_view_finance": true}', '{}'),
  ('00000000-0000-0000-0c04-0000000000f2', 'COA4 viewer', '{"can_view_finance": true}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c04-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0c04-0000000000f1', is_active = true where id = '00000000-0000-0000-0c04-00000000000f';
update public.profiles set role_id = '00000000-0000-0000-0c04-0000000000f2', is_active = true where id = '00000000-0000-0000-0c04-00000000000b';

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.coa(p text) returns uuid language sql as $$ select id from public.chart_of_accounts where code = p $$;
create or replace function pg_temp.audits(p_op text) returns bigint language sql as $$
  select count(*) from public.audit_logs where new_values_json ->> 'operation' = p_op
$$;
-- Expects p_sql to fail with a message starting with p_code (or SQLSTATE 42501 for 'forbidden').
create or replace function pg_temp.refused(p_sql text, p_code text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL not refused (%): %', p_code, p_sql;
exception
  when insufficient_privilege then
    if p_code <> 'forbidden' then raise exception 'FAIL % refused as forbidden, expected %', p_sql, p_code; end if;
  when others then
    if sqlerrm like 'FAIL%' then raise; end if;
    if p_code = 'forbidden' or sqlerrm not like p_code || '%' then raise exception 'FAIL % gave "%", expected %', p_sql, sqlerrm, p_code; end if;
end $$;

create temp table c4 (k text primary key, id uuid);

-- 1. Who may read and write.
do $$
begin
  perform pg_temp.as_user('00000000-0000-0000-0c04-00000000000b');
  perform pg_temp.refused('select count(*) from public.coa_settings_chart()', 'forbidden');
  perform pg_temp.refused(format('select public.coa_add_subaccount(%L, ''{"az":"x"}'')', pg_temp.coa('241')), 'forbidden');
  perform pg_temp.refused(format('select public.coa_set_role_account(''vat_input'', %L, ''x'')', pg_temp.coa('241.01')), 'forbidden');
  perform pg_temp.refused(format('select public.coa_rename_subaccount(%L, ''{"az":"x"}'')', pg_temp.coa('241.01')), 'forbidden');
  perform pg_temp.refused(format('select public.coa_set_subaccount_active(%L, false)', pg_temp.coa('241.01')), 'forbidden');

  perform pg_temp.as_user('00000000-0000-0000-0c04-00000000000f');
  if (select count(*) from public.coa_settings_chart()) <> (select count(*) from public.chart_of_accounts) then
    raise exception 'FAIL the chart misses accounts';
  end if;
  if not exists (select 1 from public.coa_settings_chart() where code = '241.01' and 'vat_input' = any(roles)) then
    raise exception 'FAIL roles not listed on 241.01';
  end if;
end $$;

-- 2. Add: next free code under a 3-digit account; names az / en / ru (en, ru fall back to az); audit.
do $$
declare v jsonb; v_next text := public._coa_next_subaccount_code('241'); v_id uuid; v_audit bigint := pg_temp.audits('coa_add_subaccount');
begin
  v := public.coa_add_subaccount(pg_temp.coa('241'), '{"az": "Test ƏDV", "en": "Test VAT", "ru": "Тест НДС"}');
  if v ->> 'code' <> v_next then raise exception 'FAIL code % (expected %)', v ->> 'code', v_next; end if;
  v_id := (v ->> 'id')::uuid;
  if (select name_i18n from public.chart_of_accounts where id = v_id) <> '{"az": "Test ƏDV", "en": "Test VAT", "ru": "Тест НДС"}'::jsonb
     or (select name from public.chart_of_accounts where id = v_id) <> 'Test ƏDV' then
    raise exception 'FAIL names not saved';
  end if;
  if (select (account_type, normal_side, statement, parent_id, is_group, is_active, is_system)
        from public.chart_of_accounts where id = v_id)
     is distinct from (select (account_type, normal_side, statement, id, false, true, false) from public.chart_of_accounts where code = '241') then
    raise exception 'FAIL the new sub-account does not copy its parent';
  end if;
  insert into c4 values ('a', v_id);

  v := public.coa_add_subaccount(pg_temp.coa('241'), '{"az": "Test ƏDV 2"}');
  if v ->> 'code' <> '241.' || lpad((split_part(v_next, '.', 2)::int + 1)::text, 2, '0') then raise exception 'FAIL second code %', v ->> 'code'; end if;
  if (select name_i18n from public.chart_of_accounts where id = (v ->> 'id')::uuid) <> '{"az": "Test ƏDV 2", "en": "Test ƏDV 2", "ru": "Test ƏDV 2"}'::jsonb then
    raise exception 'FAIL en / ru do not fall back to az';
  end if;
  insert into c4 values ('b', (v ->> 'id')::uuid);
  if pg_temp.audits('coa_add_subaccount') <> v_audit + 2 then raise exception 'FAIL add not audited'; end if;
  -- A liability sub-account for the type check below.
  v := public.coa_add_subaccount(pg_temp.coa('521'), '{"az": "Test öhdəlik"}');
  insert into c4 values ('liab', (v ->> 'id')::uuid);

  perform pg_temp.refused(format('select public.coa_add_subaccount(%L, ''{"az":"x"}'')', pg_temp.coa('24')), 'coa_parent_not_account');
  perform pg_temp.refused(format('select public.coa_add_subaccount(%L, ''{"az":"x"}'')', pg_temp.coa('241.01')), 'coa_parent_not_account');
  perform pg_temp.refused(format('select public.coa_add_subaccount(%L, ''{"en":"x"}'')', pg_temp.coa('241')), 'coa_name_required');
  perform pg_temp.refused(format('select public.coa_add_subaccount(%L, ''{"az":"x"}'')', gen_random_uuid()), 'coa_not_found');
end $$;

-- 3. Rename: sub-accounts only; audit.
do $$
declare v_id uuid := (select id from c4 where k = 'a'); v_audit bigint := pg_temp.audits('coa_rename_subaccount');
begin
  perform public.coa_rename_subaccount(v_id, '{"az": "Yeni ad", "en": "New name", "ru": "Новое имя"}');
  if (select name || '|' || (name_i18n ->> 'ru') from public.chart_of_accounts where id = v_id) <> 'Yeni ad|Новое имя' then
    raise exception 'FAIL rename';
  end if;
  if pg_temp.audits('coa_rename_subaccount') <> v_audit + 1 then raise exception 'FAIL rename not audited'; end if;
  perform pg_temp.refused(format('select public.coa_rename_subaccount(%L, ''{"az":"x"}'')', pg_temp.coa('241')), 'coa_read_only');
  perform pg_temp.refused(format('select public.coa_rename_subaccount(%L, ''{"az":"x"}'')', pg_temp.coa('2')), 'coa_read_only');
end $$;

-- 4. Role change: same type and side only, active sub-account, reason; audit.
do $$
declare v jsonb; v_old uuid := (select coa_id from public.gl_account_roles where role_key = 'vat_input'); v_audit bigint := pg_temp.audits('coa_set_role_account');
begin
  perform pg_temp.refused(format('select public.coa_set_role_account(''vat_input'', %L, '' '')', (select id from c4 where k = 'a')), 'coa_reason_required');
  perform pg_temp.refused(format('select public.coa_set_role_account(''vat_input'', %L, ''x'')', (select id from c4 where k = 'liab')), 'coa_role_type');
  perform pg_temp.refused(format('select public.coa_set_role_account(''vat_input'', %L, ''x'')', pg_temp.coa('241')), 'coa_role_target');
  perform pg_temp.refused(format('select public.coa_set_role_account(''no_such_role'', %L, ''x'')', (select id from c4 where k = 'a')), 'coa_role_not_found');

  v := public.coa_set_role_account('vat_input', (select id from c4 where k = 'a'), 'COA4 test');
  if (select coa_id from public.gl_account_roles where role_key = 'vat_input') <> (select id from c4 where k = 'a') then
    raise exception 'FAIL role not moved';
  end if;
  if pg_temp.audits('coa_set_role_account') <> v_audit + 1
     or not exists (select 1 from public.audit_logs where new_values_json ->> 'operation' = 'coa_set_role_account' and new_values_json ->> 'reason' = 'COA4 test'
                    and (old_values_json ->> 'coa_id')::uuid = v_old) then
    raise exception 'FAIL role change not audited with reason and old account';
  end if;
  insert into c4 values ('old_vat_input', v_old);
end $$;

-- 5. Deactivate: not with a role, a balance or a cash/bank account; reactivate; read-only groups.
do $$
declare v_a uuid := (select id from c4 where k = 'a'); v_b uuid := (select id from c4 where k = 'b'); v_audit bigint := pg_temp.audits('coa_set_subaccount_active');
begin
  perform pg_temp.refused(format('select public.coa_set_subaccount_active(%L, false)', v_a), 'coa_has_role');
  perform public.coa_set_role_account('vat_input', (select id from c4 where k = 'old_vat_input'), 'COA4 back');

  -- A balance on B: 10 on B against the liability test account.
  perform public.create_journal_entry(jsonb_build_object('source_type', 'manual', 'idempotency_key', 'coa4-balance', 'memo', 'COA4',
    'lines', jsonb_build_array(
      jsonb_build_object('account_code', (select code from public.chart_of_accounts where id = v_b), 'debit', 10, 'credit', 0),
      jsonb_build_object('account_code', (select code from public.chart_of_accounts where id = (select id from c4 where k = 'liab')), 'debit', 0, 'credit', 10))));
  if (select debit - credit from public.coa_settings_chart() where id = v_b) <> 10 or (select line_count from public.coa_settings_chart() where id = v_b) <> 1 then
    raise exception 'FAIL chart balance / line count of B';
  end if;
  if (select debit - credit from public.coa_settings_chart((select public.journal_entry_date(je) - 1 from public.journal_entries je where je.idempotency_key = 'coa4-balance')) where id = v_b) <> 0 then
    raise exception 'FAIL the as-of date does not cut the balance';
  end if;
  perform pg_temp.refused(format('select public.coa_set_subaccount_active(%L, false)', v_b), 'coa_has_balance');

  -- A cash/bank account on A.
  insert into public.accounts (id, code, name, type, balance, coa_id) values
    ('00000000-0000-0000-0c04-0000000000a1', 'COA4-K', 'COA4 Kassa', 'Kassa', 0, v_a);
  perform pg_temp.refused(format('select public.coa_set_subaccount_active(%L, false)', v_a), 'coa_has_cash_account');
  delete from public.accounts where id = '00000000-0000-0000-0c04-0000000000a1';

  perform public.coa_set_subaccount_active(v_a, false);
  if (select is_active from public.chart_of_accounts where id = v_a) then raise exception 'FAIL not deactivated'; end if;
  perform pg_temp.refused(format('select public.coa_set_role_account(''vat_input'', %L, ''x'')', v_a), 'coa_role_target');
  if (public.coa_set_subaccount_active(v_a, false) ->> 'changed')::boolean then raise exception 'FAIL repeated deactivate changed something'; end if;
  perform public.coa_set_subaccount_active(v_a, true);
  if not (select is_active from public.chart_of_accounts where id = v_a) then raise exception 'FAIL not reactivated'; end if;
  if pg_temp.audits('coa_set_subaccount_active') <> v_audit + 2 then raise exception 'FAIL activity not audited'; end if;

  perform pg_temp.refused(format('select public.coa_set_subaccount_active(%L, false)', pg_temp.coa('241')), 'coa_read_only');
end $$;

-- 6. The admin may write too.
do $$
begin
  perform pg_temp.as_user('00000000-0000-0000-0c04-00000000000a');
  perform public.coa_rename_subaccount((select id from c4 where k = 'b'), '{"az": "Admin adı"}');
end $$;

-- 7. Privileges: helpers closed, the page's functions for signed-in users only.
do $$
begin
  if has_function_privilege('authenticated', 'public._coa_settings_check()', 'execute')
     or has_function_privilege('authenticated', 'public._coa_settings_allowed()', 'execute')
     or has_function_privilege('authenticated', 'public._coa_names(jsonb)', 'execute') then
    raise exception 'FAIL a helper is open to authenticated';
  end if;
  if has_function_privilege('anon', 'public.coa_settings_chart(date)', 'execute')
     or has_function_privilege('anon', 'public.coa_add_subaccount(uuid,jsonb)', 'execute')
     or has_function_privilege('anon', 'public.coa_set_role_account(text,uuid,text)', 'execute') then
    raise exception 'FAIL open to anon';
  end if;
end $$;

rollback;
select 'ALL CHECKS PASSED';
