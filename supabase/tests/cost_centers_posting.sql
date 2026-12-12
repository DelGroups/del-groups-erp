-- Checks supabase/migrations/20270111100000_cost_centers_posting.sql (CC-2): posting stamps Şöbə / Layihə on the P&L
-- lines only; a split rule splits each P&L line by its percentages with the last part taking the rounding, so every
-- document's debit and credit totals and the trial balance per account stay exactly what was posted; a storno copies
-- the dimensions; sales take the warehouse's Şöbə unless the header has one; the payroll payment takes the employee's
-- org-chart unit at the end of the month; a line's own Şöbə is kept; cc_set_document_dims works on drafts only.
-- One transaction, rolled back; the last line prints ALL CHECKS PASSED.

begin;
set local client_min_messages = warning;

insert into public.roles (name, permissions, description, is_system)
select v.name, v.perms::jsonb, 'CC-2 test', false
  from (values ('CC2 test: none', '{}'), ('CC2 test: seller', '{"can_create_invoice": true}')) as v(name, perms)
 where not exists (select 1 from public.roles r where r.name = v.name);
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0cc2-000000000000', 'cc2-n@example.test', '{"full_name": "CC2 None", "role_name": "CC2 test: none"}'),
  ('00000000-0000-0000-0cc2-000000000005', 'cc2-s@example.test', '{"full_name": "CC2 Seller", "role_name": "CC2 test: seller"}')
on conflict (id) do nothing;
update public.profiles p set is_active = true, role_id = r.id
  from (values
    ('00000000-0000-0000-0cc2-000000000000'::uuid, 'CC2 test: none'),
    ('00000000-0000-0000-0cc2-000000000005'::uuid, 'CC2 test: seller')
  ) as v(id, role_name)
  join public.roles r on r.name = v.role_name
 where p.id = v.id;

insert into public.employee_departments (id, code, name, sort_order) values
  ('00000000-0000-0000-0cc2-0000000000d1', 'cc2_meb', 'CC2 Mebel', 900),
  ('00000000-0000-0000-0cc2-0000000000d2', 'cc2_int', 'CC2 Interyer', 901),
  ('00000000-0000-0000-0cc2-0000000000d3', 'cc2_sat', 'CC2 Satış', 902),
  ('00000000-0000-0000-0cc2-0000000000d4', 'cc2_ofs', 'CC2 Ofis', 903);
insert into public.cost_split_rules (id, name) values ('00000000-0000-0000-0cc2-0000000000f1', 'CC2 Ofis (3)');
insert into public.cost_split_rule_lines (rule_id, department_id, percent) values
  ('00000000-0000-0000-0cc2-0000000000f1', '00000000-0000-0000-0cc2-0000000000d1', 40),
  ('00000000-0000-0000-0cc2-0000000000f1', '00000000-0000-0000-0cc2-0000000000d2', 30),
  ('00000000-0000-0000-0cc2-0000000000f1', '00000000-0000-0000-0cc2-0000000000d3', 30);
insert into public.projects (id, code, name) values ('00000000-0000-0000-0cc2-0000000000a9', 'CC2-P1', 'CC2 Layihə');
insert into public.warehouses (id, code, name, department_id) values
  ('00000000-0000-0000-0cc2-0000000000a1', 'CC2-W1', 'CC2 Anbar', '00000000-0000-0000-0cc2-0000000000d3');
insert into public.employees (id, code, full_name, department_id) values
  ('00000000-0000-0000-0cc2-0000000000e1', 'CC2-E1', 'CC2 Aysel', '00000000-0000-0000-0cc2-0000000000d4');
insert into public.org_positions (id, department_id, title) values
  ('00000000-0000-0000-0cc2-0000000000b9', '00000000-0000-0000-0cc2-0000000000d2', 'CC2 Dizayner');
-- Moved to Interyer on the 10th of last month: the payroll of last month goes to Interyer.
insert into public.org_assignments (position_id, employee_id, start_date) values
  ('00000000-0000-0000-0cc2-0000000000b9', '00000000-0000-0000-0cc2-0000000000e1',
   (date_trunc('month', current_date) - interval '1 month' + interval '9 days')::date);
