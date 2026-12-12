-- Checks supabase/migrations/20270113100000_cost_centers_assign.sql (CC-4): old posted documents get a Şöbə / Layihə in
-- bulk. Only department_id / project_id of P&L lines and document headers change (a split rule may split a P&L line
-- into parts that add up to it); the trial balance per account and every entry's balance stay the same after an
-- assignment, a split and an undo; balance-sheet lines are never touched; lines that already have a Şöbə are kept
-- unless "overwrite"; a closed period is skipped; every change is in the audit log and an undo puts the old values
-- back; the preview changes nothing; only admins and finance managers may. One transaction, rolled back; the last
-- line prints ALL CHECKS PASSED.

begin;
set local client_min_messages = warning;

insert into public.roles (name, permissions, description, is_system)
select v.name, v.perms::jsonb, 'CC-4 test', false
  from (values ('CC4 test: none', '{"can_view_financial_reports": true}'), ('CC4 test: finance', '{"can_manage_finance": true}')) as v(name, perms)
 where not exists (select 1 from public.roles r where r.name = v.name);
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0cc4-000000000001', 'cc4-n@example.test', '{"full_name": "CC4 None", "role_name": "CC4 test: none"}'),
  ('00000000-0000-0000-0cc4-000000000002', 'cc4-f@example.test', '{"full_name": "CC4 Finance", "role_name": "CC4 test: finance"}')
on conflict (id) do nothing;
update public.profiles p set is_active = true, role_id = r.id
  from (values
    ('00000000-0000-0000-0cc4-000000000001'::uuid, 'CC4 test: none'),
    ('00000000-0000-0000-0cc4-000000000002'::uuid, 'CC4 test: finance')
  ) as v(id, role_name)
  join public.roles r on r.name = v.role_name
 where p.id = v.id;

insert into public.employee_departments (id, code, name, sort_order) values
  ('00000000-0000-0000-0cc4-0000000000d1', 'cc4_a', 'CC4 A', 900),
  ('00000000-0000-0000-0cc4-0000000000d2', 'cc4_b', 'CC4 B', 901),
  ('00000000-0000-0000-0cc4-0000000000d3', 'cc4_c', 'CC4 C', 902);
insert into public.employee_departments (id, code, name, sort_order, closed_on) values
  ('00000000-0000-0000-0cc4-0000000000d4', 'cc4_x', 'CC4 Closed', 903, current_date - 1);
insert into public.cost_split_rules (id, name) values ('00000000-0000-0000-0cc4-0000000000f1', 'CC4 A/B');
insert into public.cost_split_rule_lines (rule_id, department_id, percent) values
  ('00000000-0000-0000-0cc4-0000000000f1', '00000000-0000-0000-0cc4-0000000000d1', 60),
  ('00000000-0000-0000-0cc4-0000000000f1', '00000000-0000-0000-0cc4-0000000000d2', 40);
insert into public.projects (id, code, name) values ('00000000-0000-0000-0cc4-0000000000a9', 'CC4-P1', 'CC4 Layihə');
insert into public.warehouses (id, code, name) values ('00000000-0000-0000-0cc4-0000000000a1', 'CC4-W1', 'CC4 Anbar');
insert into public.employees (id, code, full_name, department_id) values
  ('00000000-0000-0000-0cc4-0000000000e1', 'CC4-E1', 'CC4 Aysel', '00000000-0000-0000-0cc4-0000000000d3');
insert into public.accounts (id, code, name) values ('00000000-0000-0000-0cc4-0000000000a8', 'CC4-K1', 'CC4 Kassa');
set constraints all immediate;
set constraints all deferred;

create temp table cc4_acc on commit drop as
  select
    (select id from public.chart_of_accounts where statement = 'pnl' and account_type = 'expense' and is_active and not coalesce(is_group, false) order by code limit 1) as exp,
    (select id from public.chart_of_accounts where statement = 'pnl' and account_type = 'revenue' and is_active and not coalesce(is_group, false) order by code limit 1) as rev,
    (select id from public.chart_of_accounts where statement = 'balance' and account_type = 'asset' and is_active and not coalesce(is_group, false) order by code limit 1) as cash,
    (select id from public.chart_of_accounts where statement = 'balance' and account_type = 'liability' and is_active and not coalesce(is_group, false) order by code limit 1) as vat;
