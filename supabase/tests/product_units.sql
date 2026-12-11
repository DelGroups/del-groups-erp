-- Checks supabase/migrations/20270103100000_product_units.sql (PRODUCT-UNITS) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- 1 Paket = 50 Ədəd. Bought 10 packs: 500 pieces in. Sold 2 packs: 100 pieces out, at their FIFO cost. A unit the
-- product does not have is refused when the draft is saved.

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c41-00000000000a', 'units-a@example.test', '{"full_name": "Units Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c41-00000000000a';
insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0c41-0000000000e1', 'PU-W', 'PU anbar', false, now());
insert into public.suppliers (id, full_name, entity_type) values ('00000000-0000-0000-0c41-0000000000d1', 'PU supplier', 'legal');
insert into public.customers (id, full_name) values ('00000000-0000-0000-0c41-0000000000c1', 'PU customer');
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, is_dimensional, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0c41-000000000001', 'PU-1', 'PU screw', 0, 0, false, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c41-000000000002', 'PU-2', 'PU chair', 0, 0, false, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c41-000000000003', 'PU-3', 'PU metre', 0, 0, false, false, true,  'standard', 4, 'Metr'),
  ('00000000-0000-0000-0c41-000000000004', 'PU-4', 'PU box', 0, 0, false, false, false, 'standard', 4, 'Dəst');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c41-00000000000a","role":"authenticated"}', true);

create or replace function pg_temp.expect(p_name text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL %: got %, want %', p_name, p_got, p_want; end if;
end $$;
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlerrm;
end $$;
create or replace function pg_temp.line(p_product int, p_qty numeric, p_unit text, p_price numeric, p_stock numeric default null) returns jsonb language sql as $$
  select jsonb_build_object('product_id', '00000000-0000-0000-0c41-00000000000' || p_product, 'product_name', 'x', 'quantity', p_qty, 'unit', p_unit,
    'unit_price', p_price, 'total', round(p_qty * p_price, 2), 'line_total', round(p_qty * p_price, 2), 'vat_rate', 0, 'currency', 'AZN', 'exchange_rate', 1,
    'warehouse_id', '00000000-0000-0000-0c41-0000000000e1', 'stock_quantity', p_stock)
$$;
create or replace function pg_temp.purchase(p_no text, p_items jsonb) returns uuid language sql as $$
  select (public.save_purchase_invoice_draft(jsonb_build_object('header', jsonb_build_object('supplier_id', '00000000-0000-0000-0c41-0000000000d1',
    'doc_date', public.document_today()::text, 'warehouse_id', '00000000-0000-0000-0c41-0000000000e1', 'invoice_number', p_no,
    'total_amount', 500, 'paid_amount', 0, 'debt_amount', 500), 'items', p_items, 'payments', '[]'::jsonb)) ->> 'purchase_id')::uuid
$$;
create or replace function pg_temp.sale(p_items jsonb) returns uuid language sql as $$
  select (public.save_sales_invoice_draft(jsonb_build_object('header', jsonb_build_object('customer_id', '00000000-0000-0000-0c41-0000000000c1',
    'doc_date', public.document_today()::text, 'total_amount', 300, 'subtotal', 300, 'vat_total', 0, 'paid_amount', 0, 'remaining_balance', 300),
    'items', p_items, 'payments', '[]'::jsonb)) ->> 'sale_id')::uuid
$$;
create or replace function pg_temp.stock() returns text language sql as $$
  select concat_ws(' / ', trim_scale(public.stock_available('00000000-0000-0000-0c41-000000000001', '00000000-0000-0000-0c41-0000000000e1')),
    (select trim_scale(coalesce(sum(remaining_qty), 0)) from public.inventory_batches where product_id = '00000000-0000-0000-0c41-000000000001'),
    (select trim_scale(coalesce(sum(qty), 0)) from public.stock_lot_balances where product_id = '00000000-0000-0000-0c41-000000000001'))
$$;

insert into public.product_units (product_id, unit, factor, for_purchase, for_sale) values
  ('00000000-0000-0000-0c41-000000000001', 'Paket', 50, true, true),
  ('00000000-0000-0000-0c41-000000000001', 'Dəst', 4, true, false),
  ('00000000-0000-0000-0c41-000000000001', 'Kq', 0.02, false, true);

do $$
declare
  v uuid;
  s uuid;
begin
  -- The factor decides what goes into stock, whatever the client sends.
  v := pg_temp.purchase('PU-P1', jsonb_build_array(pg_temp.line(1, 10, 'Paket', 50, 7)));
  perform pg_temp.expect('500 pieces', (select trim_scale(stock_quantity)::text from public.purchase_items where purchase_id = v), '500');
  perform public.post_purchase_invoice_draft(v);
  perform pg_temp.expect('bought', pg_temp.stock(), '500 / 500 / 500');
  v := pg_temp.purchase('PU-P2', jsonb_build_array(pg_temp.line(1, 3, 'Ədəd', 1, 9), pg_temp.line(2, 1, ' ədəd ', 1)));
  perform pg_temp.expect('own unit: none', (select count(stock_quantity)::text from public.purchase_items where purchase_id = v), '0');

  -- Refused: not a unit of the product, or not on that side.
  perform pg_temp.expect('chair in metres', pg_temp.err($q$select pg_temp.purchase('PU-P3', jsonb_build_array(pg_temp.line(2, 1, 'Metr', 1)))$q$), 'unit_not_allowed: PU chair: Metr');
  perform pg_temp.expect('chair sold in metres', pg_temp.err($q$select pg_temp.sale(jsonb_build_array(pg_temp.line(2, 1, 'Metr', 1)))$q$), 'unit_not_allowed: PU chair: Metr');
  perform pg_temp.expect('not for sale', pg_temp.err($q$select pg_temp.sale(jsonb_build_array(pg_temp.line(1, 1, 'Dəst', 1)))$q$), 'unit_not_allowed: PU screw: Dəst');
  perform pg_temp.expect('not for purchase', pg_temp.err($q$select pg_temp.purchase('PU-P4', jsonb_build_array(pg_temp.line(1, 1, 'Kq', 1)))$q$), 'unit_not_allowed: PU screw: Kq');
  -- Not touched: metre products, the old "Şət" label of a piece, another own unit.
  perform pg_temp.expect('metre product', pg_temp.err($q$select pg_temp.sale(jsonb_build_array(pg_temp.line(3, 1, 'Vərəq', 1)))$q$), 'ok');
  perform pg_temp.expect('Şət is a piece', pg_temp.err($q$select pg_temp.sale(jsonb_build_array(pg_temp.line(2, 1, 'Şət', 1)))$q$), 'ok');
  perform pg_temp.expect('own unit Dəst', pg_temp.err($q$select pg_temp.sale(jsonb_build_array(pg_temp.line(4, 1, 'Dəst', 1)))$q$), 'ok');
  perform pg_temp.expect('Ədəd of a Dəst product', pg_temp.err($q$select pg_temp.sale(jsonb_build_array(pg_temp.line(4, 1, 'Ədəd', 1)))$q$), 'unit_not_allowed: PU box: Ədəd');

  -- Sold: 2 packs are 100 pieces, out of stock, lots and FIFO, at cost 1; its movement is in pieces.
  s := pg_temp.sale(jsonb_build_array(pg_temp.line(1, 2, 'Paket', 150)));
  perform public.post_sales_invoice_draft(s);
  perform pg_temp.expect('sold', pg_temp.stock(), '400 / 400 / 400');
  perform pg_temp.expect('cost', (select trim_scale(cogs_amount)::text from public.sale_items where sale_id = s), '100');
  perform pg_temp.expect('movement', (select trim_scale(quantity) || ' ' || unit from public.stock_movements where reference_type = 'sale' and reference_id = s), '100 Ədəd');
  perform pg_temp.expect('not enough', (pg_temp.err(format($q$select public.post_sales_invoice_draft(%L)$q$, pg_temp.sale(jsonb_build_array(pg_temp.line(1, 9, 'Paket', 1))))) <> 'ok')::text, 'true');
  perform pg_temp.expect('still', pg_temp.stock(), '400 / 400 / 400');

  -- Amended to 3 packs, then cancelled: all of it comes back.
  perform public.amend_posted_sales_invoice(s, jsonb_build_object('header', jsonb_build_object('customer_id', '00000000-0000-0000-0c41-0000000000c1',
    'doc_date', public.document_today()::text, 'total_amount', 450, 'subtotal', 450, 'vat_total', 0, 'paid_amount', 0, 'remaining_balance', 450),
    'items', jsonb_build_array(pg_temp.line(1, 3, 'Paket', 150)), 'payments', '[]'::jsonb), 'bir paket də');
  perform pg_temp.expect('amended', pg_temp.stock(), '350 / 350 / 350');
  perform public.cancel_sales_invoice_atomic(s, 'test');
  perform pg_temp.expect('cancelled', pg_temp.stock(), '500 / 500 / 500');

  -- Another unit's factor later: the saved lines keep theirs.
  update public.product_units set factor = 60 where unit = 'Paket' and product_id = '00000000-0000-0000-0c41-000000000001';
  perform pg_temp.expect('posted line', (select trim_scale(stock_quantity)::text from public.purchase_items i join public.purchases p on p.id = i.purchase_id where p.invoice_number = 'PU-P1'), '500');
end $$;

-- Imports: the stock quantity from the factor, and its warehouse split; a sheet or metre line as sent.
do $$
declare
  r jsonb;
begin
  if to_regprocedure('public.import_shipment_save_draft(uuid,jsonb,jsonb,jsonb,jsonb,uuid)') is null then return; end if;
  r := public.import_shipment_save_draft(null, '{"currency_code":"USD","invoice_rate":1.7}'::jsonb,
    jsonb_build_array(
      jsonb_build_object('position', 0, 'product_id', '00000000-0000-0000-0c41-000000000001', 'qty_purchase_unit', 3, 'purchase_unit', 'Paket', 'qty_stock_unit', 3, 'unit_price_fc', 1),
      jsonb_build_object('position', 1, 'product_id', '00000000-0000-0000-0c41-000000000003', 'qty_purchase_unit', 2, 'purchase_unit', 'Vərəq', 'qty_stock_unit', 8, 'unit_price_fc', 1)),
    '[]'::jsonb, '[]'::jsonb, '00000000-0000-0000-0c41-00000000000a');
  perform pg_temp.expect('import', (select string_agg(trim_scale(qty_stock_unit)::text, ',' order by position) from public.import_shipment_lines where shipment_id = (r ->> 'id')::uuid), '180,8');
end $$;

-- Who may change the units.
set local role authenticated;
select pg_temp.expect('admin reads', (select count(*)::text from public.product_units where product_id = '00000000-0000-0000-0c41-000000000001'), '3');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c41-0000000000ff","role":"authenticated"}', true);
select pg_temp.expect('others read nothing', (select count(*)::text from public.product_units), '0');
select pg_temp.expect('others write nothing', (pg_temp.err($q$insert into public.product_units (product_id, unit, factor) values ('00000000-0000-0000-0c41-000000000002', 'Metr', 1)$q$) like '%row-level security%')::text, 'true');
select pg_temp.expect('helper closed', (pg_temp.err($q$select public._line_unit_factor('00000000-0000-0000-0c41-000000000001', 'Paket', 'sale')$q$) like 'permission denied%')::text, 'true');
reset role;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c41-00000000000a","role":"authenticated"}', true);

-- The seed: run again over old lines. Always 1 Dəst = 6: added; 1 Metr = 1 Ədəd, and 10 then 12: not.
insert into public.purchases (id, invoice_number, supplier_id, status) values ('00000000-0000-0000-0c41-0000000000f1', 'PU-OLD', '00000000-0000-0000-0c41-0000000000d1', 'draft');
insert into public.purchase_items (purchase_id, product_id, quantity, unit, unit_price, total_price, stock_quantity) values
  ('00000000-0000-0000-0c41-0000000000f1', '00000000-0000-0000-0c41-000000000002', 2, 'Dəst', 1, 2, 12),
  ('00000000-0000-0000-0c41-0000000000f1', '00000000-0000-0000-0c41-000000000002', 5, 'Dəst', 1, 5, 30),
  ('00000000-0000-0000-0c41-0000000000f1', '00000000-0000-0000-0c41-000000000002', 1, 'Metr', 1, 1, 1),
  ('00000000-0000-0000-0c41-0000000000f1', '00000000-0000-0000-0c41-000000000002', 1, 'Paket', 1, 1, 10),
  ('00000000-0000-0000-0c41-0000000000f1', '00000000-0000-0000-0c41-000000000002', 1, 'Paket', 1, 1, 12);
set local client_min_messages = warning;
\ir ../migrations/20270103100000_product_units.sql
\ir ../migrations/20270103100000_product_units.sql
select pg_temp.expect('seeded', (select string_agg(unit || ' ' || trim_scale(factor), ',') from public.product_units where product_id = '00000000-0000-0000-0c41-000000000002'), 'Dəst 6');
select pg_temp.expect('listed', (select string_agg(unit || ' ' || good, ',' order by unit) from product_units_seed where product_id = '00000000-0000-0000-0c41-000000000002'), 'Dəst true,Metr false,Paket false');

select 'ALL CHECKS PASSED';
rollback;
