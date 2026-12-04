-- Checks supabase/migrations/20261215100000_purchase_layer_fixes.sql (FIX-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED.
-- Leaves test rows behind: run it on a throwaway database only.
--
-- One purchase, both posting paths (draft + post, and the one-step event):
--   P1 on two lines: 10 x 2.00 and 10 x 4.00; P2 on one line: 5 x 10.00   (items 110.00)
--   additional expenses: transport 22.00 paid on the spot from cash, customs 11.00 unpaid (33.00)
--   total 143.00, paid to the supplier 43.00.
-- Expected:
--   layers  P1 (20 + 40 + 33 * 60/110) / 20 = 3.90, P2 (50 + 33 * 50/110) / 5 = 13.00; sum 143.00 = 205.01 debit
--   ledger  Dt 205.01 143 / Kt 531.01 143; Dt 531.01 43 / Kt cash; Dt 531.01 22 / Kt cash; nothing on 731.01
--   invoice paid 65.00, debt 78.00; supplier balance 78.00 per purchase (= its 531.01 balance).

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0f1e-00000000000a', 'fix1-admin@example.test', '{"full_name": "Fix One", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0f1e-00000000000a';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0f1e-0000000000a1', 'FIX1-W', 'FIX-1 anbar', false, now())
on conflict (id) do nothing;
insert into public.suppliers (id, full_name) values
  ('00000000-0000-0000-0f1e-0000000000d1', 'FIX-1 supplier one'),
  ('00000000-0000-0000-0f1e-0000000000d2', 'FIX-1 supplier two')
on conflict (id) do nothing;
insert into public.accounts (id, code, name, balance) values
  ('00000000-0000-0000-0f1e-0000000000c1', 'FIX1-CASH', 'FIX-1 kassa', 0)
on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode) values
  ('00000000-0000-0000-0f1e-000000000001', 'FIX1-P1', 'FIX-1 product one', 0, 0, false, false, 'standard'),
  ('00000000-0000-0000-0f1e-000000000002', 'FIX1-P2', 'FIX-1 product two', 0, 0, false, false, 'standard')
on conflict (id) do nothing;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0f1e-00000000000a","role":"authenticated"}', false);

-- Cash for the payments.
select public.post_cash_transaction('00000000-0000-0000-0f1e-0000000000c1', 'Mədaxil', 1000, 'Digər', 'FIX-1 cash in', null, null, null);

create or replace function pg_temp.lines(p_purchase uuid) returns table (code text, debit numeric, credit numeric, n bigint) language sql as $$
  select c.code, sum(l.debit), sum(l.credit), count(*)
  from public.journal_entry_lines l
  join public.journal_entries je on je.id = l.journal_entry_id
  join public.chart_of_accounts c on c.id = l.coa_id
  where (je.document_id = p_purchase or je.source_id = p_purchase)
     or je.id in (select t.journal_entry_id from public.transactions t where t.source_id = p_purchase)
  group by c.code order by c.code;
$$;

create or replace function pg_temp.check_purchase(p_purchase uuid, p_label text) returns void language plpgsql as $$
declare
  v_p1 numeric; v_p2 numeric; v_sum numeric; v_inv numeric; v_ap numeric; v_other numeric;
  v_pur record; v_row record;
