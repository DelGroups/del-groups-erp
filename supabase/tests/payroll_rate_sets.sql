-- Checks supabase/migrations/20261207100000_payroll_rate_sets.sql (PAY-FIX-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- 1. payroll_calc on the 2026 / 2027 / 2028 seeded rules gives the agreed gross -> net examples.
-- 2. payroll_rate_set_for picks the latest set on or before the period start.
-- 3. calculate_monthly_payroll_drafts stores the full breakdown (medical, PIT on gross - 200, rate_set_id),
--    overwrites only DRAFT rows and never touches a PAID row.
-- 4. RLS: a logged-in user reads the sets, only admin / can_manage_hr writes them, anon gets nothing.

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0b01-00000000000a', 'pay1-a@example.test', '{"full_name": "Aysel Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0b01-00000000000b', 'pay1-v@example.test', '{"full_name": "Vüqar Baxış", "role_name": "Manager"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0b01-0000000000f1', 'PAY1 viewer', '{"can_view_hr": true}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true where id = '00000000-0000-0000-0b01-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0b01-0000000000f1', is_active = true where id = '00000000-0000-0000-0b01-00000000000b';

-- Only these employees are active during the test.
update public.employees set status = 'inactive' where coalesce(status, 'active') = 'active';
insert into public.employees (id, code, full_name, base_salary, status) values
  ('00000000-0000-0000-0b01-000000000400', 'PAY1-400', 'Pay 400', 400, 'active'),
  ('00000000-0000-0000-0b01-000000001000', 'PAY1-1000', 'Pay 1000', 1000, 'active'),
  ('00000000-0000-0000-0b01-000000001500', 'PAY1-1500', 'Pay 1500', 1500, 'active'),
  ('00000000-0000-0000-0b01-000000002500', 'PAY1-2500', 'Pay 2500', 2500, 'active'),
  ('00000000-0000-0000-0b01-000000003000', 'PAY1-3000', 'Pay 3000', 3000, 'active'),
  ('00000000-0000-0000-0b01-000000008000', 'PAY1-8000', 'Pay 8000', 8000, 'active'),
  ('00000000-0000-0000-0b01-000000010000', 'PAY1-10000', 'Pay 10000', 10000, 'active');

-- A paid row from the old calculation (no medical): must stay exactly as it is.
insert into public.payrolls (id, period_month, period_year, employee_id, base_salary, gross_salary, dsmf_employee,
                             its_employee, income_tax, taxable_income, net_salary, status, paid_at)
values ('00000000-0000-0000-0b01-0000000000d1', 2, 2026, '00000000-0000-0000-0b01-000000001000', 1000, 1000, 86,
        5, 27.27, 909, 881.73, 'PAID', now());

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.net_for(p_gross numeric, p_year int) returns numeric language sql as $$
  select (public.payroll_calc(p_gross, (public.payroll_rate_set_for(make_date(p_year, 1, 1))).rules) ->> 'net')::numeric
$$;

do $$
declare
  c jsonb;
  r2026 jsonb := (public.payroll_rate_set_for(date '2026-06-01')).rules;
begin
  -- 1. The agreed examples (2026 unless noted).
  c := public.payroll_calc(400, r2026);
  if (c ->> 'dsmf_employee')::numeric <> 26 or (c ->> 'unemployment_employee')::numeric <> 2
     or (c ->> 'medical_employee')::numeric <> 8 or (c ->> 'income_tax')::numeric <> 6 or (c ->> 'net')::numeric <> 358 then
    raise exception 'FAIL 400 %', c;
  end if;
  if pg_temp.net_for(1000, 2026) <> 865 then raise exception 'FAIL 1000 %', pg_temp.net_for(1000, 2026); end if;
  if pg_temp.net_for(1500, 2026) <> 1287.50 then raise exception 'FAIL 1500 %', pg_temp.net_for(1500, 2026); end if;
  if pg_temp.net_for(2500, 2026) <> 2132.50 then raise exception 'FAIL 2500 %', pg_temp.net_for(2500, 2026); end if;
  if pg_temp.net_for(3000, 2026) <> 2521.50 then raise exception 'FAIL 3000 %', pg_temp.net_for(3000, 2026); end if;
  if pg_temp.net_for(8000, 2026) <> 6471.50 then raise exception 'FAIL 8000 %', pg_temp.net_for(8000, 2026); end if;
  if pg_temp.net_for(10000, 2026) <> 7971.50 then raise exception 'FAIL 10000 %', pg_temp.net_for(10000, 2026); end if;
  if pg_temp.net_for(1000, 2027) <> 849 then raise exception 'FAIL 1000 in 2027 %', pg_temp.net_for(1000, 2027); end if;
  if pg_temp.net_for(1000, 2028) <> 833 then raise exception 'FAIL 1000 in 2028 %', pg_temp.net_for(1000, 2028); end if;
  if pg_temp.net_for(1000, 2031) <> 833 then raise exception 'FAIL 2028 set must stay in force'; end if;
  c := public.payroll_calc(10000, r2026);
  if (c ->> 'dsmf_employer')::numeric <> 1434 or (c ->> 'medical_employer')::numeric <> 87.5
     or (c ->> 'employer_cost')::numeric <> 11571.5 or (c ->> 'income_tax')::numeric <> 905 then
    raise exception 'FAIL 10000 employer side %', c;
  end if;
  if (public.payroll_calc(0, r2026) ->> 'net')::numeric <> 0 then raise exception 'FAIL zero gross'; end if;

  -- 2. Rate set lookup.
  if (public.payroll_rate_set_for(date '2026-12-01')).effective_from <> date '2026-01-01'
     or (public.payroll_rate_set_for(date '2027-01-01')).effective_from <> date '2027-01-01'
     or (public.payroll_rate_set_for(date '2025-12-01')).id is not null then
    raise exception 'FAIL rate set lookup';
  end if;

  -- The older helper answers with the same rules.
  if (select income_tax from public.az_payroll_statutory(400, 2026)) <> 6
     or (select taxable_income from public.az_payroll_statutory(400, 2026)) <> 200 then
    raise exception 'FAIL az_payroll_statutory';
  end if;
end $$;

-- 3. Drafts, as the admin.
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0b01-00000000000a');
do $$
declare
  n int;
  p record;
  v_set uuid := (public.payroll_rate_set_for(date '2026-03-01')).id;
begin
  n := public.calculate_monthly_payroll_drafts(3, 2026);
  if n <> 7 then raise exception 'FAIL draft count %', n; end if;

  select * into p from public.payrolls where period_year = 2026 and period_month = 3 and employee_id = '00000000-0000-0000-0b01-000000000400';
  if p.gross_salary <> 400 or p.dsmf_employee <> 26 or p.its_employee <> 2 or p.medical_employee <> 8 or p.income_tax <> 6
     or p.taxable_income <> 200 or p.net_salary <> 358 or p.dsmf_employer <> 74 or p.its_employer <> 2 or p.medical_employer <> 8
     or p.rate_set_id is distinct from v_set or p.status <> 'DRAFT' then
    raise exception 'FAIL 400 draft %', row_to_json(p);
  end if;
  if (select net_salary from public.payrolls where period_year = 2026 and period_month = 3 and employee_id = '00000000-0000-0000-0b01-000000001500') <> 1287.50
     or (select net_salary from public.payrolls where period_year = 2026 and period_month = 3 and employee_id = '00000000-0000-0000-0b01-000000010000') <> 7971.50 then
    raise exception 'FAIL draft nets';
  end if;

  -- A DRAFT is recalculated; a PAID row is not.
  update public.employees set base_salary = 1000 where id = '00000000-0000-0000-0b01-000000000400';
  perform public.calculate_monthly_payroll_drafts(3, 2026);
  if (select net_salary from public.payrolls where period_year = 2026 and period_month = 3 and employee_id = '00000000-0000-0000-0b01-000000000400') <> 865 then
    raise exception 'FAIL draft not recalculated';
  end if;
  perform public.calculate_monthly_payroll_drafts(2, 2026);
  select * into p from public.payrolls where id = '00000000-0000-0000-0b01-0000000000d1';
  if p.net_salary <> 881.73 or p.income_tax <> 27.27 or p.medical_employee is not null or p.rate_set_id is not null or p.status <> 'PAID' then
    raise exception 'FAIL paid row changed %', row_to_json(p);
  end if;

  -- 2027 period uses the 2027 set.
  perform public.calculate_monthly_payroll_drafts(1, 2027);
  if (select net_salary from public.payrolls where period_year = 2027 and period_month = 1 and employee_id = '00000000-0000-0000-0b01-000000001000') <> 849 then
    raise exception 'FAIL 2027 draft';
  end if;

  -- Admin may write a set.
  insert into public.payroll_rate_sets (effective_from, name, rules)
  select date '2029-01-01', 'PAY1 test', rules from public.payroll_rate_sets where effective_from = date '2028-01-01';
end $$;

-- 4. RLS for a viewer (no can_manage_hr): reads the sets, cannot write them.
select pg_temp.as_user('00000000-0000-0000-0b01-00000000000b');
do $$
begin
  if (select count(*) from public.payroll_rate_sets) < 3 then raise exception 'FAIL viewer cannot read sets'; end if;
  begin
    insert into public.payroll_rate_sets (effective_from, name, rules)
    select date '2030-01-01', 'PAY1 viewer', rules from public.payroll_rate_sets where effective_from = date '2028-01-01';
    raise exception 'FAIL viewer inserted a set';
  exception when insufficient_privilege then null;
  end;
  update public.payroll_rate_sets set name = 'hacked' where effective_from = date '2026-01-01';
  if exists (select 1 from public.payroll_rate_sets where name = 'hacked') then raise exception 'FAIL viewer updated a set'; end if;
  begin
    perform public.calculate_monthly_payroll_drafts(4, 2026);
    raise exception 'FAIL viewer calculated drafts';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
do $$
begin
  if has_table_privilege('anon', 'public.payroll_rate_sets', 'SELECT')
     or has_function_privilege('anon', 'public.payroll_calc(numeric, jsonb)', 'EXECUTE')
     or has_function_privilege('anon', 'public.payroll_rate_set_for(date, text, text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.calculate_monthly_payroll_drafts(integer, integer)', 'EXECUTE') then
    raise exception 'FAIL anon has access';
  end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
