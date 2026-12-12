-- Checks supabase/migrations/20270110100000_cost_centers.sql (CC-1): journal lines carry Şöbə / Layihə; the backfill
-- gives the P&L lines of an expense (and of its storno) the expense's Şöbə and leaves amounts, accounts, line count
-- and the trial balance as they were; split rules add up to 100; the default Şöbə is explicit > warehouse > employee;
-- only admins and finance managers change the settings. One transaction, rolled back; the last line prints
-- ALL CHECKS PASSED.

begin;
set local client_min_messages = warning;

insert into public.roles (name, permissions, description, is_system)
select v.name, v.perms::jsonb, 'CC-1 test', false
  from (values ('CC1 test: none', '{}'), ('CC1 test: finance', '{"can_manage_finance": true}'), ('CC1 test: sales', '{"can_view_sales": true}')) as v(name, perms)
 where not exists (select 1 from public.roles r where r.name = v.name);
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0cc1-00000000000a', 'cc1-a@example.test', '{"full_name": "CC1 Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0cc1-000000000000', 'cc1-n@example.test', '{"full_name": "CC1 None", "role_name": "CC1 test: none"}'),
  ('00000000-0000-0000-0cc1-00000000000f', 'cc1-f@example.test', '{"full_name": "CC1 Finance", "role_name": "CC1 test: finance"}'),
  ('00000000-0000-0000-0cc1-000000000005', 'cc1-s@example.test', '{"full_name": "CC1 Sales", "role_name": "CC1 test: sales"}')
on conflict (id) do nothing;
update public.profiles set is_active = true,
       role_id = (select id from public.roles where lower(name) = 'admin' order by is_system desc limit 1)
 where id = '00000000-0000-0000-0cc1-00000000000a';
update public.profiles p set is_active = true, role_id = r.id
  from (values
    ('00000000-0000-0000-0cc1-000000000000'::uuid, 'CC1 test: none'),
    ('00000000-0000-0000-0cc1-00000000000f'::uuid, 'CC1 test: finance'),
    ('00000000-0000-0000-0cc1-000000000005'::uuid, 'CC1 test: sales')
  ) as v(id, role_name)
  join public.roles r on r.name = v.role_name
 where p.id = v.id;

insert into public.employee_departments (id, code, name, sort_order) values
  ('00000000-0000-0000-0cc1-0000000000d1', 'cc1_meb', 'CC1 Mebel', 900),
  ('00000000-0000-0000-0cc1-0000000000d2', 'cc1_int', 'CC1 Interyer', 901),
  ('00000000-0000-0000-0cc1-0000000000d3', 'cc1_old', 'CC1 Closed', 902);
update public.employee_departments set closed_on = current_date - 1 where id = '00000000-0000-0000-0cc1-0000000000d3';
insert into public.warehouses (id, code, name) values
  ('00000000-0000-0000-0cc1-0000000000a1', 'CC1-W1', 'CC1 Anbar'),
  ('00000000-0000-0000-0cc1-0000000000a2', 'CC1-W2', 'CC1 Anbar 2');
insert into public.employees (id, code, full_name, department_id) values
  ('00000000-0000-0000-0cc1-0000000000e1', 'CC1-E1', 'CC1 Aysel', '00000000-0000-0000-0cc1-0000000000d2');

-- An expense posted to 'expense account / cash' and its storno.
do $$
declare
  v_exp_acc uuid := (select id from public.chart_of_accounts where account_type = 'expense' and is_active and not coalesce(is_group, false) order by code limit 1);
  v_cash_acc uuid := (select id from public.chart_of_accounts where account_type = 'asset' and is_active and not coalesce(is_group, false) order by code limit 1);
begin
  if v_exp_acc is null or v_cash_acc is null then raise exception 'FAIL setup: no accounts'; end if;
  insert into public.journal_entries (id, entry_no, entry_date, source_type, posted_at, document_type, document_id)
  values ('00000000-0000-0000-0cc1-0000000000b1', 'CC1-JE-1', current_date, 'expense', now(), 'expense', '00000000-0000-0000-0cc1-0000000000c1'),
         ('00000000-0000-0000-0cc1-0000000000b2', 'CC1-JE-2', current_date, 'expense', now(), 'expense', null);
  update public.journal_entries set reversal_of = '00000000-0000-0000-0cc1-0000000000b1' where id = '00000000-0000-0000-0cc1-0000000000b2';
  insert into public.journal_entry_lines (id, journal_entry_id, coa_id, debit, credit) values
    ('00000000-0000-0000-0cc1-0000000001a1', '00000000-0000-0000-0cc1-0000000000b1', v_exp_acc, 50, 0),
    ('00000000-0000-0000-0cc1-0000000001a2', '00000000-0000-0000-0cc1-0000000000b1', v_cash_acc, 0, 50),
    ('00000000-0000-0000-0cc1-0000000001a3', '00000000-0000-0000-0cc1-0000000000b2', v_exp_acc, 0, 50),
    ('00000000-0000-0000-0cc1-0000000001a4', '00000000-0000-0000-0cc1-0000000000b2', v_cash_acc, 50, 0);
  insert into public.expenses (id, code, category, amount, department_id, journal_entry_id)
  values ('00000000-0000-0000-0cc1-0000000000c1', 'CC1-XR-1', 'CC1', 50, '00000000-0000-0000-0cc1-0000000000d1', '00000000-0000-0000-0cc1-0000000000b1');
end
$$;
set constraints all immediate;
set constraints all deferred;

create temp table cc1_tb_before on commit drop as
  select coa_id, sum(debit) d, sum(credit) c, count(*) n from public.journal_entry_lines group by coa_id;

do $$
declare
  meb uuid := '00000000-0000-0000-0cc1-0000000000d1';
  v_n int;
begin
  -- 1. Columns, tables and the default setting exist.
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'journal_entry_lines'
       and column_name in ('department_id', 'project_id')) <> 2 then raise exception 'FAIL 1 journal line columns'; end if;
  if to_regclass('public.projects') is null or to_regclass('public.cost_split_rule_lines') is null then raise exception 'FAIL 1 tables'; end if;
  if (select value->'required' from public.system_settings where key = 'cost_centers')
     <> '{"expense": true, "purchase": true, "sale": true, "cash": false, "bank": false}'::jsonb then raise exception 'FAIL 1 default setting'; end if;

  -- 2. Backfill: the two expense-account lines (posting and storno) get the Şöbə; cash lines do not.
  v_n := public.cc_backfill_expense_departments();
  if v_n <> 2 then raise exception 'FAIL 2 backfilled % lines, expected 2', v_n; end if;
  if (select count(*) from public.journal_entry_lines where id in ('00000000-0000-0000-0cc1-0000000001a1', '00000000-0000-0000-0cc1-0000000001a3') and department_id = meb) <> 2
    then raise exception 'FAIL 2 expense lines'; end if;
  if exists (select 1 from public.journal_entry_lines where id in ('00000000-0000-0000-0cc1-0000000001a2', '00000000-0000-0000-0cc1-0000000001a4') and department_id is not null)
    then raise exception 'FAIL 2 balance-sheet line got a Şöbə'; end if;
  if public.cc_backfill_expense_departments() <> 0 then raise exception 'FAIL 2 second run changed lines'; end if;
