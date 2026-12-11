-- Checks supabase/migrations/20270105100000_pieces_general.sql on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--   1. the piece that leaves least, the oldest of equals, or the one picked on the line
--   2. a remainder under the smallest usable remnant is scrap: a document, FIFO and a balanced journal; cancelling undoes it
--   3. an area cut: one or two rectangles come back, the m² add up; cancelling joins them again
--   4. pieces written off by hand: stock, FIFO and journal; editing gives the old ones back
--   5. the cut mode cannot change while there are pieces
--   6. the weighed quantity of an approximate unit

begin;

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0a15-0000000000e1', 'PCG-W', 'PCG anbar', false, now());
insert into public.customers (id, full_name) values ('00000000-0000-0000-0a15-0000000000c1', 'PCG müştəri');
insert into public.products (id, code, name, unit, stock, buy_price, is_service, is_dimensional, inventory_mode, cut_mode, base_length, base_width, cut_min_remnant) values
  ('00000000-0000-0000-0a15-000000000001', 'PCG-1', 'PCG kabel', 'Metr', 0, 1, false, true, 'polywood', 'length', 100, null, 0.5),
  ('00000000-0000-0000-0a15-000000000002', 'PCG-2', 'PCG lövhə', 'Kvadrat Metr', 0, 10, false, true, 'polywood', 'area', 2.44, 1.22, 0.3);
insert into public.products (id, code, name, unit, stock, buy_price, is_service) values
  ('00000000-0000-0000-0a15-000000000003', 'PCG-3', 'PCG mismar', 'Kiloqram', 0, 5, false);
insert into public.polywood_pieces (id, product_id, warehouse_id, length_m, piece_type, status, created_at) values
  ('00000000-0000-0000-0a15-0000000000f1', '00000000-0000-0000-0a15-000000000001', '00000000-0000-0000-0a15-0000000000e1', 10, 'cut', 'available', now() - interval '1 day'),
  ('00000000-0000-0000-0a15-0000000000f2', '00000000-0000-0000-0a15-000000000001', '00000000-0000-0000-0a15-0000000000e1', 10, 'cut', 'available', now() - interval '9 days'),
  ('00000000-0000-0000-0a15-0000000000f3', '00000000-0000-0000-0a15-000000000001', '00000000-0000-0000-0a15-0000000000e1', 100, 'full', 'available', now() - interval '20 days'),
  ('00000000-0000-0000-0a15-0000000000f4', '00000000-0000-0000-0a15-000000000002', '00000000-0000-0000-0a15-0000000000e1', 2.977, 'full', 'available', now() - interval '20 days');
insert into public.inventory_batches (product_id, initial_qty, remaining_qty, unit_cost) values
  ('00000000-0000-0000-0a15-000000000001', 120, 120, 2), ('00000000-0000-0000-0a15-000000000002', 2.977, 2.977, 10);
insert into public.sales (id, doc_no, customer_id, status, total_amount) values
  ('00000000-0000-0000-0a15-0000000000a1', 'PCG-S1', '00000000-0000-0000-0a15-0000000000c1', 'posted', 1);
insert into public.sale_items (id, sale_id, product_id, warehouse_id, quantity, unit, unit_price, total_price, polywood_sale_mode, polywood_length_m, polywood_width_m, cut_piece_id)
select ('00000000-0000-0000-0a15-0000000001' || lpad(n::text, 2, '0'))::uuid, '00000000-0000-0000-0a15-0000000000a1',
       ('00000000-0000-0000-0a15-00000000000' || case when n > 4 then 2 else 1 end)::uuid,
       '00000000-0000-0000-0a15-0000000000e1', 2, 'Metr', 1, 2, 'linear_m', 2, case when n > 4 then 1 end,
       case when n = 2 then '00000000-0000-0000-0a15-0000000000f3'::uuid end
from generate_series(1, 6) n;

do $$
declare
  p constant uuid := '00000000-0000-0000-0a15-000000000001';
  a constant uuid := '00000000-0000-0000-0a15-000000000002';
  nail constant uuid := '00000000-0000-0000-0a15-000000000003';
  w constant uuid := '00000000-0000-0000-0a15-0000000000e1';
  i constant text := '00000000-0000-0000-0a15-0000000001';
  f constant text := '00000000-0000-0000-0a15-0000000000f';
  q constant text := 'select string_agg(trim_scale(length_m)::text, '','' order by length_m desc, created_at) from polywood_pieces where product_id = $1 and status = ''available''';
  have text;
  n numeric;
  doc uuid;