create temp table cc4_ids (name text primary key, id uuid) on commit drop;
create temp table cc4_tb (coa_id uuid primary key, d numeric, c numeric) on commit drop;
create temp table cc4_bs (id uuid primary key, coa_id uuid, debit numeric, credit numeric, department_id uuid, project_id uuid) on commit drop;

-- Old documents, posted before cost centres: their lines carry no Şöbə / Layihə.
do $$
declare
  a record;
  v_sale uuid := '00000000-0000-0000-0cc4-0000000000c1';
  v_pur uuid := '00000000-0000-0000-0cc4-0000000000c2';
  v_exp uuid := '00000000-0000-0000-0cc4-0000000000c3';
  v_pay uuid := '00000000-0000-0000-0cc4-0000000000c4';
  v_tx uuid := '00000000-0000-0000-0cc4-0000000000c5';
  v_old uuid := '00000000-0000-0000-0cc4-0000000000c6';
  v_je uuid;
begin
  select * into a from cc4_acc;
  if a.exp is null or a.rev is null or a.cash is null or a.vat is null then raise exception 'FAIL setup: no accounts'; end if;
  insert into public.sales (id, doc_no, status, warehouse_id, doc_date) values (v_sale, 'CC4-SS-1', 'draft', '00000000-0000-0000-0cc4-0000000000a1', '2097-05-10');
  insert into public.purchases (id, invoice_number, doc_date) values (v_pur, 'CC4-PU-1', '2097-05-11');
  insert into public.expenses (id, code, category, amount, employee_id, expense_date) values (v_exp, 'CC4-XR-1', 'CC4', 118.01, '00000000-0000-0000-0cc4-0000000000e1', '2097-05-12');
  insert into public.sales (id, doc_no, status, doc_date) values (v_old, 'CC4-SS-OLD', 'draft', '2097-06-03');
  insert into public.payrolls (id, employee_id, period_year, period_month) values (v_pay, '00000000-0000-0000-0cc4-0000000000e1', 2097, 5);
  insert into public.transactions (id, account_id, type, amount, source_type, source_id)
  values (v_tx, '00000000-0000-0000-0cc4-0000000000a8', 'Məxaric', 700, 'payroll', v_pay);

  v_je := public.create_journal_entry(jsonb_build_object('document_type', 'invoice', 'document_id', v_sale, 'entry_date', '2097-05-10',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.cash, 'debit', 118, 'credit', 0),
      jsonb_build_object('coa_id', a.rev, 'debit', 0, 'credit', 100),
      jsonb_build_object('coa_id', a.vat, 'debit', 0, 'credit', 18))));
  insert into cc4_ids values ('sale_inv', v_je);
  v_je := public.create_journal_entry(jsonb_build_object('document_type', 'sale_cogs', 'document_id', v_sale, 'entry_date', '2097-05-10',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 40, 'credit', 0),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 40))));
  insert into cc4_ids values ('sale_cogs', v_je);
  v_je := public.create_journal_entry(jsonb_build_object('document_type', 'bill', 'document_id', v_pur, 'entry_date', '2097-05-11',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 50, 'credit', 0),
      jsonb_build_object('coa_id', a.vat, 'debit', 9, 'credit', 0),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 59))));
  insert into cc4_ids values ('bill', v_je);
  v_je := public.create_journal_entry(jsonb_build_object('document_type', 'expense', 'document_id', v_exp, 'entry_date', '2097-05-12',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 100.01, 'credit', 0),
      jsonb_build_object('coa_id', a.vat, 'debit', 18, 'credit', 0),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 118.01))));
  insert into cc4_ids values ('expense', v_je);
  v_je := public.create_journal_entry(jsonb_build_object('source_type', 'cash_transaction', 'source_id', v_tx, 'entry_date', '2097-05-31',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.exp, 'debit', 700, 'credit', 0),
      jsonb_build_object('coa_id', a.cash, 'debit', 0, 'credit', 700))));
  insert into cc4_ids values ('payroll', v_je);
  v_je := public.create_journal_entry(jsonb_build_object('document_type', 'invoice', 'document_id', v_old, 'entry_date', '2097-06-03',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_id', a.cash, 'debit', 30, 'credit', 0),
      jsonb_build_object('coa_id', a.rev, 'debit', 0, 'credit', 30))));
  insert into cc4_ids values ('old', v_je);
  -- Make them "old": no dimensions anywhere, then June is closed.
  update public.journal_entry_lines set department_id = null, project_id = null
   where journal_entry_id in (select id from cc4_ids);
  insert into public.accounting_periods (period_year, period_month, status) values (2097, 6, 'closed');
  -- The warehouse gets its Şöbə only now: the suggestion for the sale.
  update public.warehouses set department_id = '00000000-0000-0000-0cc4-0000000000d2' where id = '00000000-0000-0000-0cc4-0000000000a1';