end
$$;

-- 3. Trial balance, line count and per-account totals are unchanged.
do $$
begin
  if exists (
    select 1 from (select coa_id, sum(debit) d, sum(credit) c, count(*) n from public.journal_entry_lines group by coa_id) a
    full join cc1_tb_before b using (coa_id)
    where a.d is distinct from b.d or a.c is distinct from b.c or a.n is distinct from b.n)
  then raise exception 'FAIL 3 trial balance changed'; end if;
end
$$;
set constraints all immediate;
set constraints all deferred;

-- 4. Default Şöbə: explicit > warehouse > employee's unit > null; closed units are skipped.
do $$
declare
  meb uuid := '00000000-0000-0000-0cc1-0000000000d1';
  int_ uuid := '00000000-0000-0000-0cc1-0000000000d2';
  old uuid := '00000000-0000-0000-0cc1-0000000000d3';
  w1 uuid := '00000000-0000-0000-0cc1-0000000000a1';
  w2 uuid := '00000000-0000-0000-0cc1-0000000000a2';
  e1 uuid := '00000000-0000-0000-0cc1-0000000000e1';
begin
  update public.warehouses set department_id = meb where id = w1;
  update public.warehouses set department_id = old where id = w2;
  if public.cc_resolve_department(w1, e1, old) <> old then raise exception 'FAIL 4 explicit'; end if;
  if public.cc_resolve_department(w1, e1, null) <> meb then raise exception 'FAIL 4 warehouse'; end if;
  if public.cc_resolve_department(null, e1, null) <> int_ then raise exception 'FAIL 4 employee'; end if;
  if public.cc_resolve_department(w2, e1, null) <> int_ then raise exception 'FAIL 4 closed warehouse unit not skipped'; end if;
  if public.cc_resolve_department(null, null, null) is not null then raise exception 'FAIL 4 null'; end if;
