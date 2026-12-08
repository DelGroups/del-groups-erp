-- Checks supabase/migrations/20261228100000_consignment_return_atomic.sql (CONS-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED.
-- Leaves test rows behind: run it on a throwaway database only.
--
-- A partner holds 5 × P (a plain product, sent with a dispatch) and 2 × K (a kit: 1 × E + 2 × R). A consignment
-- return puts the goods back in one transaction: partner stock, warehouse stock (the kit as E and R), one 'in'
-- movement per stocked product, and the return document. A refused return changes nothing.

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c51-00000000000a', 'cons1-a@example.test', '{"full_name": "Cons Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0c51-00000000000b', 'cons1-n@example.test', '{"full_name": "Cons Nobody"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c51-00000000000a';
update public.profiles set role_id = null where id = '00000000-0000-0000-0c51-00000000000b';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0c51-0000000000a1', 'CONS1-A', 'CONS1 anbar', false, now())
on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0c51-000000000001', 'CONS1-E', 'CONS1 base',  0, 10, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c51-000000000002', 'CONS1-R', 'CONS1 seat',  0, 20, false, false, 'standard', 4, 'Dəst'),
  ('00000000-0000-0000-0c51-000000000003', 'CONS1-K', 'CONS1 chair', 0, 0,  false, true,  'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c51-000000000004', 'CONS1-P', 'CONS1 lamp',  0, 5,  false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c51-000000000005', 'CONS1-Z', 'CONS1 never', 0, 5,  false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
insert into public.product_bom (parent_product_id, component_product_id, quantity) values
  ('00000000-0000-0000-0c51-000000000003', '00000000-0000-0000-0c51-000000000001', 1),
  ('00000000-0000-0000-0c51-000000000003', '00000000-0000-0000-0c51-000000000002', 2);
insert into public.consignment_partners (id, code, name) values
  ('00000000-0000-0000-0c51-0000000000b1', 'CONS1-P', 'CONS1 partner')
on conflict (id) do nothing;

-- P: 10 in the warehouse, 5 sent to the partner with a dispatch (stock 5 left).
select public.adjust_warehouse_stock('00000000-0000-0000-0c51-000000000004', '00000000-0000-0000-0c51-0000000000a1', 10);
select public.create_consignment_dispatch_atomic(jsonb_build_object(
  'partner_id', '00000000-0000-0000-0c51-0000000000b1', 'warehouse_id', '00000000-0000-0000-0c51-0000000000a1',
  'dispatch_no', 'CONS1-D1',
  'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000004', 'quantity', 5,
    'unit_price', 9, 'product_name', 'CONS1 lamp', 'unit', 'Ədəd'))));
