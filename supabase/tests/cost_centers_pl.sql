-- Checks supabase/migrations/20270112100000_cost_centers_pl.sql (CC-3): the P&L by Şöbə / Layihə. The columns add up to
-- the existing P&L (get_gl_pl_summary) exactly, section by section; P&L lines with no Şöbə are counted in the "not
-- assigned" column; a unit filter takes its child units (employee_departments.parent_id); the drill-down returns the
-- lines of one cell; a unit head sees only the units they head and the ones under them; a user with no finance right
-- and no head position is refused. One transaction, rolled back; the last line prints ALL CHECKS PASSED.

begin;
set local client_min_messages = warning;

insert into public.roles (name, permissions, description, is_system)
select 'CC3 test: none', '{}'::jsonb, 'CC-3 test', false
 where not exists (select 1 from public.roles r where r.name = 'CC3 test: none');
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0cc3-000000000001', 'cc3-h@example.test', '{"full_name": "CC3 Head", "role_name": "CC3 test: none"}'),
  ('00000000-0000-0000-0cc3-000000000002', 'cc3-n@example.test', '{"full_name": "CC3 None", "role_name": "CC3 test: none"}')
on conflict (id) do nothing;

-- Units: Parent > Child > Grandchild, and Other beside them.
insert into public.employee_departments (id, code, name, sort_order, parent_id) values
  ('00000000-0000-0000-0cc3-0000000000d1', 'cc3_par', 'CC3 Parent', 900, null),
  ('00000000-0000-0000-0cc3-0000000000d4', 'cc3_oth', 'CC3 Other', 903, null);
insert into public.employee_departments (id, code, name, sort_order, parent_id) values
  ('00000000-0000-0000-0cc3-0000000000d2', 'cc3_chi', 'CC3 Child', 901, '00000000-0000-0000-0cc3-0000000000d1');
insert into public.employee_departments (id, code, name, sort_order, parent_id) values
  ('00000000-0000-0000-0cc3-0000000000d3', 'cc3_gra', 'CC3 Grandchild', 902, '00000000-0000-0000-0cc3-0000000000d2');
insert into public.projects (id, code, name) values ('00000000-0000-0000-0cc3-0000000000a9', 'CC3-P1', 'CC3 Layihə');

-- The head user heads Child (so sees Child and Grandchild); the other user heads nothing.
insert into public.employees (id, code, full_name, department_id) values
  ('00000000-0000-0000-0cc3-0000000000e1', 'CC3-E1', 'CC3 Head', '00000000-0000-0000-0cc3-0000000000d2');
insert into public.org_positions (id, department_id, title, is_head) values
  ('00000000-0000-0000-0cc3-0000000000b1', '00000000-0000-0000-0cc3-0000000000d2', 'CC3 Head of Child', true);
insert into public.org_assignments (position_id, employee_id, start_date) values
  ('00000000-0000-0000-0cc3-0000000000b1', '00000000-0000-0000-0cc3-0000000000e1', current_date - 30);
update public.profiles p set is_active = true, role_id = r.id,
       employee_id = case when p.id = '00000000-0000-0000-0cc3-000000000001' then '00000000-0000-0000-0cc3-0000000000e1'::uuid end
  from public.roles r
 where r.name = 'CC3 test: none'
   and p.id in ('00000000-0000-0000-0cc3-000000000001', '00000000-0000-0000-0cc3-000000000002');
set constraints all immediate;
set constraints all deferred;

create temp table cc3_acc on commit drop as
  select
    (select id from public.chart_of_accounts c where public._cc_pl_section(c.code, c.account_type) = 'expense' and is_active and not coalesce(is_group, false) order by code limit 1) as exp,
    (select id from public.chart_of_accounts c where public._cc_pl_section(c.code, c.account_type) = 'revenue' and is_active and not coalesce(is_group, false) order by code limit 1) as rev,
    (select id from public.chart_of_accounts c where public._cc_pl_section(c.code, c.account_type) = 'cogs' and is_active and not coalesce(is_group, false) order by code limit 1) as cogs,
    (select id from public.chart_of_accounts where statement = 'balance' and account_type = 'asset' and is_active and not coalesce(is_group, false) order by code limit 1) as cash;

do $$
declare
  a record;
  par uuid := '00000000-0000-0000-0cc3-0000000000d1';
  chi uuid := '00000000-0000-0000-0cc3-0000000000d2';
  gra uuid := '00000000-0000-0000-0cc3-0000000000d3';
  oth uuid := '00000000-0000-0000-0cc3-0000000000d4';
  proj uuid := '00000000-0000-0000-0cc3-0000000000a9';
  d0 date := '2098-02-01';
  d1 date := '2098-02-28';
  s jsonb;
  v numeric;
  v_n int;
  v_ok boolean;
