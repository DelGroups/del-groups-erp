-- Checks supabase/migrations/20261231230000_purchase_line_unit.sql on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- 10 packs at 50 that are 500 pieces: the invoice is for 10 packs, the warehouse gets 500 pieces at 1.

begin;

set local client_min_messages = warning;
\ir ../migrations/20261231230000_purchase_line_unit.sql
\ir ../migrations/20261231230000_purchase_line_unit.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c07-00000000000a', 'unit-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c07-00000000000a';
insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0c07-0000000000e1', 'UNIT-W', 'UNIT anbar', false, now()) on conflict (id) do nothing;
insert into public.suppliers (id, full_name, entity_type) values
  ('00000000-0000-0000-0c07-0000000000d1', 'UNIT supplier', 'legal') on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0c07-000000000001', 'UNIT-1', 'UNIT screw', 0, 0, false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
insert into public.company_settings (company_name, vat_unified_enabled, vat_gl_enabled) values ('UNIT test', true, true);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c07-00000000000a","role":"authenticated"}', true);

create or replace function pg_temp.expect(p_name text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL %: got %, want %', p_name, p_got, p_want; end if;
end $$;
create or replace function pg_temp.line(p_qty numeric, p_unit text, p_price numeric, p_stock numeric) returns jsonb language sql as $$
  select jsonb_build_object('product_id', '00000000-0000-0000-0c07-000000000001', 'product_name', 'UNIT screw', 'quantity', p_qty, 'unit', p_unit,
    'unit_price', p_price, 'total', round(p_qty * p_price, 2), 'vat_rate', 18, 'currency', 'AZN', 'exchange_rate', 1, 'stock_quantity', p_stock)
$$;
create or replace function pg_temp.head(p_no text) returns jsonb language sql as $$
  select jsonb_build_object('supplier_id', '00000000-0000-0000-0c07-0000000000d1', 'doc_date', public.document_today()::text,
    'warehouse_id', '00000000-0000-0000-0c07-0000000000e1', 'invoice_number', p_no, 'total_amount', 590, 'paid_amount', 0,
    'debt_amount', 590, 'vat_rate', 18, 'prices_include_vat', false)
$$;
create or replace function pg_temp.purchase(p_no text, p_items jsonb) returns uuid language sql as $$
  select (public.save_purchase_invoice_draft(jsonb_build_object('header', pg_temp.head(p_no), 'items', p_items, 'payments', '[]'::jsonb)) ->> 'purchase_id')::uuid
$$;
-- 'quantity unit price stock_quantity' of a purchase's lines
create or replace function pg_temp.lines(p uuid) returns text language sql as $$
  select string_agg(concat_ws(' ', trim_scale(quantity), unit, trim_scale(unit_price), coalesce(trim_scale(stock_quantity)::text, '-')), ', ' order by quantity)
  from public.purchase_items where purchase_id = p
$$;
-- 'product stock / warehouse stock / lots'
create or replace function pg_temp.stock() returns text language sql as $$
  select concat_ws(' / ', (select trim_scale(stock) from public.products where id = '00000000-0000-0000-0c07-000000000001'),
    (select trim_scale(coalesce(sum(current_stock), 0)) from public.warehouse_stocks where product_id = '00000000-0000-0000-0c07-000000000001'),
    (select trim_scale(coalesce(sum(qty), 0)) from public.stock_lot_balances where product_id = '00000000-0000-0000-0c07-000000000001'))
$$;
-- 'quantity at cost' of a purchase's FIFO layers
create or replace function pg_temp.layer(p uuid) returns text language sql as $$
  select string_agg(trim_scale(remaining_qty) || ' at ' || trim_scale(unit_cost), ', ') from public.inventory_batches
  where document_type = 'purchase' and document_id = p and remaining_qty > 0
$$;

do $$
declare
  v uuid;
  v2 uuid;
  v_err text;
begin
  v := pg_temp.purchase('UNIT-P1', jsonb_build_array(pg_temp.line(10, 'Paket', 50, 500)));
  perform pg_temp.expect('draft line', pg_temp.lines(v), '10 Paket 50 500');
  perform public.post_purchase_invoice_draft(v);
  perform pg_temp.expect('500 pieces in stock', pg_temp.stock(), '500 / 500 / 500');
  perform pg_temp.expect('cost per piece', pg_temp.layer(v), '500 at 1');
  perform pg_temp.expect('buy price per piece', (select trim_scale(buy_price)::text from public.products where id = '00000000-0000-0000-0c07-000000000001'), '1');
  perform pg_temp.expect('invoice by packs', (select trim_scale(total_amount) || ' / ' || trim_scale(vat_amount) || ' / ' || trim_scale(debt_amount) from public.purchases where id = v), '590 / 90 / 590');
  perform pg_temp.expect('assistant: usual price and quantity per piece',
    (select (c -> 'products' -> '00000000-0000-0000-0c07-000000000001' ->> 'usual_price')::numeric::text || ' ' ||
            trim_scale((c -> 'products' -> '00000000-0000-0000-0c07-000000000001' ->> 'usual_qty')::numeric)
     from public.assistant_watch_context('purchase', '00000000-0000-0000-0c07-0000000000d1', array['00000000-0000-0000-0c07-000000000001']::uuid[]) c), '1.00 500');

  -- The same product in its own unit and in packs on one invoice: one layer at the average cost.
  v2 := pg_temp.purchase('UNIT-P2', jsonb_build_array(pg_temp.line(2, 'Paket', 60, 100), pg_temp.line(100, 'Ədəd', 1, null)));
  perform pg_temp.expect('two lines', pg_temp.lines(v2), '2 Paket 60 100, 100 Ədəd 1 -');
  perform public.post_purchase_invoice_draft(v2);
  perform pg_temp.expect('both in stock', pg_temp.stock(), '700 / 700 / 700');
  perform pg_temp.expect('average cost', pg_temp.layer(v2), '200 at 1.1');

  -- The guard sees the price per piece (1, then 1.2 and 1), not 1, 60 and 1.
  perform pg_temp.expect('no price jump', (select count(*)::text from public.guard_check_e4('{"pct": 50}', null) where doc_no like 'UNIT-%'), '0');

  -- Amending takes the old pieces out and puts the new ones in.
  perform public.amend_posted_purchase_invoice(v, jsonb_build_object('header', pg_temp.head('UNIT-P1'),
    'items', jsonb_build_array(pg_temp.line(5, 'Paket', 50, 250)), 'payments', '[]'::jsonb), 'yarısı gəldi');
  perform pg_temp.expect('amended stock', pg_temp.stock(), '450 / 450 / 450');
  perform pg_temp.expect('amended line', pg_temp.lines(v), '5 Paket 50 250');

  perform public.cancel_purchase_invoice_atomic(v, 'test');
  perform public.cancel_purchase_invoice_atomic(v2, 'test');
  perform pg_temp.expect('cancelled: all out', pg_temp.stock(), '0 / 0 / 0');

  -- No or zero stock quantity: the line counts as it is; a negative one is refused.
  v := pg_temp.purchase('UNIT-P3', jsonb_build_array(pg_temp.line(3, 'Ədəd', 2, 0)));
  perform pg_temp.expect('zero is none', pg_temp.lines(v), '3 Ədəd 2 -');
  perform public.post_purchase_invoice_draft(v);
  perform pg_temp.expect('as before', pg_temp.stock() || ', ' || pg_temp.layer(v), '3 / 3 / 3, 3 at 2');
  begin
    perform pg_temp.purchase('UNIT-P4', jsonb_build_array(pg_temp.line(3, 'Paket', 2, -5)));
    v_err := 'ok';
  exception when check_violation then
    v_err := 'refused';
  end;
  perform pg_temp.expect('negative', v_err, 'refused');
end $$;

select 'ALL CHECKS PASSED';
rollback;
