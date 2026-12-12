-- Checks supabase/migrations/20270114100000_budget_cycle.sql (B1): the yearly budget cycle. A unit head edits only the
-- requests of their own unit; the CEO (can_approve_budget) approves, cuts (the original stays) and returns (a reason is
-- required); cycle and request statuses move only along the allowed paths; every action writes a history row; last
-- year's actuals in the grid equal the CC-3 P&L of that unit for each month; nobody else gets in; grants. One
-- transaction, rolled back; the last line prints ALL CHECKS PASSED.

begin;
set local client_min_messages = warning;

insert into public.roles (name, permissions, description, is_system)
select v.name, v.perms::jsonb, 'B1 test', false
  from (values ('B1 test: none', '{}'), ('B1 test: finance', '{"can_manage_finance": true}'), ('B1 test: ceo', '{"can_approve_budget": true}')) as v(name, perms)
 where not exists (select 1 from public.roles r where r.name = v.name);
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0b01-000000000001', 'b1-ha@example.test', '{"full_name": "B1 Head A", "role_name": "B1 test: none"}'),
  ('00000000-0000-0000-0b01-000000000002', 'b1-hb@example.test', '{"full_name": "B1 Head B", "role_name": "B1 test: none"}'),
  ('00000000-0000-0000-0b01-000000000003', 'b1-f@example.test', '{"full_name": "B1 Finance", "role_name": "B1 test: finance"}'),
  ('00000000-0000-0000-0b01-000000000004', 'b1-c@example.test', '{"full_name": "B1 CEO", "role_name": "B1 test: ceo"}'),
  ('00000000-0000-0000-0b01-000000000005', 'b1-n@example.test', '{"full_name": "B1 None", "role_name": "B1 test: none"}')
on conflict (id) do nothing;

insert into public.employee_departments (id, code, name, sort_order) values
  ('00000000-0000-0000-0b01-0000000000d1', 'b1_a', 'B1 Unit A', 900),
  ('00000000-0000-0000-0b01-0000000000d2', 'b1_b', 'B1 Unit B', 901);
insert into public.employees (id, code, full_name, department_id) values
  ('00000000-0000-0000-0b01-0000000000e1', 'B1-E1', 'B1 Head A', '00000000-0000-0000-0b01-0000000000d1'),
  ('00000000-0000-0000-0b01-0000000000e2', 'B1-E2', 'B1 Head B', '00000000-0000-0000-0b01-0000000000d2');
insert into public.org_positions (id, department_id, title, is_head) values
  ('00000000-0000-0000-0b01-0000000000b1', '00000000-0000-0000-0b01-0000000000d1', 'B1 Head of A', true),
  ('00000000-0000-0000-0b01-0000000000b2', '00000000-0000-0000-0b01-0000000000d2', 'B1 Head of B', true);
insert into public.org_assignments (position_id, employee_id, start_date) values
  ('00000000-0000-0000-0b01-0000000000b1', '00000000-0000-0000-0b01-0000000000e1', current_date - 30),
  ('00000000-0000-0000-0b01-0000000000b2', '00000000-0000-0000-0b01-0000000000e2', current_date - 30);
update public.profiles p set is_active = true, role_id = r.id,
       employee_id = case p.id when '00000000-0000-0000-0b01-000000000001' then '00000000-0000-0000-0b01-0000000000e1'::uuid
                               when '00000000-0000-0000-0b01-000000000002' then '00000000-0000-0000-0b01-0000000000e2'::uuid end
  from (values
    ('00000000-0000-0000-0b01-000000000001'::uuid, 'B1 test: none'),
    ('00000000-0000-0000-0b01-000000000002'::uuid, 'B1 test: none'),
    ('00000000-0000-0000-0b01-000000000003'::uuid, 'B1 test: finance'),
    ('00000000-0000-0000-0b01-000000000004'::uuid, 'B1 test: ceo'),
    ('00000000-0000-0000-0b01-000000000005'::uuid, 'B1 test: none')
  ) as v(id, role_name)
  join public.roles r on r.name = v.role_name
 where p.id = v.id;
