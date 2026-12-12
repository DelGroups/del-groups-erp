-- Checks supabase/migrations/20270108100000_org_structure.sql (ORG-1): units nest without cycles, the head is the
-- holder of the head position (an acting deputy first) on a date, future changes take effect on their date, the
-- history cannot be edited, and only HR managers may change the chart. One transaction, rolled back; the last
-- line prints ALL CHECKS PASSED.

begin;
set local client_min_messages = warning;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0a6c-00000000000a', 'org-a@example.test', '{"full_name": "Org Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0a6c-000000000000', 'org-n@example.test', '{"full_name": "Org None", "role_name": "ORG test: none"}')
on conflict (id) do nothing;
insert into public.roles (name, permissions, description, is_system)
select 'ORG test: none', '{"can_view_hr": true}'::jsonb, 'ORG-1 test', false
 where not exists (select 1 from public.roles where name = 'ORG test: none');
update public.profiles set is_active = true,
       role_id = (select id from public.roles where lower(name) = 'admin' order by is_system desc limit 1)
 where id = '00000000-0000-0000-0a6c-00000000000a';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'ORG test: none')
 where id = '00000000-0000-0000-0a6c-000000000000';

insert into public.employee_departments (id, code, name, sort_order) values
  ('00000000-0000-0000-0a6c-0000000000d1', 'org_t_sales', 'ORG Satis', 900),
  ('00000000-0000-0000-0a6c-0000000000d2', 'org_t_ads', 'ORG Reklam', 910);
insert into public.employees (id, code, full_name, department) values
  ('00000000-0000-0000-0a6c-0000000000e1', 'ORG-E1', 'ORG Aysel', 'org_t_sales'),
  ('00000000-0000-0000-0a6c-0000000000e2', 'ORG-E2', 'ORG Murad', 'org_t_sales'),
  ('00000000-0000-0000-0a6c-0000000000e3', 'ORG-E3', 'ORG Leyla', null);

do $$
declare
  sales uuid := '00000000-0000-0000-0a6c-0000000000d1';
  ads uuid := '00000000-0000-0000-0a6c-0000000000d2';
  e1 uuid := '00000000-0000-0000-0a6c-0000000000e1';
  e2 uuid := '00000000-0000-0000-0a6c-0000000000e2';
  e3 uuid := '00000000-0000-0000-0a6c-0000000000e3';
  t date := current_date;
  r jsonb;
  v_sub uuid;
  v_pos uuid;
  v_n int;
  v_txt text;