end
$$;

-- 5. Split rule lines add up to 100 at commit.
do $$
declare
  v_rule uuid;
begin
  insert into public.cost_split_rules (name) values ('CC1 Ofis') returning id into v_rule;
  insert into public.cost_split_rule_lines (rule_id, department_id, percent) values
    (v_rule, '00000000-0000-0000-0cc1-0000000000d1', 60), (v_rule, '00000000-0000-0000-0cc1-0000000000d2', 30);
  begin
    set constraints all immediate;
    raise exception 'FAIL 5 90%% accepted';
  exception when check_violation then null;
  end;
  update public.cost_split_rule_lines set percent = 40 where rule_id = v_rule and percent = 30;
  set constraints all immediate;
  set constraints all deferred;
end
$$;

-- 6. Finance manager: settings, warehouse Şöbə, split rule, projects.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0cc1-00000000000f", "role": "authenticated"}', true);
do $$
declare
  v_id uuid;
  r jsonb;
begin
  r := public.cc_save_settings('{"expense": true, "purchase": false, "sale": true, "cash": true, "bank": "x"}'::jsonb);
  if r <> '{"expense": true, "purchase": false, "sale": true, "cash": true, "bank": false}'::jsonb then raise exception 'FAIL 6 settings %', r; end if;
  perform public.cc_set_warehouse_department('00000000-0000-0000-0cc1-0000000000a2', '00000000-0000-0000-0cc1-0000000000d2');
  perform public.cc_set_warehouse_department('00000000-0000-0000-0cc1-0000000000a2', null);
  v_id := public.cc_save_split_rule(null, 'CC1 Icare', true, '[{"department_id": "00000000-0000-0000-0cc1-0000000000d1", "percent": 33.33},
    {"department_id": "00000000-0000-0000-0cc1-0000000000d2", "percent": 66.67}]'::jsonb);
  if (select count(*) from public.cost_split_rule_lines where rule_id = v_id) <> 2 then raise exception 'FAIL 6 rule lines'; end if;
  perform public.cc_save_split_rule(v_id, 'CC1 Icare 2', false, '[{"department_id": "00000000-0000-0000-0cc1-0000000000d2", "percent": 100}]'::jsonb);
  if (select count(*) from public.cost_split_rule_lines where rule_id = v_id) <> 1 then raise exception 'FAIL 6 rule lines replaced'; end if;
  begin
    perform public.cc_save_split_rule(v_id, 'CC1 Icare 2', true, '[{"department_id": "00000000-0000-0000-0cc1-0000000000d2", "percent": 99}]'::jsonb);
    raise exception 'FAIL 6 99%% accepted';
  exception when check_violation then null;
  end;
  insert into public.projects (code, name) values ('CC1-P1', 'CC1 Layihe');
  begin
    insert into public.projects (code, name) values (' cc1-p1 ', 'Dup');
    raise exception 'FAIL 6 duplicate code';
  exception when unique_violation then null;
  end;
end
$$;
reset role;

-- 7. A sales user sees projects but cannot write; a user without permissions sees nothing and is refused.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0cc1-000000000005", "role": "authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.projects where code = 'CC1-P1') then raise exception 'FAIL 7 sales cannot see projects'; end if;
  begin
    insert into public.projects (code, name) values ('CC1-P2', 'x');
    raise exception 'FAIL 7 sales inserted a project';
  exception when insufficient_privilege then null;
  end;
end
$$;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0cc1-000000000000", "role": "authenticated"}', true);
do $$
begin
  if exists (select 1 from public.projects) then raise exception 'FAIL 7 no-permission user sees projects'; end if;
  begin
    perform public.cc_save_settings('{}'::jsonb);
    raise exception 'FAIL 7 settings saved';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.cc_set_warehouse_department('00000000-0000-0000-0cc1-0000000000a1', null);
    raise exception 'FAIL 7 warehouse changed';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.cc_save_split_rule(null, 'x', true, '[]'::jsonb);
    raise exception 'FAIL 7 rule saved';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.cc_backfill_expense_departments();
    raise exception 'FAIL 7 backfill callable';
  exception when insufficient_privilege then null;
  end;
end
$$;
reset role;

-- 8. Admin is allowed too.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0cc1-00000000000a", "role": "authenticated"}', true);
do $$
begin
  perform public.cc_set_warehouse_department('00000000-0000-0000-0cc1-0000000000a1', null);
end
$$;
reset role;

select 'ALL CHECKS PASSED';
rollback;