end
$$;

insert into cc4_tb select coa_id, sum(debit), sum(credit) from public.journal_entry_lines group by coa_id;
insert into cc4_bs select l.id, l.coa_id, l.debit, l.credit, l.department_id, l.project_id
  from public.journal_entry_lines l where not public._cc_is_pnl_account(l.coa_id);
set constraints all immediate;
set constraints all deferred;

create or replace function pg_temp.cc4_books_unchanged(p_where text) returns void language plpgsql as $f$
begin
  if exists (
    with now_tb as (select coa_id, sum(debit) d, sum(credit) c from public.journal_entry_lines group by coa_id)
    select 1 from now_tb n full join cc4_tb b on b.coa_id = n.coa_id
     where coalesce(n.d, 0) <> coalesce(b.d, 0) or coalesce(n.c, 0) <> coalesce(b.c, 0))
  then raise exception 'FAIL % trial balance per account changed', p_where; end if;
  if exists (select journal_entry_id from public.journal_entry_lines where journal_entry_id in (select id from cc4_ids)
              group by journal_entry_id having sum(debit) <> sum(credit))
  then raise exception 'FAIL % an entry is out of balance', p_where; end if;
  if exists (select 1 from cc4_bs b left join public.journal_entry_lines l on l.id = b.id
              where l.id is null or l.coa_id <> b.coa_id or l.debit <> b.debit or l.credit <> b.credit
                 or l.department_id is distinct from b.department_id or l.project_id is distinct from b.project_id)
  then raise exception 'FAIL % a balance-sheet line changed', p_where; end if;
  if exists (select 1 from public.journal_entry_lines l where not public._cc_is_pnl_account(l.coa_id)
              and not exists (select 1 from cc4_bs b where b.id = l.id))
  then raise exception 'FAIL % a balance-sheet line was added', p_where; end if;
end
$f$;

do $$
declare
  a record;
  A_ uuid := '00000000-0000-0000-0cc4-0000000000d1';
  B_ uuid := '00000000-0000-0000-0cc4-0000000000d2';
  C_ uuid := '00000000-0000-0000-0cc4-0000000000d3';
  X_ uuid := '00000000-0000-0000-0cc4-0000000000d4';
  R_ uuid := '00000000-0000-0000-0cc4-0000000000f1';
  P_ uuid := '00000000-0000-0000-0cc4-0000000000a9';
  v_sale uuid := '00000000-0000-0000-0cc4-0000000000c1';
  v_pur uuid := '00000000-0000-0000-0cc4-0000000000c2';
  v_exp uuid := '00000000-0000-0000-0cc4-0000000000c3';
  v_pay uuid := '00000000-0000-0000-0cc4-0000000000c4';
  v_old uuid := '00000000-0000-0000-0cc4-0000000000c6';
  d0 date := '2097-05-01';
  d1 date := '2097-06-30';
  r jsonb;
  b1 uuid;
  b2 uuid;
  b3 uuid;
  b4 uuid;
  v_n int;
  v_line uuid;