begin
  select * into a from cc3_acc;
  if a.exp is null or a.rev is null or a.cogs is null or a.cash is null then raise exception 'FAIL setup: no accounts'; end if;
  if exists (select 1 from public.journal_entries je where public.journal_entry_date(je) between d0 and d1)
  then raise exception 'FAIL setup: the test period already has entries'; end if;

  -- Manual entries (no document): only the lines' own Şöbə / Layihə are kept.
  perform public.create_journal_entry(jsonb_build_object('entry_date', '2098-02-10', 'description', 'CC3 revenue',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.cash, 'debit', 150, 'credit', 0),
      jsonb_build_object('coa_id', a.rev, 'debit', 0, 'credit', 100, 'department_id', chi, 'project_id', proj),
      jsonb_build_object('coa_id', a.rev, 'debit', 0, 'credit', 40, 'department_id', oth),
      jsonb_build_object('coa_id', a.rev, 'debit', 0, 'credit', 10))));
  perform public.create_journal_entry(jsonb_build_object('entry_date', '2098-02-12', 'description', 'CC3 costs',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 30, 'credit', 0, 'department_id', gra),
      jsonb_build_object('coa_id', a.exp, 'debit', 5, 'credit', 0),
      jsonb_build_object('coa_id', a.cogs, 'debit', 20, 'credit', 0, 'department_id', par),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 55))));
  -- Outside the period: never counted.
  perform public.create_journal_entry(jsonb_build_object('entry_date', '2098-03-01', 'description', 'CC3 next month',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 7, 'credit', 0, 'department_id', chi),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 7))));

  -- 1. The columns add up to the existing P&L, section by section, for both dimensions.
  s := public.get_gl_pl_summary(d0, d1);
  if (s->>'total_revenue')::numeric <> 150 or (s->>'total_expenses')::numeric <> 35 or (s->>'total_cogs')::numeric <> 20
  then raise exception 'FAIL 1 setup totals (%)', s; end if;
  for v_ok in select true union all select false loop
    if (select coalesce(sum(amount), 0) from public.cc_pl_by_dimension(d0, d1, case when v_ok then 'department' else 'project' end) where section = 'revenue') <> (s->>'total_revenue')::numeric
       or (select coalesce(sum(amount), 0) from public.cc_pl_by_dimension(d0, d1, case when v_ok then 'department' else 'project' end) where section = 'expense') <> (s->>'total_expenses')::numeric
       or (select coalesce(sum(amount), 0) from public.cc_pl_by_dimension(d0, d1, case when v_ok then 'department' else 'project' end) where section = 'cogs') <> (s->>'total_cogs')::numeric
    then raise exception 'FAIL 1 columns <> P&L total (dimension department=%)', v_ok; end if;
  end loop;
  -- And over all time, on whatever else the database holds.
  s := public.get_gl_pl_summary('1900-01-01', '2200-01-01');
  if (select coalesce(sum(amount), 0) from public.cc_pl_by_dimension('1900-01-01', '2200-01-01') where section = 'revenue') <> (s->>'total_revenue')::numeric
     or (select coalesce(sum(amount), 0) from public.cc_pl_by_dimension('1900-01-01', '2200-01-01') where section = 'expense') <> (s->>'total_expenses')::numeric
     or (select coalesce(sum(amount), 0) from public.cc_pl_by_dimension('1900-01-01', '2200-01-01') where section = 'cogs') <> (s->>'total_cogs')::numeric
  then raise exception 'FAIL 1 all-time columns <> P&L total'; end if;

  -- 2. Lines with no Şöbə are in the "not assigned" column.
  if (select sum(amount) from public.cc_pl_by_dimension(d0, d1) where dimension_id is null and section = 'revenue') <> 10
     or (select sum(amount) from public.cc_pl_by_dimension(d0, d1) where dimension_id is null and section = 'expense') <> 5
     or exists (select 1 from public.cc_pl_by_dimension(d0, d1) where dimension_id is null and section = 'cogs')
  then raise exception 'FAIL 2 not-assigned column'; end if;
  if (select sum(amount) from public.cc_pl_by_dimension(d0, d1, 'project') where dimension_id = proj) <> 100
     or (select sum(amount) from public.cc_pl_by_dimension(d0, d1, 'project') where dimension_id is null and section = 'revenue') <> 50
  then raise exception 'FAIL 2 project columns'; end if;
  if (select max(dimension_name) from public.cc_pl_by_dimension(d0, d1) where dimension_id = chi) <> 'CC3 Child'
  then raise exception 'FAIL 2 column name'; end if;

  -- 3. A unit filter takes the units under it.
  if (select sum(amount) from public.cc_pl_by_dimension(d0, d1, 'department', par) where section = 'revenue') <> 100
     or (select sum(amount) from public.cc_pl_by_dimension(d0, d1, 'department', par) where section = 'expense') <> 30
     or (select sum(amount) from public.cc_pl_by_dimension(d0, d1, 'department', par) where section = 'cogs') <> 20
     or exists (select 1 from public.cc_pl_by_dimension(d0, d1, 'department', par) where dimension_id is null or dimension_id = oth)
  then raise exception 'FAIL 3 parent takes child and grandchild'; end if;
  if (select count(distinct dimension_id) from public.cc_pl_by_dimension(d0, d1, 'department', chi)) <> 2
     or exists (select 1 from public.cc_pl_by_dimension(d0, d1, 'department', chi) where dimension_id = par)
  then raise exception 'FAIL 3 child takes grandchild, not parent'; end if;
  if (select sum(amount) from public.cc_pl_by_dimension(d0, d1, 'department', null, proj)) <> 100
  then raise exception 'FAIL 3 project filter'; end if;

  -- 4. Drill-down: the lines of one cell, of a not-assigned cell, of a whole column.
  select count(*), sum(amount) into v_n, v from public.cc_pl_cell_lines(d0, d1, 'department', chi, false, 'revenue', a.rev);
  if v_n <> 1 or v <> 100 then raise exception 'FAIL 4 cell lines (%, %)', v_n, v; end if;
  select count(*), sum(amount) into v_n, v from public.cc_pl_cell_lines(d0, d1, 'department', null, true, 'expense');
  if v_n <> 1 or v <> 5 then raise exception 'FAIL 4 not-assigned cell (%, %)', v_n, v; end if;
  select count(*) into v_n from public.cc_pl_cell_lines(d0, d1, 'department', null, false);
  if v_n <> 6 then raise exception 'FAIL 4 every line of the period (%)', v_n; end if;
  if exists (select 1 from public.cc_pl_cell_lines(d0, d1, 'department', null, false) where entry_no is null or description is null)
  then raise exception 'FAIL 4 entry number and description'; end if;

  -- 5. A unit head sees only their units; a user with no right and no head position is refused.
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0cc3-000000000001","role":"authenticated"}', true);
  if exists (select 1 from public.cc_pl_by_dimension(d0, d1) where dimension_id is null or dimension_id not in (chi, gra))
  then raise exception 'FAIL 5 head sees other units'; end if;
  if (select sum(amount) from public.cc_pl_by_dimension(d0, d1) where section = 'revenue') <> 100
     or (select sum(amount) from public.cc_pl_by_dimension(d0, d1) where section = 'expense') <> 30
  then raise exception 'FAIL 5 head sees their units'; end if;
  if exists (select 1 from public.cc_pl_cell_lines(d0, d1, 'department', null, false) where department_name not in ('CC3 Child', 'CC3 Grandchild'))
  then raise exception 'FAIL 5 head drill-down leaks'; end if;
  -- Asking for a unit outside their scope gives nothing.
  if exists (select 1 from public.cc_pl_by_dimension(d0, d1, 'department', oth))
  then raise exception 'FAIL 5 head filter outside scope'; end if;

  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0cc3-000000000002","role":"authenticated"}', true);
  begin
    perform 1 from public.cc_pl_by_dimension(d0, d1);
    raise exception 'FAIL 5 no right accepted';
  exception when insufficient_privilege then
    if sqlerrm <> 'costCenters.errors.reportForbidden' then raise; end if;
  end;
  perform set_config('request.jwt.claims', '', true);

  -- 6. Bad input.
  begin
    perform 1 from public.cc_pl_by_dimension(d1, d0);
    raise exception 'FAIL 6 reversed period accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform 1 from public.cc_pl_by_dimension(d0, d1, 'warehouse');
    raise exception 'FAIL 6 unknown dimension accepted';
  exception when invalid_parameter_value then null;
  end;

  -- 7. Grants: the report to signed-in users only, the helpers to nobody but the server.
  if has_function_privilege('anon', 'public.cc_pl_by_dimension(date,date,text,uuid,uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.cc_pl_by_dimension(date,date,text,uuid,uuid)', 'execute')
     or has_function_privilege('anon', 'public.cc_pl_cell_lines(date,date,text,uuid,boolean,text,uuid,uuid,uuid,integer)', 'execute')
     or has_function_privilege('authenticated', 'public._cc_pl_lines(date,date,uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._cc_pl_scope()', 'execute')
     or has_function_privilege('authenticated', 'public._cc_pl_section(text,text)', 'execute')
  then raise exception 'FAIL 7 grants'; end if;
end;
$$;

select 'ALL CHECKS PASSED';
rollback;
