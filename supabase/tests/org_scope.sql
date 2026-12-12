-- Checks supabase/migrations/20270109100000_org_scope.sql (ORG-2): a future rename / close / merge / ştat change
-- waits for its date and org_apply_due_changes applies it then; a pending change can be cancelled (a future
-- appointment too, giving the old holder back); a head's scope covers the units under the unit; approvals go to
-- the unit head, to the head above for the head himself, and to nobody at the top. One transaction, rolled back;
-- the last line prints ALL CHECKS PASSED.

begin;
set local client_min_messages = warning;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0b6c-00000000000a', 'org2-a@example.test', '{"full_name": "Org2 Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0b6c-00000000000b', 'org2-h@example.test', '{"full_name": "Org2 Head", "role_name": "ORG2 test: none"}'),
  ('00000000-0000-0000-0b6c-00000000000c', 'org2-o@example.test', '{"full_name": "Org2 Other", "role_name": "ORG2 test: none"}')
on conflict (id) do nothing;
insert into public.roles (name, permissions, description, is_system)
select 'ORG2 test: none', '{}'::jsonb, 'ORG-2 test', false
 where not exists (select 1 from public.roles where name = 'ORG2 test: none');
update public.profiles set is_active = true,
       role_id = (select id from public.roles where lower(name) = 'admin' order by is_system desc limit 1)
 where id = '00000000-0000-0000-0b6c-00000000000a';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'ORG2 test: none')
 where id in ('00000000-0000-0000-0b6c-00000000000b', '00000000-0000-0000-0b6c-00000000000c');

-- Baş (top) > Satış > Mağaza; Reklam under Baş.
insert into public.employee_departments (id, code, name, sort_order) values
  ('00000000-0000-0000-0b6c-0000000000d0', 'org2_top', 'ORG2 Bas', 800),
  ('00000000-0000-0000-0b6c-0000000000d1', 'org2_sales', 'ORG2 Satis', 810),
  ('00000000-0000-0000-0b6c-0000000000d2', 'org2_shop', 'ORG2 Magaza', 820),
  ('00000000-0000-0000-0b6c-0000000000d3', 'org2_ads', 'ORG2 Reklam', 830);
update public.employee_departments set parent_id = '00000000-0000-0000-0b6c-0000000000d0'
 where id in ('00000000-0000-0000-0b6c-0000000000d1', '00000000-0000-0000-0b6c-0000000000d3');
update public.employee_departments set parent_id = '00000000-0000-0000-0b6c-0000000000d1'
 where id = '00000000-0000-0000-0b6c-0000000000d2';
insert into public.employees (id, code, full_name, department) values
  ('00000000-0000-0000-0b6c-0000000000e0', 'ORG2-E0', 'ORG2 Director', 'org2_top'),
  ('00000000-0000-0000-0b6c-0000000000e1', 'ORG2-E1', 'ORG2 Aysel', 'ORG2 SATIS'),
  ('00000000-0000-0000-0b6c-0000000000e2', 'ORG2-E2', 'ORG2 Murad', 'org2_shop'),
  ('00000000-0000-0000-0b6c-0000000000e3', 'ORG2-E3', 'ORG2 Leyla', null);
update public.profiles set employee_id = '00000000-0000-0000-0b6c-0000000000e1' where id = '00000000-0000-0000-0b6c-00000000000b';

do $$
declare
  top uuid := '00000000-0000-0000-0b6c-0000000000d0';
  sales uuid := '00000000-0000-0000-0b6c-0000000000d1';
  shop uuid := '00000000-0000-0000-0b6c-0000000000d2';
  ads uuid := '00000000-0000-0000-0b6c-0000000000d3';
  e0 uuid := '00000000-0000-0000-0b6c-0000000000e0';
  e1 uuid := '00000000-0000-0000-0b6c-0000000000e1';
  e2 uuid := '00000000-0000-0000-0b6c-0000000000e2';
  e3 uuid := '00000000-0000-0000-0b6c-0000000000e3';
  u_head uuid := '00000000-0000-0000-0b6c-00000000000b';
  u_other uuid := '00000000-0000-0000-0b6c-00000000000c';
  t date := current_date;
  r jsonb;
  v_id uuid;
  v_pos uuid;
  v_n int;