begin
  select * into a from cc4_acc;

  -- 1. The list: every kind, its amounts, the suggestion and where it comes from; a closed period is flagged.
  if (select count(*) from public.cc_unassigned_documents(d0, d1)) <> 5
  then raise exception 'FAIL 1 five documents (got %)', (select count(*) from public.cc_unassigned_documents(d0, d1)); end if;
  if not exists (select 1 from public.cc_unassigned_documents(d0, d1)
                  where kind = 'sale' and document_id = v_sale and revenue = 100 and cost = 40 and line_count = 2
                    and suggested_department_id = B_ and suggestion_source = 'warehouse' and warehouse_name = 'CC4 Anbar')
  then raise exception 'FAIL 1 sale row'; end if;
  if not exists (select 1 from public.cc_unassigned_documents(d0, d1)
                  where kind = 'expense' and document_id = v_exp and cost = 100.01 and suggested_department_id = C_ and suggestion_source = 'employee')
  then raise exception 'FAIL 1 expense row'; end if;
  if not exists (select 1 from public.cc_unassigned_documents(d0, d1)
                  where kind = 'payroll' and document_id = v_pay and cost = 700 and suggested_department_id = C_)
  then raise exception 'FAIL 1 payroll row'; end if;
  if not exists (select 1 from public.cc_unassigned_documents(d0, d1) where kind = 'purchase' and document_id = v_pur and cost = 50 and suggested_department_id is null)
  then raise exception 'FAIL 1 purchase row'; end if;
  if not (select closed_period from public.cc_unassigned_documents(d0, d1) where document_id = v_old)
  then raise exception 'FAIL 1 closed period flagged'; end if;
  if (select count(*) from public.cc_unassigned_documents(d0, d1, 'sale')) <> 2
     or (select count(*) from public.cc_unassigned_documents(d0, d1, null, null, null, '00000000-0000-0000-0cc4-0000000000a1')) <> 1
     or (select count(*) from public.cc_unassigned_documents(d0, d1, null, null, a.rev)) <> 2
  then raise exception 'FAIL 1 filters'; end if;

  -- 2. The preview says what will happen and changes nothing.
  r := public.cc_assign_preview(jsonb_build_array(jsonb_build_object('kind', 'expense', 'id', v_exp)), null, R_, null, false);
  if r->'results'->0->>'status' <> 'ok' or (r->'results'->0->>'parts')::int <> 1 or (r->'results'->0->>'lines')::int <> 1
  then raise exception 'FAIL 2 preview result %', r; end if;
  if exists (select 1 from public.journal_entry_lines where journal_entry_id = (select id from cc4_ids where name = 'expense') and department_id is not null)
     or (select count(*) from public.journal_entry_lines where journal_entry_id = (select id from cc4_ids where name = 'expense')) <> 3
     or exists (select 1 from public.cost_center_assign_batches)
  then raise exception 'FAIL 2 preview changed something'; end if;

  -- 3. One Şöbə + project on a sale and a purchase.
  r := public.cc_assign_documents(jsonb_build_array(jsonb_build_object('kind', 'sale', 'id', v_sale), jsonb_build_object('kind', 'purchase', 'id', v_pur)), A_, null, P_, false);
  b1 := (r->>'batch_id')::uuid;
  if b1 is null or (r->>'documents')::int <> 2 or (r->>'lines')::int <> 3 then raise exception 'FAIL 3 result %', r; end if;
  if exists (select 1 from public.journal_entry_lines l where l.journal_entry_id in (select id from cc4_ids where name in ('sale_inv', 'sale_cogs', 'bill'))
              and public._cc_is_pnl_account(l.coa_id) and (l.department_id is distinct from A_ or l.project_id is distinct from P_))
  then raise exception 'FAIL 3 P&L lines get the Şöbə and project'; end if;
  if (select department_id from public.sales where id = v_sale) is distinct from A_ or (select project_id from public.sales where id = v_sale) is distinct from P_
     or (select department_id from public.purchases where id = v_pur) is distinct from A_
  then raise exception 'FAIL 3 headers'; end if;
  if (select count(*) from public.cost_center_assign_log where batch_id = b1 and target = 'line') <> 3
     or (select count(*) from public.cost_center_assign_log where batch_id = b1 and target = 'header') <> 2
     or exists (select 1 from public.cost_center_assign_log where batch_id = b1 and target = 'line'
                 and (old_department_id is not null or new_department_id is distinct from A_ or old_debit <> new_debit or old_credit <> new_credit or inserted))
  then raise exception 'FAIL 3 audit rows'; end if;
  perform pg_temp.cc4_books_unchanged('3');

  -- 4. A split rule on the expense: 100.01 → 60.01 + 40.00, header remembers the rule.
  r := public.cc_assign_documents(jsonb_build_array(jsonb_build_object('kind', 'expense', 'id', v_exp)), null, R_, null, false);
  b2 := (r->>'batch_id')::uuid;
  if (select count(*) from public.journal_entry_lines l where l.journal_entry_id = (select id from cc4_ids where name = 'expense') and l.coa_id = a.exp) <> 2
     or (select debit from public.journal_entry_lines l where l.journal_entry_id = (select id from cc4_ids where name = 'expense') and l.department_id = A_) <> 60.01
     or (select debit from public.journal_entry_lines l where l.journal_entry_id = (select id from cc4_ids where name = 'expense') and l.department_id = B_) <> 40.00
  then raise exception 'FAIL 4 split'; end if;
  if (select split_rule_id from public.expenses where id = v_exp) is distinct from R_ or (select department_id from public.expenses where id = v_exp) is not null
  then raise exception 'FAIL 4 expense header'; end if;
  if (select count(*) from public.cost_center_assign_log where batch_id = b2 and inserted) <> 1
  then raise exception 'FAIL 4 the new part is logged'; end if;
  perform pg_temp.cc4_books_unchanged('4');

  -- 5. Each document's own suggestion (payroll → the employee's unit); the closed June is skipped.
  r := public.cc_assign_documents(jsonb_build_array(
         jsonb_build_object('kind', 'payroll', 'id', v_pay, 'department_id', C_),
         jsonb_build_object('kind', 'sale', 'id', v_old, 'department_id', C_)), null, null, null, false);
  b3 := (r->>'batch_id')::uuid;
  if (select department_id from public.journal_entry_lines l where l.journal_entry_id = (select id from cc4_ids where name = 'payroll') and l.coa_id = a.exp) is distinct from C_
  then raise exception 'FAIL 5 payroll'; end if;
  if not exists (select 1 from jsonb_array_elements(r->'results') e where e->>'id' = v_old::text and e->>'status' = 'periodClosed')
     or exists (select 1 from public.journal_entry_lines where journal_entry_id = (select id from cc4_ids where name = 'old') and department_id is not null)
  then raise exception 'FAIL 5 closed period skipped (%)', r; end if;
  if not (select per_document from public.cost_center_assign_batches where id = b3) then raise exception 'FAIL 5 per-document batch'; end if;
  perform pg_temp.cc4_books_unchanged('5');

  -- 6. A line that has a Şöbə is kept unless "overwrite"; a closed Şöbə is refused.
  r := public.cc_assign_documents(jsonb_build_array(jsonb_build_object('kind', 'sale', 'id', v_sale)), B_, null, null, false);
  if r->>'batch_id' is not null or r->'results'->0->>'status' <> 'nothing'
     or exists (select 1 from public.journal_entry_lines where journal_entry_id in (select id from cc4_ids where name in ('sale_inv', 'sale_cogs')) and department_id = B_)
  then raise exception 'FAIL 6 kept without overwrite (%)', r; end if;
  r := public.cc_assign_documents(jsonb_build_array(jsonb_build_object('kind', 'sale', 'id', v_sale)), B_, null, null, true);
  b4 := (r->>'batch_id')::uuid;
  if exists (select 1 from public.journal_entry_lines l where l.journal_entry_id in (select id from cc4_ids where name in ('sale_inv', 'sale_cogs'))
              and public._cc_is_pnl_account(l.coa_id) and (l.department_id is distinct from B_ or l.project_id is distinct from P_))
     or (select department_id from public.sales where id = v_sale) is distinct from B_
  then raise exception 'FAIL 6 overwrite (Şöbə replaced, project kept)'; end if;
  begin
    perform public.cc_assign_documents(jsonb_build_array(jsonb_build_object('kind', 'purchase', 'id', v_pur)), X_, null, null, true);
    raise exception 'FAIL 6 closed Şöbə accepted';
  exception when invalid_parameter_value then
    if sqlerrm <> 'costCenters.errors.departmentClosed' then raise; end if;
  end;
  perform pg_temp.cc4_books_unchanged('6');

  -- 7. Undo: the overwrite goes back to A, the split goes back to one line (the part becomes zero).
  r := public.cc_assign_undo(b4);
  if exists (select 1 from public.journal_entry_lines l where l.journal_entry_id in (select id from cc4_ids where name in ('sale_inv', 'sale_cogs'))
              and public._cc_is_pnl_account(l.coa_id) and l.department_id is distinct from A_)
     or (select department_id from public.sales where id = v_sale) is distinct from A_
  then raise exception 'FAIL 7 undo overwrite'; end if;
  r := public.cc_assign_undo(b2);
  if (select count(*) from public.journal_entry_lines l where l.journal_entry_id = (select id from cc4_ids where name = 'expense') and l.coa_id = a.exp and l.debit <> 0) <> 1
     or (select debit from public.journal_entry_lines l where l.journal_entry_id = (select id from cc4_ids where name = 'expense') and l.coa_id = a.exp and l.debit <> 0) <> 100.01
     or exists (select 1 from public.journal_entry_lines l where l.journal_entry_id = (select id from cc4_ids where name = 'expense') and l.department_id is not null)
     or (select split_rule_id from public.expenses where id = v_exp) is not null
  then raise exception 'FAIL 7 undo split'; end if;
  if (select undone_at from public.cost_center_assign_batches where id = b2) is null
     or (select count(*) from public.cost_center_assign_log where batch_id = b2 and action = 'undo') <> 3
  then raise exception 'FAIL 7 undo is logged'; end if;
  perform pg_temp.cc4_books_unchanged('7');
  -- The zero part does not show in the P&L drill-down nor in the list.
  if exists (select 1 from public.cc_pl_cell_lines(d0, d1, 'department', null, false) where debit = 0 and credit = 0)
  then raise exception 'FAIL 7 zero line in the drill-down'; end if;
  if (select line_count from public.cc_unassigned_documents(d0, d1, 'expense') where document_id = v_exp) <> 1
  then raise exception 'FAIL 7 zero line in the list'; end if;
  begin
    perform public.cc_assign_undo(b2);
    raise exception 'FAIL 7 undo twice';
  exception when invalid_parameter_value then
    if sqlerrm <> 'costCenters.errors.alreadyUndone' then raise; end if;
  end;
  -- The split can be done again after its undo.
  r := public.cc_assign_documents(jsonb_build_array(jsonb_build_object('kind', 'expense', 'id', v_exp)), null, R_, null, false);
  if (select sum(debit) from public.journal_entry_lines l where l.journal_entry_id = (select id from cc4_ids where name = 'expense') and l.coa_id = a.exp) <> 100.01
     or exists (select 1 from public.journal_entry_lines l where l.journal_entry_id = (select id from cc4_ids where name = 'expense') and l.coa_id = a.exp and l.debit <> 0 and l.department_id is null)
  then raise exception 'FAIL 7 split again'; end if;
  perform pg_temp.cc4_books_unchanged('7b');

  -- 8. A line changed after the batch: its undo is refused.
  select id into v_line from public.journal_entry_lines where journal_entry_id = (select id from cc4_ids where name = 'payroll') and coa_id = a.exp;
  update public.journal_entry_lines set department_id = B_ where id = v_line;
  begin
    perform public.cc_assign_undo(b3);
    raise exception 'FAIL 8 conflicting undo accepted';
  exception when serialization_failure then
    if sqlerrm <> 'costCenters.errors.undoConflict' then raise; end if;
  end;
  update public.journal_entry_lines set department_id = C_ where id = v_line;
  perform public.cc_assign_undo(b3);
  if (select department_id from public.journal_entry_lines where id = v_line) is not null then raise exception 'FAIL 8 undo after fixing'; end if;

  -- 9. Bad input.
  begin
    perform public.cc_assign_documents(jsonb_build_array(jsonb_build_object('kind', 'sale', 'id', v_sale)), A_, R_, null, false);
    raise exception 'FAIL 9 Şöbə and rule together accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.cc_assign_documents('[]'::jsonb, A_, null, null, false);
    raise exception 'FAIL 9 empty list accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.cc_assign_documents(jsonb_build_array(jsonb_build_object('kind', 'invoice', 'id', v_sale)), A_, null, null, false);
    raise exception 'FAIL 9 unknown kind accepted';
  exception when invalid_parameter_value then null;
  end;
