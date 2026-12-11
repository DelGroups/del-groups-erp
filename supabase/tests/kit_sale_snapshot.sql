-- Checks supabase/migrations/20270102100000_kit_sale_snapshot.sql (KIT-3) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED.
-- Leaves test rows behind: run it on a throwaway database only.
--
-- A kit K = 1 × E + 2 × R is sold, then its composition changes: the sale's reversal still gives back what it
-- took. A consignment settlement books cost and consumes FIFO, its invoice is posted, and neither posting nor
-- cancelling it moves warehouse stock. With VAT_GL on, a kit sale's VAT goes to the VAT account.

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c37-00000000000a', 'kit3-a@example.test', '{"full_name": "Kit Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c37-00000000000a';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0c37-0000000000a1', 'KIT3-A', 'KIT3 anbar', false, now())
on conflict (id) do nothing;
insert into public.customers (id, full_name) values ('00000000-0000-0000-0c37-0000000000c1', 'KIT3 customer') on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0c37-000000000001', 'KIT3-E', 'KIT3 base',  0, 10, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c37-000000000002', 'KIT3-R', 'KIT3 seat',  0, 20, false, false, 'standard', 4, 'Dəst'),
  ('00000000-0000-0000-0c37-000000000003', 'KIT3-K', 'KIT3 chair', 0, 0,  false, true,  'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c37-000000000004', 'KIT3-P', 'KIT3 plain', 0, 5,  false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
insert into public.product_bom (parent_product_id, component_product_id, quantity) values
  ('00000000-0000-0000-0c37-000000000003', '00000000-0000-0000-0c37-000000000001', 1),
  ('00000000-0000-0000-0c37-000000000003', '00000000-0000-0000-0c37-000000000002', 2);
insert into public.consignment_partners (id, code, name) values
  ('00000000-0000-0000-0c37-0000000000b1', 'KIT3-C', 'KIT3 partner') on conflict (id) do nothing;

select public.adjust_warehouse_stock('00000000-0000-0000-0c37-000000000001', '00000000-0000-0000-0c37-0000000000a1', 10);
select public.adjust_warehouse_stock('00000000-0000-0000-0c37-000000000002', '00000000-0000-0000-0c37-0000000000a1', 20);
select public.adjust_warehouse_stock('00000000-0000-0000-0c37-000000000004', '00000000-0000-0000-0c37-0000000000a1', 10);
select public.create_inventory_batch('00000000-0000-0000-0c37-000000000001', gen_random_uuid(), 'purchase', 10, 10);
select public.create_inventory_batch('00000000-0000-0000-0c37-000000000002', gen_random_uuid(), 'purchase', 20, 20);
select public.create_inventory_batch('00000000-0000-0000-0c37-000000000004', gen_random_uuid(), 'purchase', 5, 10);

create or replace function pg_temp.expect(p_step text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL %', p_step; end if;
end $$;
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return '';
exception when others then
  return sqlerrm;
end $$;
-- Warehouse stock and FIFO of E, R and the plain product P.
create or replace function pg_temp.stock(p_step text, e numeric, r numeric, p numeric, fe numeric default null, fr numeric default null) returns void
language plpgsql security definer as $$
declare
  v numeric[];
  f numeric[];
begin
  select array_agg(public.stock_available(id, '00000000-0000-0000-0c37-0000000000a1') order by id),
         array_agg((select coalesce(sum(b.remaining_qty), 0) from public.inventory_batches b where b.product_id = x.id) order by id)
  into v, f
  from public.products x where id in ('00000000-0000-0000-0c37-000000000001', '00000000-0000-0000-0c37-000000000002', '00000000-0000-0000-0c37-000000000004');
  if v <> array[e, r, p] then raise exception 'FAIL % stock: % (want %)', p_step, v, array[e, r, p]; end if;
  if f <> array[coalesce(fe, e), coalesce(fr, r), p] then raise exception 'FAIL % FIFO: % (want %)', p_step, f, array[coalesce(fe, e), coalesce(fr, r), p]; end if;
end $$;
create or replace function pg_temp.sell(p_product uuid, p_qty numeric) returns uuid language plpgsql as $$
declare
  v_sale uuid;
begin
  v_sale := (public.save_sales_invoice_draft(pg_temp.payload(p_product, p_qty)) ->> 'sale_id')::uuid;
  perform public.post_sales_invoice_draft(v_sale);
  return v_sale;
end $$;
create or replace function pg_temp.payload(p_product uuid, p_qty numeric) returns jsonb language sql as $$
  select jsonb_build_object(
    'header', jsonb_build_object('customer_id', '00000000-0000-0000-0c37-0000000000c1', 'doc_date', public.document_today()::text,
      'total_amount', p_qty * 59, 'subtotal', p_qty * 50, 'vat_total', p_qty * 9, 'paid_amount', 0, 'remaining_balance', p_qty * 59),
    'items', jsonb_build_array(jsonb_build_object('product_id', p_product, 'product_name', 'x', 'quantity', p_qty, 'unit_price', 50,
      'line_total', p_qty * 50, 'total', p_qty * 50, 'unit', 'Ədəd', 'warehouse_id', '00000000-0000-0000-0c37-0000000000a1')),
    'payments', '[]'::jsonb);
$$;
-- Net (debit − credit) of an account role over a document's journals.
create or replace function pg_temp.gl(p_doc uuid, p_role text) returns numeric language sql security definer as $$
  select coalesce(sum(l.debit - l.credit), 0)
  from public.journal_entries j join public.journal_entry_lines l on l.journal_entry_id = j.id
  where j.document_id = p_doc and l.coa_id = public.gl_account_for_role(p_role);
$$;

create temp table kit3_ids (k text primary key, id uuid);
grant all on kit3_ids to authenticated;
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c37-00000000000a","role":"authenticated"}', false);

-- 1. Posting saves the composition; changing it afterwards does not change what a cancel gives back.
do $$
declare
  v_sale uuid := pg_temp.sell('00000000-0000-0000-0c37-000000000003', 2);
begin
  insert into kit3_ids values ('a', v_sale), ('b', pg_temp.sell('00000000-0000-0000-0c37-000000000003', 1)),
    ('c', pg_temp.sell('00000000-0000-0000-0c37-000000000003', 1)), ('p', pg_temp.sell('00000000-0000-0000-0c37-000000000004', 3));
  perform pg_temp.stock('posted', 6, 12, 7);
  perform pg_temp.expect('snapshot rows', (select count(*) from public.sale_item_components where sale_id = v_sale) = 2);
  perform pg_temp.expect('snapshot of the seat', exists (select 1 from public.sale_item_components where sale_id = v_sale
    and component_product_id = '00000000-0000-0000-0c37-000000000002' and qty_per_unit = 2 and total_qty = 4
    and warehouse_id = '00000000-0000-0000-0c37-0000000000a1'));
  perform pg_temp.expect('a plain line has none', not exists (select 1 from public.sale_item_components sc join kit3_ids i on i.k = 'p' and i.id = sc.sale_id));
  perform pg_temp.expect('a signed-in user cannot write it', pg_temp.err('delete from public.sale_item_components') like '%permission denied%');
end $$;
reset role;

-- The kit now is 5 × P.
delete from public.product_bom where parent_product_id = '00000000-0000-0000-0c37-000000000003';
insert into public.product_bom (parent_product_id, component_product_id, quantity) values
  ('00000000-0000-0000-0c37-000000000003', '00000000-0000-0000-0c37-000000000004', 5),
  ('00000000-0000-0000-0c37-000000000004', '00000000-0000-0000-0c37-000000000001', 1);
set role authenticated;
do $$
begin
  perform public.cancel_sales_invoice_atomic((select id from kit3_ids where k = 'a'), 'test');
  perform pg_temp.stock('cancel after the composition changed', 8, 16, 7);
  perform pg_temp.expect('cancel: movements of the sold components', (select sum(quantity) from public.stock_movements
    where reference_type = 'sale_void' and reference_id = (select id from kit3_ids where k = 'a')) = 6);
end $$;
reset role;
-- A product that only has a composition list (not a kit) still comes back as itself.
set role authenticated;
do $$
begin
  perform public.cancel_sales_invoice_atomic((select id from kit3_ids where k = 'p'), 'test');
  perform pg_temp.stock('a plain product comes back as itself', 8, 16, 10);
end $$;
reset role;
delete from public.product_bom where parent_product_id = '00000000-0000-0000-0c37-000000000004';
update public.products set is_composite = false where id in ('00000000-0000-0000-0c37-000000000004', '00000000-0000-0000-0c37-000000000003');
delete from public.product_bom where parent_product_id = '00000000-0000-0000-0c37-000000000003';
set role authenticated;
do $$
begin
  perform public.cancel_sales_invoice_atomic((select id from kit3_ids where k = 'b'), 'test');
  perform pg_temp.stock('cancel after "kit" was turned off', 9, 18, 10);
end $$;
reset role;
-- The kit again, as 2 × E: amending the last invoice gives back 1 E + 2 R and takes 2 × 1 E.
update public.products set is_composite = true where id = '00000000-0000-0000-0c37-000000000003';
insert into public.product_bom (parent_product_id, component_product_id, quantity) values
  ('00000000-0000-0000-0c37-000000000003', '00000000-0000-0000-0c37-000000000001', 2);
set role authenticated;
do $$
declare
  v_sale uuid := (select id from kit3_ids where k = 'c');
begin
  perform public.amend_posted_sales_invoice(v_sale, pg_temp.payload('00000000-0000-0000-0c37-000000000003', 1), 'new composition');
  perform pg_temp.stock('amend', 8, 20, 10);
  perform pg_temp.expect('amend: one snapshot row, of the new composition', (select count(*) from public.sale_item_components where sale_id = v_sale) = 1
    and exists (select 1 from public.sale_item_components where sale_id = v_sale and total_qty = 2));
  perform public.cancel_sales_invoice_atomic(v_sale, 'test');
  perform pg_temp.stock('all back', 10, 20, 10);
end $$;
reset role;

-- 2. VAT of a kit sale: with VAT_GL on it goes to the VAT account, the rest to income.
update public.company_settings set vat_gl_enabled = true;
insert into public.company_settings (company_name, vat_gl_enabled) select 'KIT3', true where not exists (select 1 from public.company_settings);
set role authenticated;
do $$
declare
  v_sale uuid := pg_temp.sell('00000000-0000-0000-0c37-000000000003', 1);
begin
  perform pg_temp.expect('VAT to the VAT account', pg_temp.gl(v_sale, 'vat_output') = -9);
  perform pg_temp.expect('income without VAT', pg_temp.gl(v_sale, 'sales_revenue') = -50);
  perform pg_temp.expect('receivable with VAT', pg_temp.gl(v_sale, 'ar_customers') = 59);
  perform public.cancel_sales_invoice_atomic(v_sale, 'test');
  perform pg_temp.stock('VAT sale cancelled', 10, 20, 10);
end $$;
reset role;

update public.company_settings set vat_gl_enabled = false;

-- 3. Consignment: the composition is 1 × E + 2 × R again; 3 kits and 2 P go to the partner, 2 kits and 1 P are sold.
update public.product_bom set quantity = 1 where parent_product_id = '00000000-0000-0000-0c37-000000000003';
insert into public.product_bom (parent_product_id, component_product_id, quantity) values
  ('00000000-0000-0000-0c37-000000000003', '00000000-0000-0000-0c37-000000000002', 2);
select public.create_consignment_dispatch_atomic(jsonb_build_object(
  'partner_id', '00000000-0000-0000-0c37-0000000000b1', 'warehouse_id', '00000000-0000-0000-0c37-0000000000a1', 'dispatch_no', 'KIT3-D1',
  'items', jsonb_build_array(
    jsonb_build_object('product_id', '00000000-0000-0000-0c37-000000000003', 'quantity', 3, 'unit_price', 100, 'product_name', 'KIT3 chair'),
    jsonb_build_object('product_id', '00000000-0000-0000-0c37-000000000004', 'quantity', 2, 'unit_price', 12, 'product_name', 'KIT3 plain')))) is not null;
do $$
declare
  v_stock text;
  v_sale uuid;
  v_moves bigint;
  v_err text;
  v_rep jsonb;
  v_p numeric := 8; -- P in the warehouse after the dispatch; its FIFO stays 10 until it is sold
begin
  -- FIFO is untouched by the dispatch: the goods are still ours.
  perform pg_temp.expect('dispatch: stock', public.stock_available('00000000-0000-0000-0c37-000000000001', '00000000-0000-0000-0c37-0000000000a1') = 7
    and public.stock_available('00000000-0000-0000-0c37-000000000002', '00000000-0000-0000-0c37-0000000000a1') = 14
    and public.stock_available('00000000-0000-0000-0c37-000000000004', '00000000-0000-0000-0c37-0000000000a1') = 8);
  select count(*) into v_moves from public.stock_movements;
  v_rep := public.settle_consignment_partner_atomic(jsonb_build_object(
    'partner_id', '00000000-0000-0000-0c37-0000000000b1', 'report_period', '2026-10',
    'lines', jsonb_build_array(
      jsonb_build_object('product_id', '00000000-0000-0000-0c37-000000000003', 'quantity_sold', 2, 'quantity_returned', 0, 'unit_price', 100),
      jsonb_build_object('product_id', '00000000-0000-0000-0c37-000000000004', 'quantity_sold', 1, 'quantity_returned', 0, 'unit_price', 12))));
  v_sale := (v_rep->>'invoice_id')::uuid;
  perform pg_temp.expect('settlement: the invoice is posted', (select status from public.sales where id = v_sale) = 'posted');
  perform pg_temp.expect('settlement: no stock movement', (select count(*) from public.stock_movements) = v_moves);
  perform pg_temp.expect('settlement: warehouse stock untouched', public.stock_available('00000000-0000-0000-0c37-000000000001', '00000000-0000-0000-0c37-0000000000a1') = 7
    and public.stock_available('00000000-0000-0000-0c37-000000000004', '00000000-0000-0000-0c37-0000000000a1') = v_p);
  -- 2 × (1 × 10 + 2 × 20) + 1 × 5 = 105.
  perform pg_temp.expect('settlement: cost booked', pg_temp.gl(v_sale, 'cogs') = 105 and pg_temp.gl(v_sale, 'inventory_goods') = -105);
  perform pg_temp.expect('settlement: cost on the invoice', (select total_cogs from public.sales where id = v_sale) = 105);
  perform pg_temp.expect('settlement: income as before', pg_temp.gl(v_sale, 'sales_revenue') = -212);
  perform pg_temp.expect('settlement: FIFO consumed',
    (select sum(remaining_qty) from public.inventory_batches where product_id = '00000000-0000-0000-0c37-000000000001') = 8
    and (select sum(remaining_qty) from public.inventory_batches where product_id = '00000000-0000-0000-0c37-000000000002') = 16
    and (select sum(remaining_qty) from public.inventory_batches where product_id = '00000000-0000-0000-0c37-000000000004') = 9);
  perform pg_temp.expect('settlement: composition saved', (select count(*) from public.sale_item_components where sale_id = v_sale) = 2);
  insert into kit3_ids values ('s', v_sale);
end $$;
set role authenticated;
do $$
declare
  v_sale uuid := (select id from kit3_ids where k = 's');
begin
  perform pg_temp.expect('settlement: cannot be amended',
    pg_temp.err(format('select public.amend_posted_sales_invoice(%L, %L::jsonb, %L)', v_sale, pg_temp.payload('00000000-0000-0000-0c37-000000000004', 1), 'x')) like 'consignment_invoice_locked:%');
  perform public.cancel_sales_invoice_atomic(v_sale, 'test');
end $$;
reset role;
do $$
declare
  v_sale uuid := (select id from kit3_ids where k = 's');
  v_rep jsonb;
begin
  perform pg_temp.expect('settlement cancelled: warehouse stock untouched', public.stock_available('00000000-0000-0000-0c37-000000000001', '00000000-0000-0000-0c37-0000000000a1') = 7
    and public.stock_available('00000000-0000-0000-0c37-000000000002', '00000000-0000-0000-0c37-0000000000a1') = 14);
  perform pg_temp.expect('settlement cancelled: FIFO back', (select sum(remaining_qty) from public.inventory_batches where product_id = '00000000-0000-0000-0c37-000000000002') = 20);
  perform pg_temp.expect('settlement cancelled: journals net to nothing', pg_temp.gl(v_sale, 'cogs') = 0 and pg_temp.gl(v_sale, 'sales_revenue') = 0);
  perform pg_temp.expect('settlement cancelled: the partner holds the goods', (select sold_qty = 0 and remaining_qty = 3 from public.consignment_inventory
    where partner_id = '00000000-0000-0000-0c37-0000000000b1' and product_id = '00000000-0000-0000-0c37-000000000003'));
  -- The month can be settled again, once.
  v_rep := public.settle_consignment_partner_atomic(jsonb_build_object('partner_id', '00000000-0000-0000-0c37-0000000000b1', 'report_period', '2026-10',
    'lines', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c37-000000000003', 'quantity_sold', 1, 'unit_price', 100))));
  perform pg_temp.expect('settled again', (v_rep->>'total_amount')::numeric = 100 and (v_rep->>'invoice_id')::uuid <> v_sale);
  perform pg_temp.expect('a third time is refused', pg_temp.err(format('select public.settle_consignment_partner_atomic(%L::jsonb)',
    jsonb_build_object('partner_id', '00000000-0000-0000-0c37-0000000000b1', 'report_period', '2026-10',
      'lines', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c37-000000000003', 'quantity_sold', 1))))) like 'already_settled:%');
  -- An old settlement invoice that stayed a draft: not postable, and the trigger would not move stock for it.
  update public.sales set status = 'draft', inventory_deducted_at = null where id = (v_rep->>'invoice_id')::uuid;
  perform pg_temp.expect('an old draft cannot be posted', pg_temp.err(format('select public.post_sales_invoice_draft(%L)', v_rep->>'invoice_id')) like '%consignment_invoice_locked:%'
    or pg_temp.err(format('select public.post_sales_invoice_draft(%L)', v_rep->>'invoice_id')) like '%forbidden%');
  update public.sales set status = 'posted' where id = (v_rep->>'invoice_id')::uuid;
  perform pg_temp.expect('nor does a direct status change move stock', public.stock_available('00000000-0000-0000-0c37-000000000001', '00000000-0000-0000-0c37-0000000000a1') = 7);
end $$;

-- 4. Grants.
do $$
begin
  perform pg_temp.expect('helpers are internal',
    not has_function_privilege('authenticated', 'public._sale_item_parts(uuid)', 'execute')
    and not has_function_privilege('anon', 'public._sale_snapshot_components(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._consignment_unsell(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._sale_is_consignment(uuid)', 'execute'));
  perform pg_temp.expect('anon reads nothing', not has_table_privilege('anon', 'public.sale_item_components', 'select'));
end $$;

select 'ALL CHECKS PASSED';