set constraints all immediate;
set constraints all deferred;

create temp table cc2_acc on commit drop as
  select
    (select id from public.chart_of_accounts where statement = 'pnl' and account_type = 'expense' and is_active and not coalesce(is_group, false) order by code limit 1) as exp,
    (select id from public.chart_of_accounts where statement = 'pnl' and account_type = 'revenue' and is_active and not coalesce(is_group, false) order by code limit 1) as rev,
    (select id from public.chart_of_accounts where statement = 'balance' and account_type = 'asset' and is_active and not coalesce(is_group, false) order by code limit 1) as cash,
    (select id from public.chart_of_accounts where statement = 'balance' and account_type = 'liability' and is_active and not coalesce(is_group, false) order by code limit 1) as vat;

create temp table cc2_tb_before on commit drop as
  select coa_id, sum(debit) d, sum(credit) c from public.journal_entry_lines group by coa_id;

do $$
declare
  a record;
  meb uuid := '00000000-0000-0000-0cc2-0000000000d1';
  int_ uuid := '00000000-0000-0000-0cc2-0000000000d2';
  sat uuid := '00000000-0000-0000-0cc2-0000000000d3';
  ofs uuid := '00000000-0000-0000-0cc2-0000000000d4';
  proj uuid := '00000000-0000-0000-0cc2-0000000000a9';
  v_je uuid;
  v_rev uuid;
  v_n int;
  v_d numeric;
  v_c numeric;
  v_exp uuid := '00000000-0000-0000-0cc2-0000000000c1';
  v_sale uuid := '00000000-0000-0000-0cc2-0000000000c2';
  v_pay uuid := '00000000-0000-0000-0cc2-0000000000c3';
  v_tx uuid := '00000000-0000-0000-0cc2-0000000000c4';