set constraints all immediate;
set constraints all deferred;

create temp table b1_acc on commit drop as
  select
    (select id from public.chart_of_accounts c where public._cc_pl_section(c.code, c.account_type) = 'expense' and is_active and not coalesce(is_group, false) order by code limit 1) as exp,
    (select id from public.chart_of_accounts c where public._cc_pl_section(c.code, c.account_type) = 'expense' and is_active and not coalesce(is_group, false) order by code offset 1 limit 1) as exp2,
    (select id from public.chart_of_accounts c where public._cc_pl_section(c.code, c.account_type) = 'revenue' and is_active and not coalesce(is_group, false) order by code limit 1) as rev,
    (select id from public.chart_of_accounts c where public._cc_pl_section(c.code, c.account_type) = 'cogs' and is_active and not coalesce(is_group, false) order by code limit 1) as cogs,
    (select id from public.chart_of_accounts where statement = 'balance' and account_type = 'asset' and is_active and not coalesce(is_group, false) order by code limit 1) as cash;
create temp table b1_ids (name text primary key, id uuid) on commit drop;
grant select, insert on b1_acc, b1_ids to authenticated;

-- Last year (2098) for unit A: an expense in February and March, revenue in February, a cost of sales line, a zero
-- line; one expense of unit B; one expense with no Şöbə.
do $$
declare
  a record;
  ua uuid := '00000000-0000-0000-0b01-0000000000d1';
  ub uuid := '00000000-0000-0000-0b01-0000000000d2';
begin
  select * into a from b1_acc;
  if a.exp is null or a.exp2 is null or a.rev is null or a.cogs is null or a.cash is null then raise exception 'FAIL setup: no accounts'; end if;
  perform public.create_journal_entry(jsonb_build_object('document_type', 'manual', 'entry_date', '2098-02-10', 'lines', jsonb_build_array(
    jsonb_build_object('coa_id', a.exp, 'debit', 100.10, 'credit', 0, 'department_id', ua),
    jsonb_build_object('coa_id', a.exp, 'debit', 0, 'credit', 0.10, 'department_id', ua),
    jsonb_build_object('coa_id', a.cogs, 'debit', 40, 'credit', 0, 'department_id', ua),
    jsonb_build_object('coa_id', a.exp, 'debit', 7, 'credit', 0, 'department_id', ub),
    jsonb_build_object('coa_id', a.exp, 'debit', 3, 'credit', 0),
    jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 150))));
  perform public.create_journal_entry(jsonb_build_object('document_type', 'manual', 'entry_date', '2098-02-20', 'lines', jsonb_build_array(
    jsonb_build_object('coa_id', a.cash, 'debit', 500, 'credit', 0),
    jsonb_build_object('coa_id', a.rev, 'debit', 0, 'credit', 500, 'department_id', ua))));
  perform public.create_journal_entry(jsonb_build_object('document_type', 'manual', 'entry_date', '2098-03-05', 'lines', jsonb_build_array(
    jsonb_build_object('coa_id', a.exp2, 'debit', 25.55, 'credit', 0, 'department_id', ua),
    jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 25.55))));
end
$$;
set constraints all immediate;
set constraints all deferred;

-- 1. Prefill = the CC-3 P&L of the unit for each month (the server key sees everything).
do $$
declare
  ua uuid := '00000000-0000-0000-0b01-0000000000d1';
  m int;
