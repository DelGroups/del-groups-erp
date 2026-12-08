-- Checks supabase/migrations/20261227100000_kit_other_paths.sql (KIT-2) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED.
-- Leaves test rows behind: run it on a throwaway database only.
--
-- A kit K (chair) = 1 × E (base) + 2 × R (seat). stock_move refuses K (purchase, opening balance, write-off,
-- production all reach it) except when undoing an older document; consignment dispatch and the settlement
-- return move E and R (stock and movements), never K.

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0c27-0000000000a1', 'KIT2-A', 'KIT2 anbar', false, now())
on conflict (id) do nothing;

insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0c27-000000000001', 'KIT2-E', 'KIT2 base',  0, 10, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c27-000000000002', 'KIT2-R', 'KIT2 seat',  0, 20, false, false, 'standard', 4, 'Dəst'),
  ('00000000-0000-0000-0c27-000000000003', 'KIT2-K', 'KIT2 chair', 0, 0,  false, true,  'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c27-000000000004', 'KIT2-B', 'KIT2 no bom', 0, 0, false, true,  'standard', 4, 'Ədəd')
on conflict (id) do nothing;
insert into public.product_bom (parent_product_id, component_product_id, quantity) values
  ('00000000-0000-0000-0c27-000000000003', '00000000-0000-0000-0c27-000000000001', 1),
  ('00000000-0000-0000-0c27-000000000003', '00000000-0000-0000-0c27-000000000002', 2);
insert into public.consignment_partners (id, code, name) values
  ('00000000-0000-0000-0c27-0000000000b1', 'KIT2-P', 'KIT2 partner')
on conflict (id) do nothing;

-- E 10 and R 20 in the test warehouse.
select public.adjust_warehouse_stock('00000000-0000-0000-0c27-000000000001', '00000000-0000-0000-0c27-0000000000a1', 10);
select public.adjust_warehouse_stock('00000000-0000-0000-0c27-000000000002', '00000000-0000-0000-0c27-0000000000a1', 20);

create or replace function pg_temp.qty(p uuid) returns numeric language sql as $$
  select coalesce(sum(current_stock), 0) from public.warehouse_stocks
  where product_id = p and warehouse_id = '00000000-0000-0000-0c27-0000000000a1'::uuid;
$$;
-- The error a statement raises ('' when it runs).
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return '';
exception when others then
  return sqlerrm;
