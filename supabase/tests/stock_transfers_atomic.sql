-- Checks supabase/migrations/20261201110000_stock_transfers_atomic.sql (STK-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
-- (Lots and Polywood offcuts on a transfer are checked by supabase/tests/lot_outbound.sql.)

begin;

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-05a1-0000000000a1', 'STK-A', 'STK anbar A', false, now()),
  ('00000000-0000-0000-05a1-0000000000b1', 'STK-B', 'STK anbar B', false, now())
on conflict (id) do nothing;
-- P plain, Q plain, K kit of 2 x P, S service.
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m) values
  ('00000000-0000-0000-05a1-000000000001', 'STK-P', 'STK plain',   0, 2, false, false, 'standard', 4),
  ('00000000-0000-0000-05a1-000000000002', 'STK-Q', 'STK second',  0, 2, false, false, 'standard', 4),
  ('00000000-0000-0000-05a1-000000000003', 'STK-K', 'STK kit',     0, 0, false, true,  'standard', 4),
  ('00000000-0000-0000-05a1-000000000004', 'STK-S', 'STK service', 0, 0, true,  false, 'standard', 4)
on conflict (id) do nothing;
insert into public.product_bom (parent_product_id, component_product_id, quantity) values
  ('00000000-0000-0000-05a1-000000000003', '00000000-0000-0000-05a1-000000000001', 2);
select public.adjust_warehouse_stock('00000000-0000-0000-05a1-000000000001', '00000000-0000-0000-05a1-0000000000a1', 10);
select public.adjust_warehouse_stock('00000000-0000-0000-05a1-000000000002', '00000000-0000-0000-05a1-0000000000a1', 1);
-- The arrival of P in A, dated now (the back-dating check reads the stock movements).
insert into public.stock_movements (product_id, warehouse_id, movement_type, quantity, unit, reference_type, description)
values ('00000000-0000-0000-05a1-000000000001', '00000000-0000-0000-05a1-0000000000a1', 'in', 10, 'Ədəd', 'TEST', 'STK arrival'),
       ('00000000-0000-0000-05a1-000000000002', '00000000-0000-0000-05a1-0000000000a1', 'in', 1, 'Ədəd', 'TEST', 'STK arrival');