begin
  -- 1. The older of the two 10 m pieces is cut.
  perform process_mixed_dimensional_sale(p, w, 'dimensional', 'linear_m', 3, 1, (i || '01')::uuid);
  if (select length_m from polywood_pieces where id = (f || '2')::uuid) <> 7 then raise exception '1a'; end if;
  -- The picked one: the 100 m roll, though the off-cuts would do.
  perform process_mixed_dimensional_sale(p, w, 'dimensional', 'linear_m', 3, 1, (i || '02')::uuid);
  if (select status from polywood_pieces where id = (f || '3')::uuid) <> 'consumed' then raise exception '1b'; end if;
  if (select created_at from polywood_pieces where product_id = p and length_m = 97) > now() - interval '19 days' then raise exception '1c'; end if;
  perform rollback_mixed_dimensional_sale((i || '02')::uuid);
  perform rollback_mixed_dimensional_sale((i || '01')::uuid);

  -- 2. 9.7 of a 10 m piece leaves 0.3 m: scrap of 0.6.
  perform process_mixed_dimensional_sale(p, w, 'dimensional', 'linear_m', 9.7, 1, (i || '03')::uuid);
  execute q into have using p;
  if have <> '100,10' then raise exception '2a: %', have; end if;
  select id into doc from inventory_writeoffs where sale_item_id = (i || '03')::uuid;
  if (select total_cost from inventory_writeoffs where id = doc) is distinct from 0.60 then raise exception '2b: %', (select total_cost from inventory_writeoffs where id = doc); end if;
  select sum(l.debit) - sum(l.credit) into n from journal_entries e join journal_entry_lines l on l.journal_entry_id = e.id where e.document_id = doc;
  if n is distinct from 0 then raise exception '2c: %', n; end if;
  begin
    perform update_inventory_writeoff(doc, '{}'::jsonb);
    raise exception '2d';
  exception when others then
    if sqlerrm not like 'writeoff_of_sale%' and sqlerrm not like '%icazəniz yoxdur%' then raise; end if;
  end;
  select sum(remaining_qty) into n from inventory_batches where product_id = p;
  if n <> 104 then -- 120 - 3 - 3 (lines 1 and 2, sold) - 9.7 - 0.3 scrap
    raise exception '2e: %', n; end if;
  perform rollback_mixed_dimensional_sale((i || '03')::uuid);
  if exists (select 1 from inventory_writeoffs where id = doc) then raise exception '2f'; end if;
  if (select count(*) from journal_entries where document_id = doc and reversal_of is null and reversed_by is null) <> 0 then raise exception '2g'; end if;
  execute q into have using p;
  if have <> '100,10,10' then raise exception '2h: %', have; end if;

  -- 3. 1 x 1 of 2.44 x 1.22: 1.44 x 1.22 comes back, 1 x 0.22 is scrap (under 0.3).
  if (select side_w from polywood_pieces where id = (f || '4')::uuid) <> 1.22 then raise exception '3a'; end if;
  if (select full_sheet_length_m from products where id = a) <> 2.977 then raise exception '3b'; end if;
  perform process_mixed_dimensional_sale(a, w, 'dimensional', 'linear_m', 1, 1, (i || '05')::uuid);
  select side_l || 'x' || side_w || '=' || length_m into have from polywood_pieces where product_id = a and status = 'available';
  if have <> '1.44x1.22=1.757' then raise exception '3c: %', have; end if;
  select (value->>'used_length')::numeric + (value->>'waste_length')::numeric + 1.757 into n
  from sale_items, jsonb_array_elements(polywood_cut_details->'steps') where id = (i || '05')::uuid;
  if n <> 2.977 then raise exception '3d: %', n; end if;
  perform rollback_mixed_dimensional_sale((i || '05')::uuid);
  execute q into have using a;
  if have <> '2.977' or exists (select 1 from inventory_writeoffs where sale_item_id = (i || '05')::uuid) then raise exception '3e: %', have; end if;
  -- Its off-cut sold since: only the sold rectangle comes back.
  update sale_items set polywood_width_m = 1.22 where id = (i || '05')::uuid;
  perform process_mixed_dimensional_sale(a, w, 'dimensional', 'linear_m', 1, 1, (i || '05')::uuid);
  update sale_items set polywood_width_m = 1.22 where id = (i || '06')::uuid;
  perform process_mixed_dimensional_sale(a, w, 'dimensional', 'linear_m', 1.44, 1, (i || '06')::uuid);
  perform rollback_mixed_dimensional_sale((i || '05')::uuid);
  execute q into have using a;
  if have <> '1.22' then raise exception '3f: %', have; end if;
  begin
    perform process_mixed_dimensional_sale(a, w, 'dimensional', 'linear_m', 3, 1, (i || '05')::uuid);
    raise exception '3g';
  exception when others then
    if sqlerrm not like 'Insufficient material%' then raise; end if;
  end;

  -- 4. A piece written off by hand.
  insert into inventory_writeoffs (id, document_number, warehouse_id, checker_name, items)
  values ('00000000-0000-0000-0a15-0000000000d1', 'PCG-D1', w, 'x', jsonb_build_array(jsonb_build_object('id', 'l1', 'product_id', p, 'quantity', 1, 'piece_ids', jsonb_build_array(f || '1'))));
  perform _inventory_writeoff_apply('00000000-0000-0000-0a15-0000000000d1', 'PCG-D1', w, (select items from inventory_writeoffs where id = '00000000-0000-0000-0a15-0000000000d1'));
  if (select total_cost || '/' || trim_scale((items->0->>'quantity')::numeric) || '/' || (items->0->>'cost')::numeric from inventory_writeoffs where id = '00000000-0000-0000-0a15-0000000000d1') <> '20.00/10/20.00' then
    raise exception '4a: %', (select items from inventory_writeoffs where id = '00000000-0000-0000-0a15-0000000000d1');
  end if;
  if (select stock from products where id = p) <> 110 then raise exception '4b'; end if;
  begin
    perform _inventory_writeoff_apply('00000000-0000-0000-0a15-0000000000d1', 'PCG-D1', w, (select items from inventory_writeoffs where id = '00000000-0000-0000-0a15-0000000000d1'));
    raise exception '4c';
  exception when others then
    if sqlerrm not like 'pieces_gone%' then raise; end if;
  end;
  perform _writeoff_pieces_back('00000000-0000-0000-0a15-0000000000d1');
  if (select stock from products where id = p) <> 120 or (select status from polywood_pieces where id = (f || '1')::uuid) <> 'available' then raise exception '4d'; end if;

  -- 5.
  begin
    update products set cut_mode = 'area', base_width = 1 where id = p;
    raise exception '5';
  exception when others then
    if sqlerrm not like 'cut_mode_has_pieces%' then raise; end if;
  end;
  update products set cut_unit_name = 'Rulon' where id = p;

  -- 6. 1 piece is about 0.0083 kg: 500 weigh 4.17 kg, 4.1 on the scales.
  insert into product_units (product_id, unit, factor, is_approx) values (nail, 'Ədəd', 0.008333, true), (nail, 'Qutu', 5, false);
  if _line_stock_actual(nail, 'Ədəd', 500, 'sale', null) <> 4.17 or _line_stock_actual(nail, 'Ədəd', 500, 'sale', '4.1') <> 4.10
     or _line_stock_actual(nail, 'Qutu', 2, 'sale', '9') <> 10 then
    raise exception '6';
  end if;

  -- 7. A piece moved to another warehouse moves its stock with it.
  insert into warehouses (id, code, name) values ('00000000-0000-0000-0a15-0000000000e7', 'PCG-E7', 'PCG other') on conflict (id) do nothing;
  update polywood_pieces set warehouse_id = '00000000-0000-0000-0a15-0000000000e7' where id = (f || '1')::uuid;
  if (select current_stock from warehouse_stocks where product_id = p and warehouse_id = '00000000-0000-0000-0a15-0000000000e7')
       is distinct from (select length_m from polywood_pieces where id = (f || '1')::uuid)
     or (select sum(current_stock) from warehouse_stocks where product_id = p) <> (select stock from products where id = p) then
    raise exception '7';
  end if;
end $$;

rollback;
select 'pieces_general: ALL CHECKS PASSED';