end $$;
create or replace function pg_temp.expect(p_step text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL %', p_step; end if;
end $$;
-- Stock of E and R in the test warehouse, and products.stock agreeing with it.
create or replace function pg_temp.stock(p_step text, e numeric, r numeric) returns void language plpgsql as $$
begin
  if pg_temp.qty('00000000-0000-0000-0c27-000000000001') <> e or pg_temp.qty('00000000-0000-0000-0c27-000000000002') <> r then
    raise exception 'FAIL % stock: E % (want %), R % (want %)', p_step,
      pg_temp.qty('00000000-0000-0000-0c27-000000000001'), e, pg_temp.qty('00000000-0000-0000-0c27-000000000002'), r;
  end if;
  if (select stock from public.products where id = '00000000-0000-0000-0c27-000000000001') <> e
     or (select stock from public.products where id = '00000000-0000-0000-0c27-000000000002') <> r then
    raise exception 'FAIL % products.stock differs from the warehouse rows', p_step;
  end if;
  if pg_temp.qty('00000000-0000-0000-0c27-000000000003') <> 0 then
    raise exception 'FAIL % the kit got stock of its own', p_step;
  end if;
end $$;

-- 1. Helpers.
do $$
declare
  r record;
  n int := 0;
begin
  perform pg_temp.expect('kit flag', public._product_is_kit('00000000-0000-0000-0c27-000000000003')
    and not public._product_is_kit('00000000-0000-0000-0c27-000000000001')
    and not public._product_is_kit(gen_random_uuid()));
  for r in select * from public._stock_parts('00000000-0000-0000-0c27-000000000003', 3) loop
    n := n + 1;
    if r.product_id = '00000000-0000-0000-0c27-000000000001' then
      perform pg_temp.expect('parts: E 3', r.quantity = 3 and r.unit = 'Ədəd' and r.product_name = 'KIT2 base' and r.kit_name = 'KIT2 chair');
    elsif r.product_id = '00000000-0000-0000-0c27-000000000002' then
      perform pg_temp.expect('parts: R 6 in its own unit', r.quantity = 6 and r.unit = 'Dəst' and r.kit_name = 'KIT2 chair');
    else
      raise exception 'FAIL parts: unexpected %', r.product_id;
    end if;
  end loop;
  perform pg_temp.expect('parts: two components', n = 2);
  select * into r from public._stock_parts('00000000-0000-0000-0c27-000000000001', 4);
  perform pg_temp.expect('parts: a plain product is itself', r.product_id = '00000000-0000-0000-0c27-000000000001' and r.quantity = 4 and r.kit_name is null);
  perform pg_temp.expect('parts: a kit without BOM is refused',
    pg_temp.err($q$select * from public._stock_parts('00000000-0000-0000-0c27-000000000004', 1)$q$) like 'composite_bom_missing:%KIT2 no bom%');
end $$;

-- 2. stock_move never skips a kit silently any more.
do $$
declare
  v_err text;
begin
  v_err := pg_temp.err($q$select public.stock_move('00000000-0000-0000-0c27-000000000003', '00000000-0000-0000-0c27-0000000000a1', 1, false)$q$);
  perform pg_temp.expect('stock_move in: refused, naming the kit', v_err like 'kit_not_stocked: KIT2 chair — %');
  v_err := pg_temp.err($q$select public.stock_move('00000000-0000-0000-0c27-000000000003', '00000000-0000-0000-0c27-0000000000a1', -1, true)$q$);
  perform pg_temp.expect('stock_move out: refused', v_err like 'kit_not_stocked:%');
  perform pg_temp.expect('stock_move 0: nothing to do', public.stock_move('00000000-0000-0000-0c27-000000000003', '00000000-0000-0000-0c27-0000000000a1', 0, true) is null);
  -- The undo of an older document (lot context mode 'reverse') still skips it: that document moved nothing.
  perform public.lot_ctx_begin(jsonb_build_object('doc_type', 'purchase', 'mode', 'reverse'));
  perform pg_temp.expect('undo: skipped', public.stock_move('00000000-0000-0000-0c27-000000000003', '00000000-0000-0000-0c27-0000000000a1', -1, true) is null);
  perform public.lot_ctx_end();
  -- The paths built on it: an opening balance / receipt line, the stock adjust RPC, a write-off.
  v_err := pg_temp.err($q$select public.adjust_warehouse_stock('00000000-0000-0000-0c27-000000000003', '00000000-0000-0000-0c27-0000000000a1', 5)$q$);
  perform pg_temp.expect('adjust_warehouse_stock: refused', v_err like 'kit_not_stocked:%');
  v_err := pg_temp.err($q$select public.lot_post_inbound_line(jsonb_build_object('doc_type', 'inventory_initial_balance', 'doc_id', gen_random_uuid(), 'origin_type', 'opening'),
    '00000000-0000-0000-0c27-000000000003', '00000000-0000-0000-0c27-0000000000a1', 5)$q$);
  perform pg_temp.expect('opening balance line: refused', v_err like 'kit_not_stocked:%');
  v_err := pg_temp.err($q$select public._inventory_writeoff_apply(gen_random_uuid(), 'KIT2-W', '00000000-0000-0000-0c27-0000000000a1',
    jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c27-000000000003', 'quantity', 1)))$q$);
  perform pg_temp.expect('write-off: refused', v_err like 'kit_not_stocked:%');
  perform pg_temp.stock('after the refusals', 10, 20);
  perform pg_temp.expect('a plain product still moves', public.stock_move('00000000-0000-0000-0c27-000000000001', '00000000-0000-0000-0c27-0000000000a1', 0.5, true) = 10.5);
  perform public.stock_move('00000000-0000-0000-0c27-000000000001', '00000000-0000-0000-0c27-0000000000a1', -0.5, true);
end $$;

-- 3. Consignment dispatch: a kit goes out as its components.
do $$
declare
  v_res jsonb;
  v_id uuid;
  v_err text;
begin
  -- Two kits need 4 seats; a seat line on top asks for 21 in all (20 in stock): refused, nothing moves.
  v_err := pg_temp.err(format($q$select public.create_consignment_dispatch_atomic(%L::jsonb)$q$, jsonb_build_object(
    'partner_id', '00000000-0000-0000-0c27-0000000000b1', 'warehouse_id', '00000000-0000-0000-0c27-0000000000a1',
    'items', jsonb_build_array(
      jsonb_build_object('product_id', '00000000-0000-0000-0c27-000000000003', 'quantity', 2, 'unit_price', 50),
      jsonb_build_object('product_id', '00000000-0000-0000-0c27-000000000002', 'quantity', 17, 'unit_price', 5)))));
  perform pg_temp.expect('dispatch: seats short, counted across lines', v_err like 'insufficient_stock: KIT2 seat:%');
  perform pg_temp.stock('after the refused dispatch', 10, 20);

  v_res := public.create_consignment_dispatch_atomic(jsonb_build_object(
    'partner_id', '00000000-0000-0000-0c27-0000000000b1', 'warehouse_id', '00000000-0000-0000-0c27-0000000000a1',
    'dispatch_no', 'KIT2-D1',
    'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c27-000000000003', 'quantity', 2,
      'unit_price', 50, 'product_name', 'KIT2 chair', 'unit', 'Ədəd'))));
  v_id := (v_res->>'id')::uuid;
  perform pg_temp.stock('after the dispatch', 8, 16);
  perform pg_temp.expect('dispatch: E movement', (select sum(quantity) from public.stock_movements
    where reference_id = v_id and product_id = '00000000-0000-0000-0c27-000000000001' and movement_type = 'out') = 2);
  perform pg_temp.expect('dispatch: R movement in its unit', (select sum(quantity) from public.stock_movements
    where reference_id = v_id and product_id = '00000000-0000-0000-0c27-000000000002' and movement_type = 'out' and unit = 'Dəst') = 4);
  perform pg_temp.expect('dispatch: no kit movement', not exists (select 1 from public.stock_movements
    where reference_id = v_id and product_id = '00000000-0000-0000-0c27-000000000003'));
  perform pg_temp.expect('dispatch: the description names the kit', exists (select 1 from public.stock_movements
    where reference_id = v_id and description = 'Əmanət mal çıxışı KIT2-D1 — KIT2 seat (KIT2 chair)'));
  perform pg_temp.expect('dispatch: the partner holds the kit', (select remaining_qty from public.consignment_inventory
    where partner_id = '00000000-0000-0000-0c27-0000000000b1' and product_id = '00000000-0000-0000-0c27-000000000003') = 2);

  -- A plain product still goes out as itself.
  v_res := public.create_consignment_dispatch_atomic(jsonb_build_object(
    'partner_id', '00000000-0000-0000-0c27-0000000000b1', 'warehouse_id', '00000000-0000-0000-0c27-0000000000a1',
    'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c27-000000000001', 'quantity', 1, 'unit_price', 10, 'product_name', 'KIT2 base'))));
  perform pg_temp.stock('after the plain dispatch', 7, 16);
  perform pg_temp.expect('plain dispatch: one movement', (select count(*) from public.stock_movements where reference_id = (v_res->>'id')::uuid) = 1);