begin
  for m in 1..12 loop
    if exists (
      with b as (select coa_id, section, amount from public._budget_actuals(ua, 2098) where month = m),
           c as (select coa_id, section, sum(amount) amount from public.cc_pl_by_dimension(make_date(2098, m, 1), (make_date(2098, m, 1) + interval '1 month - 1 day')::date, 'department', ua)
                  where dimension_id = ua group by coa_id, section)
      select 1 from b full join c on c.coa_id = b.coa_id and c.section = b.section
       where coalesce(b.amount, 0) <> coalesce(c.amount, 0))
    then raise exception 'FAIL 1 prefill differs from the CC-3 P&L in month %', m; end if;
  end loop;
  if (select sum(amount) from public._budget_actuals(ua, 2098) where month = 2 and section = 'expense') <> 100.00
     or (select sum(amount) from public._budget_actuals(ua, 2098) where month = 2 and section = 'revenue') <> 500
     or (select sum(amount) from public._budget_actuals(ua, 2098) where month = 3) <> 25.55
     or (select count(*) from public._budget_actuals(ua, 2098)) <> 4
  then raise exception 'FAIL 1 prefill amounts'; end if;
end
$$;

-- 2. Finance opens the 2099 cycle; nobody else can; a year is opened once; draft → collecting creates the requests.
do $$
declare
  v_cycle uuid;
begin
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000001","role":"authenticated"}', true);
  begin
    perform public.budget_open_cycle(2099, '2098-12-25');
    raise exception 'FAIL 2 a head opened a cycle';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000004","role":"authenticated"}', true);
  begin
    perform public.budget_open_cycle(2099, '2098-12-25');
    raise exception 'FAIL 2 the CEO opened a cycle';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000003","role":"authenticated"}', true);
  v_cycle := public.budget_open_cycle(2099, '2098-12-25', 'Büdcə 2099');
  insert into b1_ids values ('cycle', v_cycle);
  begin
    perform public.budget_open_cycle(2099);
    raise exception 'FAIL 2 the same year twice';
  exception when unique_violation then null;
  end;
  if (select count(*) from public.budget_versions where cycle_id = v_cycle and version_no = 1 and is_current and status = 'draft') <> 1
  then raise exception 'FAIL 2 version 1'; end if;
  begin
    perform public.budget_set_cycle_status(v_cycle, 'approved');
    raise exception 'FAIL 2 draft → approved accepted';
  exception when invalid_parameter_value then
    if sqlerrm <> 'budget.errors.transition' then raise; end if;
  end;
  perform public.budget_set_cycle_status(v_cycle, 'collecting');
  if (select count(*) from public.budget_requests where cycle_id = v_cycle and department_id in ('00000000-0000-0000-0b01-0000000000d1', '00000000-0000-0000-0b01-0000000000d2')) <> 2
  then raise exception 'FAIL 2 a request per unit'; end if;
  if not (select revenue_targets from public.budget_requests where cycle_id = v_cycle and department_id = '00000000-0000-0000-0b01-0000000000d1')
     or (select revenue_targets from public.budget_requests where cycle_id = v_cycle and department_id = '00000000-0000-0000-0b01-0000000000d2')
  then raise exception 'FAIL 2 revenue targets for the unit with revenue last year'; end if;
  insert into b1_ids select 'ra', id from public.budget_requests where cycle_id = v_cycle and department_id = '00000000-0000-0000-0b01-0000000000d1';
  insert into b1_ids select 'rb', id from public.budget_requests where cycle_id = v_cycle and department_id = '00000000-0000-0000-0b01-0000000000d2';
  if (select count(*) from public.budget_request_history where cycle_id = v_cycle and request_id is null and action in ('cycle_opened', 'cycle_status')) <> 2
  then raise exception 'FAIL 2 cycle history'; end if;
  perform set_config('request.jwt.claims', '', true);
end
$$;

-- 3. The head of A sees and edits only A; the grid has last year's actuals; B and the no-rights user are kept out.
do $$
declare
  a record;
  ra uuid := (select id from b1_ids where name = 'ra');
  rb uuid := (select id from b1_ids where name = 'rb');
  d jsonb;
  mk jsonb := '[100,100,100,100,100,100,100,100,100,100,100,100]';