end
$$;
set constraints all immediate;
set constraints all deferred;

-- 10. Permissions: finance managers may, anyone else (even with financial reports) may not; grants.
do $$
declare
  v_sale uuid := '00000000-0000-0000-0cc4-0000000000c1';
  r jsonb;
begin
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0cc4-000000000001","role":"authenticated"}', true);
  begin
    perform 1 from public.cc_unassigned_documents('2097-05-01', '2097-06-30');
    raise exception 'FAIL 10 list without the right';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.cc_assign_documents(jsonb_build_array(jsonb_build_object('kind', 'sale', 'id', v_sale)), '00000000-0000-0000-0cc4-0000000000d3', null, null, true);
    raise exception 'FAIL 10 assign without the right';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.cc_assign_undo((select id from public.cost_center_assign_batches order by created_at limit 1));
    raise exception 'FAIL 10 undo without the right';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0cc4-000000000002","role":"authenticated"}', true);
  r := public.cc_assign_documents(jsonb_build_array(jsonb_build_object('kind', 'sale', 'id', v_sale)), '00000000-0000-0000-0cc4-0000000000d3', null, null, true);
  if (select created_by from public.cost_center_assign_batches where id = (r->>'batch_id')::uuid) is distinct from '00000000-0000-0000-0cc4-000000000002'::uuid
     or exists (select 1 from public.cost_center_assign_log where batch_id = (r->>'batch_id')::uuid and changed_by is distinct from '00000000-0000-0000-0cc4-000000000002'::uuid)
  then raise exception 'FAIL 10 who is logged'; end if;
  perform set_config('request.jwt.claims', '', true);

  if has_function_privilege('anon', 'public.cc_assign_documents(jsonb,uuid,uuid,uuid,boolean)', 'execute')
     or has_function_privilege('anon', 'public.cc_unassigned_documents(date,date,text,uuid,uuid,uuid,integer)', 'execute')
     or has_function_privilege('anon', 'public.cc_assign_undo(uuid)', 'execute')
     or has_function_privilege('anon', 'public.cc_assign_preview(jsonb,uuid,uuid,uuid,boolean)', 'execute')
     or not has_function_privilege('authenticated', 'public.cc_assign_documents(jsonb,uuid,uuid,uuid,boolean)', 'execute')
     or has_function_privilege('authenticated', 'public._cc_assign_run(jsonb,uuid,uuid,uuid,boolean)', 'execute')
     or has_function_privilege('authenticated', 'public._cc_doc_index()', 'execute')
     or has_function_privilege('authenticated', 'public._cc_assign_allowed()', 'execute')
     or has_table_privilege('authenticated', 'public.cost_center_assign_log', 'insert')
     or has_table_privilege('authenticated', 'public.cost_center_assign_batches', 'update')
     or has_table_privilege('anon', 'public.cost_center_assign_log', 'select')
  then raise exception 'FAIL 10 grants'; end if;
end
$$;
set constraints all immediate;

select 'ALL CHECKS PASSED';
rollback;