-- K: the partner holds 2 kits (as KIT-2's dispatch leaves them; written directly so this test does not need KIT-2).
insert into public.consignment_inventory (partner_id, product_id, product_code, product_name, unit, delivered_qty, remaining_qty, unit_price)
values ('00000000-0000-0000-0c51-0000000000b1', '00000000-0000-0000-0c51-000000000003', 'CONS1-K', 'CONS1 chair', 'Ədəd', 2, 2, 50);

create or replace function pg_temp.qty(p uuid) returns numeric language sql as $$
  select coalesce(sum(current_stock), 0) from public.warehouse_stocks
  where product_id = p and warehouse_id = '00000000-0000-0000-0c51-0000000000a1'::uuid;
$$;
create or replace function pg_temp.held(p uuid) returns numeric language sql as $$
  select remaining_qty from public.consignment_inventory
  where partner_id = '00000000-0000-0000-0c51-0000000000b1'::uuid and product_id = p;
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
create or replace function pg_temp.ret(p_items jsonb, p_no text) returns text language sql as $$
  select format($q$select public.create_consignment_return_atomic(%L::jsonb)$q$, jsonb_build_object(
    'partner_id', '00000000-0000-0000-0c51-0000000000b1', 'warehouse_id', '00000000-0000-0000-0c51-0000000000a1',
    'warehouse_name', 'CONS1 anbar', 'return_no', p_no, 'return_date', '2026-12-01', 'items', p_items,
    'created_by', '00000000-0000-0000-0c51-00000000000a'));
$$;
-- Nothing changed since the start: stock, partner stock, no return document or movement.
create or replace function pg_temp.untouched(p_step text) returns void language plpgsql as $$
begin
  perform pg_temp.expect(p_step || ': warehouse stock unchanged',
    pg_temp.qty('00000000-0000-0000-0c51-000000000004') = 5 and pg_temp.qty('00000000-0000-0000-0c51-000000000001') = 0
    and pg_temp.qty('00000000-0000-0000-0c51-000000000002') = 0);
  perform pg_temp.expect(p_step || ': partner stock unchanged',
    pg_temp.held('00000000-0000-0000-0c51-000000000004') = 5 and pg_temp.held('00000000-0000-0000-0c51-000000000003') = 2);
  perform pg_temp.expect(p_step || ': no document', not exists (select 1 from public.consignment_returns
    where partner_id = '00000000-0000-0000-0c51-0000000000b1'));
  perform pg_temp.expect(p_step || ': no movement', not exists (select 1 from public.stock_movements
    where reference_type = 'consignment_return' and warehouse_id = '00000000-0000-0000-0c51-0000000000a1'));
end $$;

-- 1. Refusals change nothing.
do $$
declare
  v_err text;
begin
  perform pg_temp.untouched('start');
  -- 4 + 2 lamps on two lines = 6, the partner holds 5; the kit line before it must not have moved either.
  v_err := pg_temp.err(pg_temp.ret(jsonb_build_array(
    jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000003', 'quantity', 1),
    jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000004', 'quantity', 4),
    jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000004', 'quantity', 2)), 'CONS1-X1'));
  perform pg_temp.expect('too many, counted across lines: ' || v_err, v_err = 'remaining_qty: CONS1 lamp: tərəfdaşda qalan 5');
  perform pg_temp.untouched('after too many');

  v_err := pg_temp.err(pg_temp.ret(jsonb_build_array(
    jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000004', 'quantity', 1),
    jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000005', 'quantity', 1)), 'CONS1-X2'));
  perform pg_temp.expect('not at the partner: ' || v_err, v_err = 'not_in_partner_stock: CONS1 never tərəfdaşda yoxdur');
  perform pg_temp.untouched('after not at the partner');

  v_err := pg_temp.err(pg_temp.ret('[{"product_id": "00000000-0000-0000-0c51-000000000004", "quantity": 0}]'::jsonb, 'CONS1-X3'));
  perform pg_temp.expect('no lines: ' || v_err, v_err like 'items_required:%');
  v_err := pg_temp.err(format($q$select public.create_consignment_return_atomic(%L::jsonb)$q$, jsonb_build_object(
    'partner_id', '00000000-0000-0000-0c51-0000000000b1',
    'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000004', 'quantity', 1)))));
  perform pg_temp.expect('no warehouse: ' || v_err, v_err like 'warehouse_required:%');
  v_err := pg_temp.err(format($q$select public.create_consignment_return_atomic(%L::jsonb)$q$, jsonb_build_object(
    'partner_id', gen_random_uuid(), 'warehouse_id', '00000000-0000-0000-0c51-0000000000a1',
    'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000004', 'quantity', 1)))));
  perform pg_temp.expect('unknown partner: ' || v_err, v_err like 'partner_not_found:%');

  -- A signed-in user without can_manage_consignments is refused inside the function as well.
  perform set_config('request.jwt.claims', '{"sub": "00000000-0000-0000-0c51-00000000000b", "role": "authenticated"}', true);
  v_err := pg_temp.err(pg_temp.ret('[{"product_id": "00000000-0000-0000-0c51-000000000004", "quantity": 1}]'::jsonb, 'CONS1-X4'));
  perform set_config('request.jwt.claims', '', true);
  perform pg_temp.expect('no permission: ' || v_err, v_err like 'forbidden:%');
  perform pg_temp.untouched('after the refusals');
end $$;

-- 2. A return of 1 kit and 2 + 1 lamps (two lines of one product).
do $$
declare
  v_res jsonb;
  v_id uuid;
begin
  v_res := public.create_consignment_return_atomic(jsonb_build_object(
    'partner_id', '00000000-0000-0000-0c51-0000000000b1', 'warehouse_id', '00000000-0000-0000-0c51-0000000000a1',
    'warehouse_name', 'CONS1 anbar', 'return_no', 'CONS1-R1', 'return_date', '2026-12-01', 'notes', ' test ',
    'created_by', '00000000-0000-0000-0c51-00000000000a',
    'items', jsonb_build_array(
      jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000004', 'quantity', 2),
      jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000003', 'quantity', 1),
      jsonb_build_object('product_id', '00000000-0000-0000-0c51-000000000004', 'quantity', 1))));
  v_id := (v_res->>'id')::uuid;
  perform pg_temp.expect('result: the document with the partner name', v_res->>'return_no' = 'CONS1-R1'
    and v_res->>'partner_name' = 'CONS1 partner' and v_res->>'warehouse_name' = 'CONS1 anbar' and v_res->>'notes' = 'test'
    and v_res->>'return_date' = '2026-12-01' and v_res->>'created_by' = '00000000-0000-0000-0c51-00000000000a');
  perform pg_temp.expect('document: one item per product, lamps added up', jsonb_array_length(v_res->'items') = 2
    and exists (select 1 from jsonb_array_elements(v_res->'items') i
                where i->>'product_id' = '00000000-0000-0000-0c51-000000000004' and (i->>'quantity')::numeric = 3
                  and i->>'product_name' = 'CONS1 lamp' and (i->>'unit_price')::numeric = 9));

  perform pg_temp.expect('warehouse: lamps back', pg_temp.qty('00000000-0000-0000-0c51-000000000004') = 8);
  perform pg_temp.expect('warehouse: the kit came back as its components',
    pg_temp.qty('00000000-0000-0000-0c51-000000000001') = 1 and pg_temp.qty('00000000-0000-0000-0c51-000000000002') = 2
    and pg_temp.qty('00000000-0000-0000-0c51-000000000003') = 0);
  perform pg_temp.expect('products.stock follows', (select stock from public.products where id = '00000000-0000-0000-0c51-000000000004') = 8
    and (select stock from public.products where id = '00000000-0000-0000-0c51-000000000002') = 2);
  perform pg_temp.expect('partner: lamps 2 left, returned 3', pg_temp.held('00000000-0000-0000-0c51-000000000004') = 2
    and (select returned_qty from public.consignment_inventory where partner_id = '00000000-0000-0000-0c51-0000000000b1'
         and product_id = '00000000-0000-0000-0c51-000000000004') = 3);
  perform pg_temp.expect('partner: 1 kit left', pg_temp.held('00000000-0000-0000-0c51-000000000003') = 1);

  perform pg_temp.expect('movements: lamp in 3', (select sum(quantity) from public.stock_movements
    where reference_id = v_id and reference_type = 'consignment_return' and movement_type = 'in'
      and product_id = '00000000-0000-0000-0c51-000000000004') = 3);
  perform pg_temp.expect('movements: E 1 and R 2 in its own unit', (select sum(quantity) from public.stock_movements
    where reference_id = v_id and product_id = '00000000-0000-0000-0c51-000000000001' and movement_type = 'in' and unit = 'Ədəd') = 1
    and (select sum(quantity) from public.stock_movements
    where reference_id = v_id and product_id = '00000000-0000-0000-0c51-000000000002' and movement_type = 'in' and unit = 'Dəst') = 2);
  perform pg_temp.expect('movements: none for the kit', not exists (select 1 from public.stock_movements
    where reference_id = v_id and product_id = '00000000-0000-0000-0c51-000000000003'));
  perform pg_temp.expect('movements: three rows, by the user', (select count(*) from public.stock_movements where reference_id = v_id) = 3
    and not exists (select 1 from public.stock_movements where reference_id = v_id
                    and created_by is distinct from '00000000-0000-0000-0c51-00000000000a'));
  perform pg_temp.expect('movements: the description names the partner and the kit', exists (select 1 from public.stock_movements
    where reference_id = v_id and description = 'Əmanət qaytarma CONS1-R1 — CONS1 partner — CONS1 seat (CONS1 chair)'));
  perform pg_temp.expect('the document date reset', current_setting('app.document_date', true) is null
    or current_setting('app.document_date', true) = '');

  -- What is left at the partner can still come back; one more is refused.
  perform pg_temp.expect('the rest: 3 lamps refused', pg_temp.err(pg_temp.ret(
    '[{"product_id": "00000000-0000-0000-0c51-000000000004", "quantity": 3}]'::jsonb, 'CONS1-X5'))
    = 'remaining_qty: CONS1 lamp: tərəfdaşda qalan 2');
end $$;

-- 3. Grants: neither function is open to signed-in users or anon.
do $$
begin
  perform pg_temp.expect('return: server only',
    not has_function_privilege('anon', 'public.create_consignment_return_atomic(jsonb)', 'execute')
    and not has_function_privilege('authenticated', 'public.create_consignment_return_atomic(jsonb)', 'execute')
    and has_function_privilege('service_role', 'public.create_consignment_return_atomic(jsonb)', 'execute'));
  perform pg_temp.expect('consignment_adjust_warehouse_stock: server only',
    not has_function_privilege('anon', 'public.consignment_adjust_warehouse_stock(uuid, uuid, numeric)', 'execute')
    and not has_function_privilege('authenticated', 'public.consignment_adjust_warehouse_stock(uuid, uuid, numeric)', 'execute')
    and has_function_privilege('service_role', 'public.consignment_adjust_warehouse_stock(uuid, uuid, numeric)', 'execute'));
  perform pg_temp.expect('return: SECURITY DEFINER with a fixed search_path', (select prosecdef and proconfig is not null
    from pg_proc where oid = 'public.create_consignment_return_atomic(jsonb)'::regprocedure));
end $$;

select 'ALL CHECKS PASSED';