create or replace function pg_temp.st(p uuid, w uuid) returns numeric language sql as $$ select public.stock_available(p, w) $$;
create or replace function pg_temp.pl(p_items jsonb, p_extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('from_warehouse_id', '00000000-0000-0000-05a1-0000000000a1', 'to_warehouse_id', '00000000-0000-0000-05a1-0000000000b1',
                            'transfer_date', public.document_today()::text, 'items', p_items) || p_extra
$$;

do $$
declare
  a uuid := '00000000-0000-0000-05a1-0000000000a1';
  b uuid := '00000000-0000-0000-05a1-0000000000b1';
  p uuid := '00000000-0000-0000-05a1-000000000001';
  q uuid := '00000000-0000-0000-05a1-000000000002';
  r jsonb; v_id uuid; v_n bigint; v_tr bigint; v_mv bigint;
begin
  -- 1. Two lines of the same product are merged; both warehouses move; the product total stays.
  r := public.post_stock_transfer(pg_temp.pl(jsonb_build_array(
    jsonb_build_object('product_id', p, 'quantity', 2, 'product_name', 'STK plain', 'unit', 'Ədəd'),
    jsonb_build_object('product_id', p, 'quantity', 1, 'product_name', 'STK plain', 'unit', 'Ədəd')), '{"idempotency_key": "stk-1"}'));
  v_id := (r ->> 'transfer_id')::uuid;
  if r ->> 'reference_number' !~ '^TRN-\d{4}-\d{6}$' then raise exception 'FAIL number %', r; end if;
  if pg_temp.st(p, a) <> 7 or pg_temp.st(p, b) <> 3 then raise exception 'FAIL stock % %', pg_temp.st(p, a), pg_temp.st(p, b); end if;
  if (select stock from public.products where id = p) <> 10 then raise exception 'FAIL product total changed'; end if;
  if (select count(*) from public.stock_transfer_items where transfer_id = v_id) <> 1 or (select quantity from public.stock_transfer_items where transfer_id = v_id) <> 3
     or (select line_no from public.stock_transfer_items where transfer_id = v_id) <> 1 then raise exception 'FAIL merged line'; end if;
  if (select count(*) from public.stock_movements where reference_id = v_id and reference_type in ('TRANSFER_OUT', 'TRANSFER_IN') and source_line_id is not null) <> 2 then
    raise exception 'FAIL movements';
  end if;
  if (select status from public.stock_transfers where id = v_id) <> 'completed' then raise exception 'FAIL status'; end if;
  -- Idempotency: the same key gives the same document and moves nothing.
  r := public.post_stock_transfer(pg_temp.pl(jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 3)), '{"idempotency_key": "stk-1"}'));
  if (r ->> 'transfer_id')::uuid <> v_id or (r ->> 'replayed')::boolean is not true or pg_temp.st(p, a) <> 7 then raise exception 'FAIL idempotency %', r; end if;
  -- The DATE engine sees the movements.
  if not exists (select 1 from public._stock_events(p, b) e where e.qty = 3) then raise exception 'FAIL _stock_events'; end if;

  -- 2. Refusals write nothing, even when an earlier line was fine.
  select count(*) into v_tr from public.stock_transfers;
  select count(*) into v_mv from public.stock_movements;
  begin
    perform public.post_stock_transfer(pg_temp.pl(jsonb_build_array(
      jsonb_build_object('product_id', p, 'quantity', 1, 'product_name', 'STK plain'),
      jsonb_build_object('product_id', q, 'quantity', 5, 'product_name', 'STK second'))));
    raise exception 'FAIL shortage accepted';
  exception when sqlstate '22023' then if sqlerrm not like 'STK second: transfer miqdarı%' then raise; end if;
  end;
  begin perform public.post_stock_transfer(pg_temp.pl(jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 1)), jsonb_build_object('to_warehouse_id', a))); raise exception 'FAIL same warehouse';
  exception when sqlstate '22023' then null; end;
  begin perform public.post_stock_transfer(pg_temp.pl(jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-05a1-000000000003', 'quantity', 1)))); raise exception 'FAIL kit';
  exception when sqlstate '22023' then if sqlerrm not like '%dəst%' then raise; end if; end;
  begin perform public.post_stock_transfer(pg_temp.pl(jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-05a1-000000000004', 'quantity', 1)))); raise exception 'FAIL service';
  exception when sqlstate '22023' then if sqlerrm not like '%xidmət%' then raise; end if; end;
  begin perform public.post_stock_transfer(pg_temp.pl(jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 1)), jsonb_build_object('transfer_date', (public.document_today() + 1)::text))); raise exception 'FAIL future';
  exception when sqlstate '22023' then null; end;
  begin perform public.post_stock_transfer(pg_temp.pl('[]'::jsonb)); raise exception 'FAIL no lines';
  exception when sqlstate '22023' then null; end;
  -- Back-dated before the goods arrived: refused.
  begin perform public.post_stock_transfer(pg_temp.pl(jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 1, 'product_name', 'STK plain')),
                                           jsonb_build_object('transfer_date', (public.document_today() - 10)::text)));
    raise exception 'FAIL back-dated before arrival';
  exception when sqlstate '22023' then if sqlerrm not like '%qalıq çatmır%' then raise; end if; end;
  if (select count(*) from public.stock_transfers) <> v_tr or (select count(*) from public.stock_movements) <> v_mv or pg_temp.st(p, a) <> 7 or pg_temp.st(q, a) <> 1 then
    raise exception 'FAIL a refusal wrote rows or moved stock';
  end if;

  -- 3. Cancel: everything goes back; refused twice and refused without a reason.
  begin perform public.cancel_stock_transfer(v_id, ''); raise exception 'FAIL no reason';
  exception when sqlstate '22023' then null; end;
  perform public.cancel_stock_transfer(v_id, 'wrong warehouse', null);
  if pg_temp.st(p, a) <> 10 or pg_temp.st(p, b) <> 0 then raise exception 'FAIL cancel stock % %', pg_temp.st(p, a), pg_temp.st(p, b); end if;
  if (select status from public.stock_transfers where id = v_id) <> 'cancelled' or (select cancel_reason from public.stock_transfers where id = v_id) <> 'wrong warehouse' then raise exception 'FAIL cancel header'; end if;
  if (select count(*) from public.stock_movements where reference_id = v_id and reference_type in ('TRANSFER_CANCEL_OUT', 'TRANSFER_CANCEL_IN')) <> 2 then raise exception 'FAIL cancel movements'; end if;
  if (select count(*) from public.stock_transfer_items where transfer_id = v_id) <> 1 then raise exception 'FAIL lines deleted'; end if;
  begin perform public.cancel_stock_transfer(v_id, 'again'); raise exception 'FAIL double cancel';
  exception when sqlstate '22023' then null; end;

  -- 4. Goods already sold from the target: cancel refused, nothing moves.
  r := public.post_stock_transfer(pg_temp.pl(jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 4, 'product_name', 'STK plain'))));
  v_id := (r ->> 'transfer_id')::uuid;
  perform public.adjust_warehouse_stock(p, b, -3);
  begin perform public.cancel_stock_transfer(v_id, 'too late'); raise exception 'FAIL cancel after the goods left';
  exception when sqlstate '22023' then if sqlerrm not like '%transfer ləğv edilə bilməz%' then raise; end if; end;
  if (select status from public.stock_transfers where id = v_id) <> 'completed' or pg_temp.st(p, b) <> 1 then raise exception 'FAIL refused cancel changed something'; end if;

  -- 5. Numbers come from the sequence and do not repeat.
  select count(distinct reference_number), count(*) into v_n, v_tr from public.stock_transfers where reference_number ~ '^TRN-\d{4}-\d{6}$';
  if v_n <> v_tr then raise exception 'FAIL duplicate numbers'; end if;
end $$;

-- Browsers cannot call the functions (the server checks the permission and the warehouse scope).
do $$
begin
  if has_function_privilege('authenticated', 'public.post_stock_transfer(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.cancel_stock_transfer(uuid, text, uuid)', 'execute') then
    raise exception 'FAIL browsers can call the transfer functions';
  end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