end $$;

-- 4. Settlement return: the kit comes back as its components; the sold one moves no stock.
do $$
begin
  perform public.settle_consignment_partner_atomic(jsonb_build_object(
    'partner_id', '00000000-0000-0000-0c27-0000000000b1', 'report_period', '2026-11',
    'return_warehouse_id', '00000000-0000-0000-0c27-0000000000a1',
    'lines', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c27-000000000003',
      'quantity_sold', 1, 'quantity_returned', 1, 'unit_price', 50))));
  perform pg_temp.stock('after the settlement', 8, 18);
  perform pg_temp.expect('return: component movements', (select count(*) from public.stock_movements
    where reference_type = 'consignment_return' and reference_id = '00000000-0000-0000-0c27-0000000000b1'
      and product_id in ('00000000-0000-0000-0c27-000000000001', '00000000-0000-0000-0c27-000000000002')) = 2);
  perform pg_temp.expect('return: no kit movement', not exists (select 1 from public.stock_movements
    where reference_type = 'consignment_return' and product_id = '00000000-0000-0000-0c27-000000000003'));
  perform pg_temp.expect('return: the partner holds none', (select remaining_qty from public.consignment_inventory
    where partner_id = '00000000-0000-0000-0c27-0000000000b1' and product_id = '00000000-0000-0000-0c27-000000000003') = 0);
  -- The app's consignment return calls this per line.
  perform public.consignment_adjust_warehouse_stock('00000000-0000-0000-0c27-000000000003', '00000000-0000-0000-0c27-0000000000a1', 1);
  perform pg_temp.stock('after the app return', 9, 20);
  perform public.consignment_adjust_warehouse_stock('00000000-0000-0000-0c27-000000000001', '00000000-0000-0000-0c27-0000000000a1', 1);
  perform pg_temp.stock('a plain product as itself', 10, 20);
end $$;

-- 5. Grants: the helpers are internal.
do $$
begin
  perform pg_temp.expect('helpers: not for anon / authenticated',
    not has_function_privilege('anon', 'public._stock_parts(uuid, numeric)', 'execute')
    and not has_function_privilege('authenticated', 'public._stock_parts(uuid, numeric)', 'execute')
    and not has_function_privilege('authenticated', 'public._product_is_kit(uuid)', 'execute')
    and has_function_privilege('service_role', 'public._stock_parts(uuid, numeric)', 'execute'));
  perform pg_temp.expect('stock_move: still server-only', not has_function_privilege('authenticated', 'public.stock_move(uuid, uuid, numeric, boolean)', 'execute'));
end $$;

select 'ALL CHECKS PASSED';