begin
  select * into a from b1_acc;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000001","role":"authenticated"}', true);
  if (select count(*) from public.budget_cycle_requests((select id from b1_ids where name = 'cycle'))) <> 1
  then raise exception 'FAIL 3 the head sees only their unit'; end if;
  set local role authenticated;
  if (select count(*) from public.budget_requests) <> 1 then raise exception 'FAIL 3 RLS on requests'; end if;
  reset role;
  d := public.budget_request_detail(ra);
  if not (d->'request'->>'can_edit')::boolean or (d->'request'->>'can_decide')::boolean then raise exception 'FAIL 3 head flags'; end if;
  if (select (r->'actual'->>1)::numeric from jsonb_array_elements(d->'rows') r where r->>'coa_id' = a.exp::text) <> 100.00
     or (select (r->'actual'->>2)::numeric from jsonb_array_elements(d->'rows') r where r->>'coa_id' = a.exp2::text) <> 25.55
     or not exists (select 1 from jsonb_array_elements(d->'rows') r where r->>'section' = 'revenue')
  then raise exception 'FAIL 3 grid actuals'; end if;
  begin
    perform public.budget_request_detail(rb);
    raise exception 'FAIL 3 head A read B';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.budget_save_request(rb, jsonb_build_array(jsonb_build_object('coa_id', a.exp, 'amounts', mk)));
    raise exception 'FAIL 3 head A edited B';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.budget_submit_request(ra);
    raise exception 'FAIL 3 empty request sent';
  exception when invalid_parameter_value then
    if sqlerrm <> 'budget.errors.empty' then raise; end if;
  end;
  begin
    perform public.budget_save_request(ra, jsonb_build_array(jsonb_build_object('coa_id', a.exp, 'amounts', '[1,2,3]'::jsonb)));
    raise exception 'FAIL 3 eleven months short';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.budget_save_request(ra, jsonb_build_array(jsonb_build_object('coa_id', a.exp, 'amounts', '[-1,0,0,0,0,0,0,0,0,0,0,0]'::jsonb)));
    raise exception 'FAIL 3 negative amount';
  exception when invalid_parameter_value then
    if sqlerrm <> 'budget.errors.negative' then raise; end if;
  end;
  begin
    perform public.budget_save_request(ra, jsonb_build_array(jsonb_build_object('coa_id', a.cash, 'amounts', mk)));
    raise exception 'FAIL 3 balance sheet account';
  exception when invalid_parameter_value then
    if sqlerrm <> 'budget.errors.account' then raise; end if;
  end;
  perform public.budget_save_request(ra, jsonb_build_array(
    jsonb_build_object('coa_id', a.exp, 'amounts', mk, 'comment', 'Rent'),
    jsonb_build_object('coa_id', a.exp2, 'amounts', '[0,0,0,0,0,0,0,0,0,0,0,0]'::jsonb),
    jsonb_build_object('coa_id', a.rev, 'amounts', '[1000,1000,1000,1000,1000,1000,1000,1000,1000,1000,1000,1000]'::jsonb)));
  if (select count(*) from public.budget_request_lines where request_id = ra) <> 2 then raise exception 'FAIL 3 zero row not kept'; end if;
  if public._budget_request_total(ra, false) <> 1200 or public._budget_request_total(ra, true) <> 12000 then raise exception 'FAIL 3 totals'; end if;
  perform public.budget_submit_request(ra);
  begin
    perform public.budget_save_request(ra, jsonb_build_array(jsonb_build_object('coa_id', a.exp, 'amounts', mk)));
    raise exception 'FAIL 3 edited after submit';
  exception when invalid_parameter_value then
    if sqlerrm <> 'budget.errors.notEditable' then raise; end if;
  end;
  begin
    perform public.budget_approve_request(ra);
    raise exception 'FAIL 3 head approved own request';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000005","role":"authenticated"}', true);
  begin
    perform public.budget_cycles_list();
    raise exception 'FAIL 3 no-rights user listed cycles';
  exception when insufficient_privilege then null;
  end;
  set local role authenticated;
  if (select count(*) from public.budget_requests) <> 0 or (select count(*) from public.budget_cycles) <> 0 then raise exception 'FAIL 3 RLS no rights'; end if;
  reset role;

  -- Head B fills B.
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000002","role":"authenticated"}', true);
  begin
    perform public.budget_save_request(rb, jsonb_build_array(jsonb_build_object('coa_id', a.rev, 'amounts', mk)));
    raise exception 'FAIL 3 revenue rows without revenue targets';
  exception when invalid_parameter_value then
    if sqlerrm <> 'budget.errors.account' then raise; end if;
  end;
  perform public.budget_save_request(rb, jsonb_build_array(jsonb_build_object('coa_id', a.exp, 'amounts', mk)));
  perform public.budget_submit_request(rb);
  perform set_config('request.jwt.claims', '', true);