begin
  select * into a from cc2_acc;
  if a.exp is null or a.rev is null or a.cash is null or a.vat is null then raise exception 'FAIL setup: no accounts'; end if;

  -- 1. Columns exist.
  if (select count(*) from information_schema.columns where table_schema = 'public'
       and (table_name, column_name) in (('sales', 'department_id'), ('sales', 'project_id'), ('purchases', 'department_id'),
                                         ('purchases', 'project_id'), ('expenses', 'split_rule_id'), ('expenses', 'project_id'))) <> 6
  then raise exception 'FAIL 1 columns'; end if;

  -- 2. An expense with a split rule + project: 100.01 expense + 18.00 VAT, paid 118.01 in cash.
  insert into public.expenses (id, code, category, amount, split_rule_id, project_id)
  values (v_exp, 'CC2-XR-1', 'CC2', 118.01, '00000000-0000-0000-0cc2-0000000000f1', proj);
  v_je := public.create_journal_entry(jsonb_build_object(
    'document_type', 'expense', 'document_id', v_exp, 'description', 'CC2 expense',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 100.01, 'credit', 0),
      jsonb_build_object('coa_id', a.vat, 'debit', 18, 'credit', 0),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 118.01))));
  select count(*), sum(debit) into v_n, v_d from public.journal_entry_lines where journal_entry_id = v_je and coa_id = a.exp;
  if v_n <> 3 or v_d <> 100.01 then raise exception 'FAIL 2 split into 3 lines summing 100.01 (got %, %)', v_n, v_d; end if;
  if (select debit from public.journal_entry_lines where journal_entry_id = v_je and department_id = meb) <> 40.00
     or (select debit from public.journal_entry_lines where journal_entry_id = v_je and coa_id = a.exp and department_id = int_) <> 30.00
     or (select debit from public.journal_entry_lines where journal_entry_id = v_je and coa_id = a.exp and department_id = sat) <> 30.01
  then raise exception 'FAIL 2 percentages / last line takes the rounding'; end if;
  if exists (select 1 from public.journal_entry_lines where journal_entry_id = v_je and coa_id = a.exp and project_id is distinct from proj)
  then raise exception 'FAIL 2 project on every P&L line'; end if;
  if exists (select 1 from public.journal_entry_lines where journal_entry_id = v_je and coa_id in (a.vat, a.cash)
              and (department_id is not null or project_id is not null))
  then raise exception 'FAIL 2 balance-sheet / cash lines keep no dimension'; end if;
  select sum(debit), sum(credit) into v_d, v_c from public.journal_entry_lines where journal_entry_id = v_je;
  if v_d <> 118.01 or v_c <> 118.01 then raise exception 'FAIL 2 document totals changed (%, %)', v_d, v_c; end if;

  -- 3. The storno keeps the dimensions: every Şöbə nets to zero.
  v_rev := public.reverse_journal_entry(v_je, 'CC2 test', current_date);
  if (select count(*) from public.journal_entry_lines where journal_entry_id = v_rev and department_id is not null) <> 3
  then raise exception 'FAIL 3 storno copies department'; end if;
  if exists (select department_id from public.journal_entry_lines where journal_entry_id in (v_je, v_rev) and department_id is not null
              group by department_id having sum(debit) <> sum(credit))
  then raise exception 'FAIL 3 Şöbə nets to zero after storno'; end if;
  if exists (select 1 from public.journal_entry_lines where journal_entry_id = v_rev and coa_id = a.exp and project_id is distinct from proj)
  then raise exception 'FAIL 3 storno copies project'; end if;

  -- 4. A sales invoice takes the warehouse's Şöbə; COGS too; the header's own Şöbə wins.
  insert into public.sales (id, doc_no, status, warehouse_id) values (v_sale, 'CC2-SS-1', 'draft', '00000000-0000-0000-0cc2-0000000000a1');
  v_je := public.create_journal_entry(jsonb_build_object(
    'document_type', 'invoice', 'document_id', v_sale,
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.cash, 'debit', 59, 'credit', 0),
      jsonb_build_object('coa_id', a.rev, 'debit', 0, 'credit', 50),
      jsonb_build_object('coa_id', a.vat, 'debit', 0, 'credit', 9))));
  if (select department_id from public.journal_entry_lines where journal_entry_id = v_je and coa_id = a.rev) is distinct from sat
  then raise exception 'FAIL 4 revenue gets the warehouse Şöbə'; end if;
  if exists (select 1 from public.journal_entry_lines where journal_entry_id = v_je and coa_id <> a.rev and department_id is not null)
  then raise exception 'FAIL 4 only the revenue line'; end if;
  update public.sales set department_id = meb, project_id = proj where id = v_sale;
  v_je := public.create_journal_entry(jsonb_build_object(
    'document_type', 'sale_cogs', 'document_id', v_sale,
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 20, 'credit', 0),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 20))));
  if (select department_id from public.journal_entry_lines where journal_entry_id = v_je and coa_id = a.exp) is distinct from meb
     or (select project_id from public.journal_entry_lines where journal_entry_id = v_je and coa_id = a.exp) is distinct from proj
  then raise exception 'FAIL 4 header Şöbə / project win'; end if;

  -- 5. The payroll payment: the employee's org-chart unit at the end of the payroll month (not the card's).
  insert into public.payrolls (id, employee_id, period_year, period_month)
  values (v_pay, '00000000-0000-0000-0cc2-0000000000e1',
          extract(year from current_date - interval '1 month')::int, extract(month from current_date - interval '1 month')::int);
  insert into public.accounts (id, code, name) values ('00000000-0000-0000-0cc2-0000000000a8', 'CC2-K1', 'CC2 Kassa');
  insert into public.transactions (id, account_id, type, amount, source_type, source_id)
  values (v_tx, '00000000-0000-0000-0cc2-0000000000a8', 'Mədaxil', 700, 'payroll', v_pay);
  v_je := public.create_journal_entry(jsonb_build_object(
    'source_type', 'cash_transaction', 'source_id', v_tx,
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 700, 'credit', 0),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 700))));
  if (select department_id from public.journal_entry_lines where journal_entry_id = v_je and coa_id = a.exp) is distinct from int_
  then raise exception 'FAIL 5 payroll gets the org-chart unit'; end if;
  if (public._cc_employee_department('00000000-0000-0000-0cc2-0000000000e1',
        (date_trunc('month', current_date) - interval '1 month')::date)) is distinct from ofs
  then raise exception 'FAIL 5 before the assignment the card''s unit is used'; end if;

  -- 6. A line's own Şöbə is kept; no document = no dimension.
  v_je := public.create_journal_entry(jsonb_build_object(
    'document_type', 'manual', 'split_rule_id', '00000000-0000-0000-0cc2-0000000000f1',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 10, 'credit', 0, 'department_id', ofs),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 10))));
  if (select count(*) from public.journal_entry_lines where journal_entry_id = v_je) <> 2
     or (select department_id from public.journal_entry_lines where journal_entry_id = v_je and coa_id = a.exp) is distinct from ofs
  then raise exception 'FAIL 6 line Şöbə kept, not split'; end if;
  v_je := public.create_journal_entry(jsonb_build_object(
    'document_type', 'manual',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 10, 'credit', 0),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 10))));
  if exists (select 1 from public.journal_entry_lines where journal_entry_id = v_je and (department_id is not null or project_id is not null))
  then raise exception 'FAIL 6 no dimension without a source'; end if;

  -- 7. Trial balance: per account, the change equals exactly what the documents posted.
  if exists (
    with now_tb as (select coa_id, sum(debit) d, sum(credit) c from public.journal_entry_lines group by coa_id),
    diff as (
      select n.coa_id, n.d - coalesce(b.d, 0) dd, n.c - coalesce(b.c, 0) dc
        from now_tb n left join cc2_tb_before b on b.coa_id = n.coa_id),
    expected(coa_id, dd, dc) as (values
      (a.exp, 100.01 + 0 + 20 + 700 + 10 + 10, 100.01), (a.vat, 18::numeric, 18 + 9::numeric),
      (a.cash, 118 + 0.01 + 59, 118.01 + 20 + 700 + 10 + 10), (a.rev, 0::numeric, 50::numeric))
    select 1 from diff d left join expected e on e.coa_id = d.coa_id
     where d.dd <> coalesce(e.dd, 0) or d.dc <> coalesce(e.dc, 0))
  then raise exception 'FAIL 7 trial balance changed beyond the posted amounts'; end if;
  select sum(debit), sum(credit) into v_d, v_c from public.journal_entry_lines;
  if v_d <> v_c then raise exception 'FAIL 7 trial balance out of balance'; end if;
