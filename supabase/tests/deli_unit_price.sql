-- Checks supabase/migrations/20270106100000_deli_unit_price.sql (DELI-PRICE-2): base_quantity(sale_items) gives a
-- line's quantity in the product's stock unit (the numbers of tests/deliUnitPrice.test.mjs: 1 Vərəq of a 4 m sheet
-- = 4 m, 2.44 m² of a 1.22 m wide sheet = 2 m, 1 Qutu = its stock_quantity), and assistant_watch_context averages a
-- customer's usual price and quantity per that unit. One transaction, rolled back; the last line prints ALL CHECKS PASSED.

begin;
set local client_min_messages = warning;

insert into public.roles (name, permissions, description, is_system)
select 'Deli price test', '{"can_create_invoice": true, "can_view_sales": true, "can_view_products": true}'::jsonb, 'DELI-PRICE-2 test', false
where not exists (select 1 from public.roles where name = 'Deli price test');
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0de1-00000000000e', 'deli-price@example.test', '{"full_name": "Deli Price", "role_name": "Deli price test"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Deli price test' limit 1)
where id = '00000000-0000-0000-0de1-00000000000e';

insert into public.customers (id, full_name, code) values ('00000000-0000-0000-0de1-0000000000c1', 'Deli customer', 'DC-1');
-- 1414 MATT: a 4 m sheet, 1.22 m wide, stock in metres. Screws: pieces, also sold by the box of 50.
insert into public.products (id, name, code, unit, buy_price, sell_price, stock, inventory_mode, is_dimensional, cut_mode, base_length, full_sheet_length_m, base_width)
values ('00000000-0000-0000-0de1-0000000000d1', '1414 MATT test', 'DP-1', 'Metr', 115, 190, 40, 'polywood', true, 'length', 4, 4, 1.22);
insert into public.products (id, name, code, unit, buy_price, sell_price, stock)
values ('00000000-0000-0000-0de1-0000000000d2', 'Vint test', 'DP-2', 'Ədəd', 2, 2.5, 1000);
insert into public.sales (id, doc_no, customer_id, customer_name, doc_date, status, total_amount, paid_amount) values
  ('00000000-0000-0000-0de1-0000000000a1', 'DS-1', '00000000-0000-0000-0de1-0000000000c1', 'Deli customer', current_date - 3, 'posted', 0, 0);
insert into public.sale_items (id, sale_id, product_id, product_name, quantity, unit, unit_price, polywood_sale_mode, polywood_length_m, stock_quantity) values
  -- a whole sheet at 190 (its saved metres: 4), a metre at 60, a whole sheet without saved metres (old line)
  ('00000000-0000-0000-0de1-000000000001', '00000000-0000-0000-0de1-0000000000a1', '00000000-0000-0000-0de1-0000000000d1', '1414 MATT test', 1, 'Vərəq', 190, 'full_sheet', 4, null),
  ('00000000-0000-0000-0de1-000000000002', '00000000-0000-0000-0de1-0000000000a1', '00000000-0000-0000-0de1-0000000000d1', '1414 MATT test', 2, 'Metr', 60, 'linear_m', 2, null),
  ('00000000-0000-0000-0de1-000000000003', '00000000-0000-0000-0de1-0000000000a1', '00000000-0000-0000-0de1-0000000000d1', '1414 MATT test', 2, 'Vərəq', 190, 'full_sheet', null, null),
  -- 2.44 m² of the 1.22 m wide sheet (its metres not saved)
  ('00000000-0000-0000-0de1-000000000004', '00000000-0000-0000-0de1-0000000000a1', '00000000-0000-0000-0de1-0000000000d1', '1414 MATT test', 2.44, 'm²', 30, 'linear_m', null, null),
  -- a box of 50 screws (the form saves stock_quantity), 10 single screws, a unit the product has no factor for
  ('00000000-0000-0000-0de1-000000000005', '00000000-0000-0000-0de1-0000000000a1', '00000000-0000-0000-0de1-0000000000d2', 'Vint test', 1, 'Qutu', 120, null, null, 50),
  ('00000000-0000-0000-0de1-000000000006', '00000000-0000-0000-0de1-0000000000a1', '00000000-0000-0000-0de1-0000000000d2', 'Vint test', 10, 'ədəd', 2.6, null, null, null),
  ('00000000-0000-0000-0de1-000000000007', '00000000-0000-0000-0de1-0000000000a1', '00000000-0000-0000-0de1-0000000000d2', 'Vint test', 1, 'Paket', 99, null, null, null);

do $$
declare
  r jsonb;
  v numeric;
  sheet text := '00000000-0000-0000-0de1-0000000000d1';
  screw text := '00000000-0000-0000-0de1-0000000000d2';
begin
  -- base_quantity per line
  for v, r in
    select public.base_quantity(si), jsonb_build_object('id', si.id, 'expected', e.expected)
    from public.sale_items si
    join (values
      ('00000000-0000-0000-0de1-000000000001'::uuid, 4::numeric),
      ('00000000-0000-0000-0de1-000000000002', 2),
      ('00000000-0000-0000-0de1-000000000003', 8),
      ('00000000-0000-0000-0de1-000000000004', 2),
      ('00000000-0000-0000-0de1-000000000005', 50),
      ('00000000-0000-0000-0de1-000000000006', 10)
    ) e(id, expected) on e.id = si.id
  loop
    if v is distinct from (r ->> 'expected')::numeric then raise exception 'FAIL base_quantity %: got %', r, v; end if;
  end loop;
  if public.base_quantity(si) is not null from public.sale_items si where si.id = '00000000-0000-0000-0de1-000000000007' then
    raise exception 'FAIL a unit without a factor must give NULL';
  end if;

  -- usual price and quantity per stock unit
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0de1-00000000000e","role":"authenticated"}', true);
  r := public.assistant_watch_context('sale', '00000000-0000-0000-0de1-0000000000c1', array[sheet::uuid, screw::uuid]) -> 'products';
  -- per metre: 47.50, 60, 47.50, 36.60 → 47.90; metres 4, 2, 8, 2 → 4
  if (r -> sheet ->> 'usual_price')::numeric <> 47.90 then raise exception 'FAIL sheet usual price: %', r -> sheet; end if;
  if (r -> sheet ->> 'usual_qty')::numeric <> 4 then raise exception 'FAIL sheet usual qty: %', r -> sheet; end if;
  if (r -> sheet ->> 'times')::int <> 4 then raise exception 'FAIL sheet times: %', r -> sheet; end if;
  -- per piece: 2.40 (a box of 50 at 120) and 2.60; the Paket line is left out
  if (r -> screw ->> 'usual_price')::numeric <> 2.50 then raise exception 'FAIL screw usual price: %', r -> screw; end if;
  if (r -> screw ->> 'usual_qty')::numeric <> 30 then raise exception 'FAIL screw usual qty: %', r -> screw; end if;
  if (r -> screw ->> 'times')::int <> 2 then raise exception 'FAIL screw times: %', r -> screw; end if;
end $$;

-- No stored row was changed by the migration: it only defines functions.
select 'ALL CHECKS PASSED' as result;
rollback;