end
$$;

-- 4. The CEO: return needs a reason; return → head edits and resends; cut keeps the original and approves; approve.
do $$
declare
  a record;
  ra uuid := (select id from b1_ids where name = 'ra');
  rb uuid := (select id from b1_ids where name = 'rb');
  v_cycle uuid := (select id from b1_ids where name = 'cycle');
begin
  select * into a from b1_acc;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000004","role":"authenticated"}', true);
  if (select count(*) from public.budget_cycle_requests(v_cycle) where department_id in ('00000000-0000-0000-0b01-0000000000d1', '00000000-0000-0000-0b01-0000000000d2')) <> 2
  then raise exception 'FAIL 4 CEO sees all'; end if;
  if (select last_year_expense from public.budget_cycle_requests(v_cycle) where request_id = ra) <> 165.55
     or (select last_year_revenue from public.budget_cycle_requests(v_cycle) where request_id = ra) <> 500
  then raise exception 'FAIL 4 last year totals'; end if;
  begin
    perform public.budget_save_request(ra, '[]'::jsonb);
    raise exception 'FAIL 4 CEO edited a request';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.budget_return_request(ra, '   ');
    raise exception 'FAIL 4 return without a reason';
  exception when invalid_parameter_value then
    if sqlerrm <> 'budget.errors.reasonRequired' then raise; end if;
  end;
  perform public.budget_return_request(ra, 'Rent is too high');
  if (select status from public.budget_requests where id = ra) <> 'returned'
     or (select return_reason from public.budget_requests where id = ra) <> 'Rent is too high'
  then raise exception 'FAIL 4 returned'; end if;
  begin
    perform public.budget_approve_request(ra);
    raise exception 'FAIL 4 approved a returned request';
  exception when invalid_parameter_value then null;
  end;

  -- The head edits and resends.
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000001","role":"authenticated"}', true);
  perform public.budget_save_request(ra, jsonb_build_array(
    jsonb_build_object('coa_id', a.exp, 'amounts', '[90,90,90,90,90,90,90,90,90,90,90,90]'::jsonb, 'comment', 'Smaller room'),
    jsonb_build_object('coa_id', a.rev, 'amounts', '[1000,1000,1000,1000,1000,1000,1000,1000,1000,1000,1000,1000]'::jsonb)));
  perform public.budget_submit_request(ra);
  if (select return_reason from public.budget_requests where id = ra) is not null then raise exception 'FAIL 4 reason cleared on resend'; end if;

  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000004","role":"authenticated"}', true);
  begin
    perform public.budget_cut_request(ra, jsonb_build_array(jsonb_build_object('coa_id', a.exp, 'amounts', '[95,90,90,90,90,90,90,90,90,90,90,90]'::jsonb)));
    raise exception 'FAIL 4 a cut that raises a month';
  exception when invalid_parameter_value then
    if sqlerrm <> 'budget.errors.cutIncrease' then raise; end if;
  end;
  begin
    perform public.budget_cut_request(ra, jsonb_build_array(jsonb_build_object('coa_id', a.exp, 'amounts', '[90,90,90,90,90,90,90,90,90,90,90,90]'::jsonb)));
    raise exception 'FAIL 4 a cut that changes nothing';
  exception when invalid_parameter_value then
    if sqlerrm <> 'budget.errors.nothingCut' then raise; end if;
  end;
  perform public.budget_cut_request(ra, jsonb_build_array(jsonb_build_object('coa_id', a.exp, 'amounts', '[80,80,80,80,80,80,80,80,80,80,80,80]'::jsonb)), 'Keep it flat');
  if (select status from public.budget_requests where id = ra) <> 'approved'
     or (select original_amounts from public.budget_request_lines where request_id = ra and coa_id = a.exp) <> array[90,90,90,90,90,90,90,90,90,90,90,90]::numeric[]
     or public._budget_request_total(ra, false) <> 960
  then raise exception 'FAIL 4 cut'; end if;
  perform public.budget_approve_request(rb);
  if (select status from public.budget_requests where id = rb) <> 'approved' then raise exception 'FAIL 4 approve'; end if;
  begin
    perform public.budget_set_cycle_status(v_cycle, 'review');
    raise exception 'FAIL 4 CEO moved the cycle';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '', true);

  -- 5. History: who, what, the reason, the totals.
  if (select string_agg(action, ',' order by id) from public.budget_request_history where request_id = ra) <> 'submitted,returned,submitted,cut'
  then raise exception 'FAIL 5 history of A: %', (select string_agg(action, ',' order by id) from public.budget_request_history where request_id = ra); end if;
  if not exists (select 1 from public.budget_request_history where request_id = ra and action = 'returned' and reason = 'Rent is too high'
                  and actor = '00000000-0000-0000-0b01-000000000004' and old_status = 'submitted' and new_status = 'returned')
     or not exists (select 1 from public.budget_request_history where request_id = ra and action = 'cut' and old_total = 1080 and new_total = 960 and reason = 'Keep it flat')
     or not exists (select 1 from public.budget_request_history where request_id = ra and action = 'submitted' and actor = '00000000-0000-0000-0b01-000000000001')
     or not exists (select 1 from public.budget_request_history where request_id = rb and action = 'approved' and actor = '00000000-0000-0000-0b01-000000000004')
  then raise exception 'FAIL 5 history rows'; end if;