begin
  select unit_cost into v_p1 from public.inventory_batches where document_id = p_purchase and product_id = '00000000-0000-0000-0f1e-000000000001';
  select unit_cost into v_p2 from public.inventory_batches where document_id = p_purchase and product_id = '00000000-0000-0000-0f1e-000000000002';
  if (select count(*) from public.inventory_batches where document_id = p_purchase) <> 2 then raise exception 'FAIL [%] one layer per product expected', p_label; end if;
  if v_p1 <> 3.9 then raise exception 'FAIL [%] P1 layer cost % (expected 3.90: weighted lines + expense share)', p_label, v_p1; end if;
  if v_p2 <> 13 then raise exception 'FAIL [%] P2 layer cost % (expected 13.00)', p_label, v_p2; end if;
  select sum(unit_cost * initial_qty) into v_sum from public.inventory_batches where document_id = p_purchase;
  if round(v_sum, 2) <> 143 then raise exception 'FAIL [%] layers sum % <> 143 (205.01 debit)', p_label, v_sum; end if;

  select coalesce(sum(debit - credit), 0) into v_inv from pg_temp.lines(p_purchase) where code = public.gl_account_code_for_role('inventory_goods');
  select coalesce(sum(credit - debit), 0) into v_ap from pg_temp.lines(p_purchase) where code = public.gl_account_code_for_role('ap_suppliers');
  select coalesce(sum(debit), 0) into v_other from pg_temp.lines(p_purchase) where code in (public.gl_account_code_for_role('other_expense'), public.gl_account_code_for_role('general_expense'));
  if v_inv <> 143 then raise exception 'FAIL [%] 205.01 net % <> 143', p_label, v_inv; end if;
  if v_ap <> 78 then raise exception 'FAIL [%] 531.01 open % <> 78 (143 - 43 paid - 22 expense paid)', p_label, v_ap; end if;
  if v_other <> 0 then raise exception 'FAIL [%] the paid expense was booked again as an expense (%)', p_label, v_other; end if;

  select * into v_pur from public.purchases where id = p_purchase;
  if v_pur.paid_amount <> 65 or v_pur.debt_amount <> 78 then
    raise exception 'FAIL [%] invoice paid % debt % (expected 65 / 78)', p_label, v_pur.paid_amount, v_pur.debt_amount;
  end if;
  if (select category from public.transactions where source_id = p_purchase and amount = 22) <> 'Alış əlavə xərci' then
    raise exception 'FAIL [%] paid expense category', p_label;
  end if;

  -- The posting, for the PR (before FIX-1 the 22.00 line was Dt 731.01 and the layers were P1 4.00 x 20, P2 10.00 x 5).
  for v_row in select * from pg_temp.lines(p_purchase) loop
    raise notice '[%] % Dt % Kt % (% lines)', p_label, v_row.code, v_row.debit, v_row.credit, v_row.n;
  end loop;
end;
$$;

-- 1. Draft + post (post_purchase_invoice_draft).
do $$
declare
  v_pur uuid;
begin
  v_pur := (public.save_purchase_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0f1e-0000000000d1', 'warehouse_id', '00000000-0000-0000-0f1e-0000000000a1',
      'invoice_number', 'FIX1-PUR-1', 'total_amount', 143, 'paid_amount', 43, 'debt_amount', 100, 'additional_expenses_total', 33),
    'items', jsonb_build_array(
      jsonb_build_object('product_id', '00000000-0000-0000-0f1e-000000000001', 'product_name', 'FIX-1 product one', 'quantity', 10, 'unit_price', 2, 'total', 20),
      jsonb_build_object('product_id', '00000000-0000-0000-0f1e-000000000001', 'product_name', 'FIX-1 product one', 'quantity', 10, 'unit_price', 4, 'total', 40),
      jsonb_build_object('product_id', '00000000-0000-0000-0f1e-000000000002', 'product_name', 'FIX-1 product two', 'quantity', 5, 'unit_price', 10, 'total', 50)),
    'payments', jsonb_build_array(jsonb_build_object('amount', 43, 'account_id', '00000000-0000-0000-0f1e-0000000000c1', 'method', 'Cash')),
    'additional_expenses', jsonb_build_array(
      jsonb_build_object('label', 'Transport', 'amount', 22, 'paid_immediately', true, 'account_id', '00000000-0000-0000-0f1e-0000000000c1'),
      jsonb_build_object('label', 'Gömrük', 'amount', 11, 'paid_immediately', false))
  )) ->> 'purchase_id')::uuid;
  perform public.post_purchase_invoice_draft(v_pur);
  perform pg_temp.check_purchase(v_pur, 'draft');
  if (select balance from public.suppliers where id = '00000000-0000-0000-0f1e-0000000000d1') <> 78 then
    raise exception 'FAIL supplier balance % <> 78', (select balance from public.suppliers where id = '00000000-0000-0000-0f1e-0000000000d1');
  end if;
  -- A later payment of the rest closes the invoice exactly (debt follows total - paid).
  perform public.process_invoice_payment_event(jsonb_build_object('document_type', 'purchase', 'document_id', v_pur, 'amount', 78,
    'account_id', '00000000-0000-0000-0f1e-0000000000c1', 'payment_id', 'fix1-rest'));
  if (select debt_amount from public.purchases where id = v_pur) <> 0 then raise exception 'FAIL debt after paying the rest'; end if;
  if (select balance from public.suppliers where id = '00000000-0000-0000-0f1e-0000000000d1') <> 0 then raise exception 'FAIL supplier balance after paying the rest'; end if;
end $$;

-- 2. One step (process_purchase_receipt_event).
do $$
declare
  v_res jsonb;