begin
  -- 1. A new unit under Satis, with its head position.
  r := public.org_apply_change('new_unit', t, jsonb_build_object('name', 'ORG Sex', 'code', 'org sex', 'parent_id', sales), 'Əmr 1');
  v_sub := (r->>'department_id')::uuid;
  if (select parent_id from public.employee_departments where id = v_sub) <> sales then raise exception 'FAIL 1 parent'; end if;
  if (select count(*) from public.org_positions where department_id = v_sub and is_head and is_active) <> 1 then raise exception 'FAIL 1 head position'; end if;
  if (select code from public.employee_departments where id = v_sub) <> 'org_sex' then raise exception 'FAIL 1 code'; end if;

  -- 2. No cycles: Satis cannot go under its own sub-unit.
  begin
    perform public.org_apply_change('rename_move', t, jsonb_build_object('department_id', sales, 'parent_id', v_sub));
    raise exception 'FAIL 2 cycle accepted';
  exception when others then
    if sqlerrm <> 'orgChart.errors.cycle' then raise; end if;
  end;

  -- 3. Head today, a new head from next month: the old one stays head until the day before.
  perform public.org_apply_change('head_assign', t - 10, jsonb_build_object('department_id', sales, 'employee_id', e1));
  if public.org_unit_head(sales) <> e1 then raise exception 'FAIL 3 head today'; end if;
  if (select department || '/' || position from public.employees where id = e1) <> 'org_t_sales/Rəhbər' then raise exception 'FAIL 3 employee card'; end if;
  perform public.org_apply_change('head_assign', t + 30, jsonb_build_object('department_id', sales, 'employee_id', e2), 'Əmr 2');
  if public.org_unit_head(sales, t + 29) <> e1 then raise exception 'FAIL 3 old head before the date'; end if;
  if public.org_unit_head(sales, t + 30) <> e2 then raise exception 'FAIL 3 new head on the date'; end if;
  if public.org_unit_head(sales, t - 20) is not null then raise exception 'FAIL 3 nobody before'; end if;
  -- A future transfer does not touch the employee card yet.
  if (select position from public.employees where id = e2) is not null then raise exception 'FAIL 3 future card'; end if;

  -- 4. An acting deputy comes first within the dates.
  perform public.org_apply_change('acting_assign', t + 2, jsonb_build_object('department_id', sales, 'employee_id', e3, 'end_date', t + 5));
  if public.org_unit_head(sales, t + 3) <> e3 then raise exception 'FAIL 4 acting'; end if;
  if public.org_unit_head(sales, t + 6) <> e1 then raise exception 'FAIL 4 after acting'; end if;
  begin
    perform public.org_apply_change('acting_assign', t + 4, jsonb_build_object('department_id', sales, 'employee_id', e2, 'end_date', t + 8));
    raise exception 'FAIL 4 overlap accepted';
  exception when others then
    if sqlerrm <> 'orgChart.errors.actingOverlaps' then raise; end if;
  end;

  -- 5. Ştat: a position with 1 place; a second person is refused; headcount cannot drop below the filled places.
  r := public.org_apply_change('position_change', t, jsonb_build_object('department_id', ads, 'title', 'ORG Dizayner', 'headcount', 1));
  v_pos := (r->'result'->>'position_id')::uuid;
  perform public.org_apply_change('employee_transfer', t, jsonb_build_object('employee_id', e3, 'position_id', v_pos));
  if (select department from public.employees where id = e3) <> 'org_t_ads' then raise exception 'FAIL 5 card'; end if;
  begin
    perform public.org_apply_change('employee_transfer', t, jsonb_build_object('employee_id', e2, 'position_id', v_pos));
    raise exception 'FAIL 5 over headcount';
  exception when others then
    if sqlerrm <> 'orgChart.errors.laterChangeExists' and sqlerrm <> 'orgChart.errors.positionFull' then raise; end if;
  end;
  begin
    perform public.org_apply_change('position_change', t, jsonb_build_object('department_id', ads, 'position_id', v_pos, 'headcount', 0));
    raise exception 'FAIL 5 headcount below filled';
  exception when others then
    if sqlerrm <> 'orgChart.errors.headcountBelowFilled' then raise; end if;
  end;

  -- 6. A unit with people cannot close; an empty one can, from its date.
  begin
    perform public.org_apply_change('close', t, jsonb_build_object('department_id', ads));
    raise exception 'FAIL 6 closed with people';
  exception when others then
    if sqlerrm <> 'orgChart.errors.unitHasPeople' then raise; end if;
  end;
  perform public.org_apply_change('close', t + 60, jsonb_build_object('department_id', v_sub));
  if (select closed_on from public.employee_departments where id = v_sub) <> t + 60 then raise exception 'FAIL 6 closed_on'; end if;
  if not (select is_active from public.employee_departments where id = v_sub) then raise exception 'FAIL 6 future close deactivated now'; end if;

  -- 7. Merge: Reklam into Satis today; its positions and people move, it closes.
  perform public.org_apply_change('merge', t, jsonb_build_object('department_id', ads, 'target_id', sales));
  if (select department_id from public.org_positions where id = v_pos) <> sales then raise exception 'FAIL 7 position moved'; end if;
  if (select is_active from public.employee_departments where id = ads) then raise exception 'FAIL 7 merged unit active'; end if;
  if (select department from public.employees where id = e3) <> 'org_t_sales' then raise exception 'FAIL 7 card'; end if;

  -- 8. Every change is in the history, which cannot be edited.
  select count(*) into v_n from public.org_changes where department_id in (sales, ads, v_sub);
  if v_n <> 8 then raise exception 'FAIL 8 history rows: %', v_n; end if;
  begin
    update public.org_changes set basis = 'x' where department_id = sales;
    raise exception 'FAIL 8 history edited';
  exception when others then
    if sqlerrm <> 'orgChart.errors.historyReadOnly' then raise; end if;
  end;
  begin
    delete from public.org_changes where department_id = sales;
    raise exception 'FAIL 8 history deleted';
  exception when others then
    if sqlerrm <> 'orgChart.errors.historyReadOnly' then raise; end if;
  end;

  -- 9. A user who may only view HR is refused; an admin gets past the check.
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0a6c-000000000000","role":"authenticated"}', true);
  begin
    perform public.org_apply_change('new_unit', t, jsonb_build_object('name', 'ORG nope'));
    raise exception 'FAIL 9 viewer changed the chart';
  exception when others then
    if sqlstate <> '42501' then raise; end if;
  end;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0a6c-00000000000a","role":"authenticated"}', true);
  perform public.org_apply_change('new_unit', t, jsonb_build_object('name', 'ORG yes'));
  perform set_config('request.jwt.claims', '', true);

  -- 10. Grants: helpers closed to users, the two public functions open to them.
  if has_function_privilege('anon', 'public.org_apply_change(text,date,jsonb,text,uuid)', 'EXECUTE') then raise exception 'FAIL 10 anon'; end if;
  if has_function_privilege('authenticated', 'public._org_head_position(uuid,text)', 'EXECUTE') then raise exception 'FAIL 10 helper open'; end if;
  if not has_function_privilege('authenticated', 'public.org_unit_head(uuid,date)', 'EXECUTE') then raise exception 'FAIL 10 head closed'; end if;
end;
$$;

select 'ALL CHECKS PASSED';
rollback;