end
$$;

-- 6. Cycle: collecting → review → approved (version approved) → locked; nothing changes after; control settings.
do $$
declare
  a record;
  v_cycle uuid := (select id from b1_ids where name = 'cycle');
  ra uuid := (select id from b1_ids where name = 'ra');
begin
  select * into a from b1_acc;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000003","role":"authenticated"}', true);
  perform public.budget_set_cycle_status(v_cycle, 'review');
  perform public.budget_set_cycle_status(v_cycle, 'approved');
  if (select status from public.budget_versions where cycle_id = v_cycle and is_current) <> 'approved' then raise exception 'FAIL 6 version approved'; end if;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000004","role":"authenticated"}', true);
  begin
    perform public.budget_return_request(ra, 'late');
    raise exception 'FAIL 6 returned in an approved cycle';
  exception when invalid_parameter_value then null;
  end;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000003","role":"authenticated"}', true);
  perform public.budget_set_cycle_status(v_cycle, 'locked');
  begin
    perform public.budget_set_cycle_status(v_cycle, 'review');
    raise exception 'FAIL 6 locked reopened';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.budget_update_cycle(v_cycle, '2099-01-01', 'x');
    raise exception 'FAIL 6 locked edited';
  exception when invalid_parameter_value then null;
  end;

  -- Control settings: finance stores them, the CEO reads them, a head cannot.
  perform public.budget_set_control(a.exp, 'block', 'monthly');
  begin
    perform public.budget_set_control(a.exp, 'stop', 'monthly');
    raise exception 'FAIL 6 unknown mode';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.budget_set_control(a.rev, 'warn', 'yearly');
    raise exception 'FAIL 6 control on revenue';
  exception when invalid_parameter_value then null;
  end;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000004","role":"authenticated"}', true);
  if (select mode || '/' || period from public.budget_control_list() where coa_id = a.exp) <> 'block/monthly'
     or (select mode || '/' || period from public.budget_control_list() where coa_id = a.exp2) <> 'display/yearly'
  then raise exception 'FAIL 6 control list'; end if;
  begin
    perform public.budget_set_control(a.exp, 'warn', 'yearly');
    raise exception 'FAIL 6 CEO changed control';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0b01-000000000001","role":"authenticated"}', true);
  begin
    perform 1 from public.budget_control_list();
    raise exception 'FAIL 6 head read control';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '', true);