end
$$;
set constraints all immediate;
set constraints all deferred;

-- 8. cc_set_document_dims: drafts only, needs a sales permission.
do $$
declare
  v_sale uuid := '00000000-0000-0000-0cc2-0000000000c5';
begin
  insert into public.sales (id, doc_no, status) values (v_sale, 'CC2-SS-2', 'draft');
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0cc2-000000000005","role":"authenticated"}', true);
  perform public.cc_set_document_dims('sale', v_sale, '00000000-0000-0000-0cc2-0000000000d2', '00000000-0000-0000-0cc2-0000000000a9');
  if (select department_id from public.sales where id = v_sale) is distinct from '00000000-0000-0000-0cc2-0000000000d2'::uuid
  then raise exception 'FAIL 8 header set'; end if;
  begin
    update public.sales set status = 'cancelled' where id = v_sale;
    perform public.cc_set_document_dims('sale', v_sale, null, null);
    raise exception 'FAIL 8 a non-draft was changed';
  exception when sqlstate '22023' then null;
  end;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0cc2-000000000000","role":"authenticated"}', true);
  begin
    perform public.cc_set_document_dims('sale', v_sale, null, null);
    raise exception 'FAIL 8 no permission';
  exception when sqlstate '42501' then null;
  end;
  perform set_config('request.jwt.claims', '', true);
end
$$;

-- 9. Internal helpers are not callable by users.
do $$
begin
  if has_function_privilege('authenticated', 'public._cc_stamp_entry(uuid, uuid, uuid, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._cc_stamp_new_entry(uuid, jsonb, text, uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._cc_document_dims(text, uuid)', 'execute')
     or has_function_privilege('anon', 'public.cc_set_document_dims(text, uuid, uuid, uuid)', 'execute')
  then raise exception 'FAIL 9 grants'; end if;
end
$$;

select 'ALL CHECKS PASSED';
rollback;