begin
  v_res := public.process_purchase_receipt_event(jsonb_build_object(
    'idempotency_key', 'fix1-event-1',
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0f1e-0000000000d2', 'warehouse_id', '00000000-0000-0000-0f1e-0000000000a1',
      'invoice_number', 'FIX1-PUR-2', 'total_amount', 143, 'paid_amount', 43, 'debt_amount', 100),
    'items', jsonb_build_array(
      jsonb_build_object('product_id', '00000000-0000-0000-0f1e-000000000001', 'product_name', 'FIX-1 product one', 'quantity', 10, 'unit_price', 2),
      jsonb_build_object('product_id', '00000000-0000-0000-0f1e-000000000001', 'product_name', 'FIX-1 product one', 'quantity', 10, 'unit_price', 4),
      jsonb_build_object('product_id', '00000000-0000-0000-0f1e-000000000002', 'product_name', 'FIX-1 product two', 'quantity', 5, 'unit_price', 10)),
    'payments', jsonb_build_array(jsonb_build_object('amount', 43, 'account_id', '00000000-0000-0000-0f1e-0000000000c1', 'method', 'Cash')),
    'additional_expenses', jsonb_build_array(
      jsonb_build_object('label', 'Transport', 'amount', 22, 'paid_immediately', true, 'account_id', '00000000-0000-0000-0f1e-0000000000c1'),
      jsonb_build_object('label', 'Gömrük', 'amount', 11, 'paid_immediately', false))
  ));
  perform pg_temp.check_purchase((v_res->>'purchase_id')::uuid, 'event');
  if (v_res->>'paid_amount')::numeric <> 65 or (v_res->>'debt_amount')::numeric <> 78 then
    raise exception 'FAIL event result paid % debt %', v_res->>'paid_amount', v_res->>'debt_amount';
  end if;
end $$;

-- 3. Without expenses and one line per product nothing changes: the layer is the line price.
do $$
declare
  v_pur uuid;
begin
  v_pur := (public.save_purchase_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0f1e-0000000000d1', 'warehouse_id', '00000000-0000-0000-0f1e-0000000000a1',
      'invoice_number', 'FIX1-PUR-3', 'total_amount', 35, 'paid_amount', 0, 'debt_amount', 35),
    'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0f1e-000000000002', 'product_name', 'FIX-1 product two', 'quantity', 5, 'unit_price', 7, 'total', 35)),
    'payments', '[]'::jsonb)) ->> 'purchase_id')::uuid;
  perform public.post_purchase_invoice_draft(v_pur);
  if (select unit_cost from public.inventory_batches where document_id = v_pur) <> 7 then raise exception 'FAIL plain purchase layer changed'; end if;
  if (select paid_amount from public.purchases where id = v_pur) <> 0 then raise exception 'FAIL plain purchase paid changed'; end if;
end $$;

-- 4. Helpers and sales.
do $$
begin
  if public._purchase_layer_unit_cost(60, 20, 110, 33) <> 3.9 then raise exception 'FAIL layer cost helper'; end if;
  if public._purchase_layer_unit_cost(10, 0, 10, 5) <> 0 then raise exception 'FAIL layer cost helper with no quantity'; end if;
  if public._purchase_layer_unit_cost(10, 2, 0, 5) <> 5 then raise exception 'FAIL layer cost helper with no item value'; end if;
  if (select total from public._purchase_expense_totals('[{"amount": 5, "paid_immediately": true}, {"amount": "2"}, {"amount": -1}]')) <> 7
     or (select paid from public._purchase_expense_totals('[{"amount": 5, "paid_immediately": true}, {"amount": "2"}]')) <> 5
     or (select total from public._purchase_expense_totals(null)) <> 0 then
    raise exception 'FAIL expense totals helper';
  end if;
  -- Sales keep their expense category (other expense).
  if position('ELSE ''Əlavə Xərc''' in (select prosrc from pg_proc where proname = 'apply_document_additional_expenses')) = 0 then
    raise exception 'FAIL sales additional expenses changed';
  end if;
  -- The helpers are internal.
  if has_function_privilege('authenticated', 'public._purchase_expense_totals(jsonb)', 'execute')
     or has_function_privilege('anon', 'public._purchase_layer_unit_cost(numeric,numeric,numeric,numeric)', 'execute') then
    raise exception 'FAIL helpers are executable by clients';
  end if;
end $$;

select 'ALL CHECKS PASSED';