end
$$;

-- 7. A review → approved needs every request with lines approved; revenue targets off drops revenue lines.
do $$
declare
  a record;
  v_cycle uuid;
  r uuid;
begin
  select * into a from b1_acc;
  v_cycle := public.budget_open_cycle(2100, null);
  perform public.budget_set_cycle_status(v_cycle, 'collecting');
  select id into r from public.budget_requests where cycle_id = v_cycle and department_id = '00000000-0000-0000-0b01-0000000000d1';
  if (select revenue_targets from public.budget_requests where id = r) then raise exception 'FAIL 7 no revenue last year'; end if;
  perform public.budget_set_request_revenue(r, true);
  perform public.budget_save_request(r, jsonb_build_array(
    jsonb_build_object('coa_id', a.exp, 'amounts', '[1,1,1,1,1,1,1,1,1,1,1,1]'::jsonb),
    jsonb_build_object('coa_id', a.rev, 'amounts', '[5,5,5,5,5,5,5,5,5,5,5,5]'::jsonb)));
  perform public.budget_set_request_revenue(r, false);
  if exists (select 1 from public.budget_request_lines where request_id = r and section = 'revenue') then raise exception 'FAIL 7 revenue lines dropped'; end if;
  perform public.budget_set_cycle_status(v_cycle, 'review');
  begin
    perform public.budget_set_cycle_status(v_cycle, 'approved');
    raise exception 'FAIL 7 approved with a draft that has lines';
  exception when invalid_parameter_value then
    if sqlerrm <> 'budget.errors.notAllApproved' then raise; end if;
  end;
  perform public.budget_set_cycle_status(v_cycle, 'collecting');
end
$$;

-- 8. Grants.
do $$
begin
  if has_function_privilege('anon', 'public.budget_save_request(uuid,jsonb)', 'execute')
     or has_function_privilege('anon', 'public.budget_access()', 'execute')
     or has_function_privilege('anon', 'public.budget_return_request(uuid,text)', 'execute')
     or not has_function_privilege('authenticated', 'public.budget_cut_request(uuid,jsonb,text)', 'execute')
     or has_function_privilege('authenticated', 'public._budget_actuals(uuid,integer)', 'execute')
     or has_function_privilege('authenticated', 'public._budget_can_manage()', 'execute')
     or has_function_privilege('authenticated', 'public._budget_log(uuid,uuid,text,text,text,text,numeric,numeric)', 'execute')
     or has_table_privilege('authenticated', 'public.budget_request_lines', 'insert')
     or has_table_privilege('authenticated', 'public.budget_requests', 'update')
     or has_table_privilege('authenticated', 'public.budget_request_history', 'delete')
     or has_table_privilege('anon', 'public.budget_cycles', 'select')
  then raise exception 'FAIL 8 grants'; end if;
end
$$;
set constraints all immediate;

select 'ALL CHECKS PASSED';
rollback;