begin
  -- 0. The text department matches a unit by code or (case-insensitive) name.
  update public.employees e set department_id = d.id from public.employee_departments d
   where e.id in (e0, e1, e2) and e.department_id is null
     and (lower(d.code) = lower(btrim(e.department)) or lower(btrim(d.name)) = lower(btrim(e.department)));
  if (select department_id from public.employees where id = e1) <> sales then raise exception 'FAIL 0 name match'; end if;

  -- 1. A future rename waits; due, it is applied once and keeps before / after.
  r := public.org_apply_change('rename_move', t + 10, jsonb_build_object('department_id', ads, 'name', 'ORG2 Marketinq', 'parent_id', top));
  if (r->>'pending')::boolean is not true then raise exception 'FAIL 1 not pending'; end if;
  if (select name from public.employee_departments where id = ads) <> 'ORG2 Reklam' then raise exception 'FAIL 1 renamed too early'; end if;
  if public.org_apply_due_changes() <> 0 then raise exception 'FAIL 1 applied before the date'; end if;
  -- The same change, dated yesterday (as it will be on its date).
  insert into public.org_changes (change_type, effective_date, department_id, payload)
  values ('rename_move', t - 1, ads, jsonb_build_object('department_id', ads, 'name', 'ORG2 Marketinq', 'parent_id', top))
  returning id into v_id;
  if public.org_apply_due_changes() <> 1 then raise exception 'FAIL 1 due not applied'; end if;
  if (select name from public.employee_departments where id = ads) <> 'ORG2 Marketinq' then raise exception 'FAIL 1 rename'; end if;
  if (select applied_at is null or payload->'result'->'before'->>'name' <> 'ORG2 Reklam' from public.org_changes where id = v_id) then
    raise exception 'FAIL 1 result';
  end if;
  if public.org_apply_due_changes() <> 0 then raise exception 'FAIL 1 applied twice'; end if;
  -- Applied rows are history: no further edits.
  begin
    update public.org_changes set basis = 'x' where id = v_id;
    raise exception 'FAIL 1 history edited';
  exception when others then
    if sqlerrm <> 'orgChart.errors.historyReadOnly' then raise; end if;
  end;

  -- 2. A future cycle is refused at once; a future close waits.
  begin
    perform public.org_apply_change('rename_move', t + 5, jsonb_build_object('department_id', sales, 'parent_id', shop));
    raise exception 'FAIL 2 cycle accepted';
  exception when others then
    if sqlerrm <> 'orgChart.errors.cycle' then raise; end if;
  end;
  perform public.org_apply_change('close', t + 3, jsonb_build_object('department_id', ads));
  if not (select is_active and closed_on is null from public.employee_departments where id = ads) then raise exception 'FAIL 2 closed too early'; end if;

  -- 3. Cancel a pending change: never applied, cancelled once, the history keeps both rows.
  select id into v_id from public.org_changes where change_type = 'close' and department_id = ads and applied_at is null;
  r := public.org_apply_change('cancel', t, jsonb_build_object('change_id', v_id));
  if (select count(*) from public.org_changes where change_type = 'cancel' and payload->>'change_id' = v_id::text) <> 1 then raise exception 'FAIL 3 cancel row'; end if;
  begin
    perform public.org_apply_change('cancel', t, jsonb_build_object('change_id', v_id));
    raise exception 'FAIL 3 cancelled twice';
  exception when others then
    if sqlerrm <> 'orgChart.errors.notPending' then raise; end if;
  end;
  -- A cancelled change stays out even once due: a due copy of it, cancelled, is skipped.
  insert into public.org_changes (change_type, effective_date, department_id, payload)
  values ('close', t - 1, ads, jsonb_build_object('department_id', ads)) returning id into v_id;
  insert into public.org_changes (change_type, effective_date, department_id, payload, applied_at)
  values ('cancel', t - 2, ads, jsonb_build_object('change_id', v_id), now());
  perform public.org_apply_due_changes();
  if not (select is_active from public.employee_departments where id = ads) then raise exception 'FAIL 3 cancelled close applied'; end if;

  -- 4. A due close that cannot happen (people in the unit) keeps its error and stays pending.
  perform public.org_apply_change('head_assign', t - 30, jsonb_build_object('department_id', sales, 'employee_id', e1));
  insert into public.org_changes (change_type, effective_date, department_id, payload)
  values ('close', t - 1, sales, jsonb_build_object('department_id', sales)) returning id into v_id;
  perform public.org_apply_due_changes();
  if (select applied_at is not null or apply_error is null from public.org_changes where id = v_id) then raise exception 'FAIL 4 error kept'; end if;
  perform public.org_apply_change('cancel', t, jsonb_build_object('change_id', v_id));

  -- 5. Employee card follows: today's head appointment fills department_id and position_id.
  if (select department_id <> sales or position_id is null from public.employees where id = e1) then raise exception 'FAIL 5 card'; end if;

  -- 6. Cancel a future appointment: the new holder goes, the old one keeps the post.
  r := public.org_apply_change('head_assign', t + 20, jsonb_build_object('department_id', sales, 'employee_id', e3));
  if public.org_unit_head(sales, t + 25) <> e3 then raise exception 'FAIL 6 future head'; end if;
  perform public.org_apply_change('cancel', t, jsonb_build_object('change_id', (r->>'change_id')::uuid));
  if public.org_unit_head(sales, t + 25) <> e1 then raise exception 'FAIL 6 old head back'; end if;
  if exists (select 1 from public.org_assignments where employee_id = e3) then raise exception 'FAIL 6 assignment left'; end if;

  -- 7. A future ştat change waits, then applies.
  v_pos := (public.org_apply_change('position_change', t, jsonb_build_object('department_id', shop, 'title', 'ORG2 Satici', 'headcount', 2))->'result'->>'position_id')::uuid;
  perform public.org_apply_change('position_change', t + 7, jsonb_build_object('department_id', shop, 'position_id', v_pos, 'headcount', 4));
  if (select headcount from public.org_positions where id = v_pos) <> 2 then raise exception 'FAIL 7 headcount too early'; end if;
  insert into public.org_changes (change_type, effective_date, department_id, payload)
  values ('position_change', t - 1, shop, jsonb_build_object('department_id', shop, 'position_id', v_pos, 'headcount', 4));
  perform public.org_apply_due_changes();
  if (select headcount from public.org_positions where id = v_pos) <> 4 then raise exception 'FAIL 7 headcount on the date'; end if;
  perform public.org_apply_change('employee_transfer', t, jsonb_build_object('employee_id', e2, 'position_id', v_pos));

  -- 8. Scope: the head of Satış covers Satış and Mağaza, not Bas or Marketinq; the deputy within the dates.
  select count(*) into v_n from public.org_user_head_units(u_head) u where u in (sales, shop);
  if v_n <> 2 or (select count(*) from public.org_user_head_units(u_head)) <> 2 then raise exception 'FAIL 8 scope'; end if;
  if not public.org_is_unit_head(u_head, shop) or public.org_is_unit_head(u_head, ads) then raise exception 'FAIL 8 is head'; end if;
  if (select count(*) from public.org_user_head_units(u_head, t - 40)) <> 0 then raise exception 'FAIL 8 before the appointment'; end if;
  update public.profiles set employee_id = e3 where id = u_other;
  perform public.org_apply_change('acting_assign', t + 2, jsonb_build_object('department_id', top, 'employee_id', e3, 'end_date', t + 4));
  if (select count(*) from public.org_user_head_units(u_other, t + 3)) <> 4 then raise exception 'FAIL 8 deputy scope'; end if;
  if (select count(*) from public.org_user_head_units(u_other, t + 5)) <> 0 then raise exception 'FAIL 8 deputy after'; end if;

  -- 9. Approver: Murad (Mağaza, no head) -> head of Satış; Aysel (head of Satış) -> head of Bas; top -> nobody.
  if public.org_approver_for_employee(e2) <> e1 then raise exception 'FAIL 9 employee'; end if;
  if public.org_approver_for_employee(e1) is not null then raise exception 'FAIL 9 no head above yet'; end if;
  perform public.org_apply_change('head_assign', t, jsonb_build_object('department_id', top, 'employee_id', e0));
  if public.org_approver_for_employee(e1) <> e0 then raise exception 'FAIL 9 head above'; end if;
  if public.org_approver_for_employee(e0) is not null then raise exception 'FAIL 9 top'; end if;
end
$$;

-- 10. A user sees only their own scope; someone else's needs HR rights. Only HR managers cancel.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0b6c-00000000000c", "role": "authenticated"}', true);
do $$
begin
  if exists (select 1 from public.org_user_head_units('00000000-0000-0000-0b6c-00000000000b')) then raise exception 'FAIL 10 other scope'; end if;
  if public.org_user_employee('00000000-0000-0000-0b6c-00000000000b') is not null then raise exception 'FAIL 10 other employee'; end if;
  if public.org_approver_for_employee('00000000-0000-0000-0b6c-0000000000e2') is not null then raise exception 'FAIL 10 approver of others'; end if;
  begin
    perform public.org_apply_change('cancel', current_date, '{}'::jsonb);
    raise exception 'FAIL 10 cancel without HR';
  exception when others then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;
  begin
    perform public.org_apply_due_changes();
    raise exception 'FAIL 10 due callable';
  exception when insufficient_privilege then null;
  end;
end
$$;
reset role;

select 'ALL CHECKS PASSED';
rollback;
