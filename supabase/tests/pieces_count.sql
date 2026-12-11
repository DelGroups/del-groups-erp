-- Checks supabase/migrations/20270107100000_pieces_count.sql (PIECES-COUNT): a stock count of a product cut by area
-- (glass, sheet metal) is in m², its book pieces carry their sides, the sides typed ("2x0.5") are saved with the
-- count, and posting matches pieces by their sides and gives a surplus piece the counted sides. A length product's
-- count is as before. One transaction, rolled back; the last line prints ALL CHECKS PASSED.

begin;
set local client_min_messages = warning;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c0c-00000000000a', 'pc-a@example.test', '{"full_name": "Piece Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where lower(name) = 'admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c0c-00000000000a';

insert into public.warehouses (id, code, name, is_default) values
  ('00000000-0000-0000-0c0c-0000000000e1', 'PC-W1', 'PC glass', false);
-- Glass sold by area: a whole sheet is 2 × 1.5 = 3 m². A hose sold by length: a whole coil is 25 m.
insert into public.products (id, code, name, unit, stock, buy_price, inventory_mode, is_dimensional, cut_mode, base_length, base_width)
values ('00000000-0000-0000-0c0c-000000000001', 'PC-GL', 'PC glass 4mm', 'Kvadrat Metr', 0, 10, 'polywood', true, 'area', 2, 1.5);
insert into public.products (id, code, name, unit, stock, buy_price, inventory_mode, is_dimensional, cut_mode, base_length)
values ('00000000-0000-0000-0c0c-000000000002', 'PC-HS', 'PC hose', 'Metr', 0, 2, 'polywood', true, 'length', 25);
insert into public.polywood_pieces (product_id, warehouse_id, length_m, side_l, side_w, piece_type, status) values
  ('00000000-0000-0000-0c0c-000000000001', '00000000-0000-0000-0c0c-0000000000e1', 3, 2, 1.5, 'full', 'available'),
  ('00000000-0000-0000-0c0c-000000000001', '00000000-0000-0000-0c0c-0000000000e1', 1, 2, 0.5, 'cut', 'available'),
  ('00000000-0000-0000-0c0c-000000000001', '00000000-0000-0000-0c0c-0000000000e1', 1, 1, 1, 'cut', 'available'),
  ('00000000-0000-0000-0c0c-000000000002', '00000000-0000-0000-0c0c-0000000000e1', 25, null, null, 'full', 'available'),
  ('00000000-0000-0000-0c0c-000000000002', '00000000-0000-0000-0c0c-0000000000e1', 7.5, null, null, 'cut', 'available');

do $$
declare
  a uuid := '00000000-0000-0000-0c0c-00000000000a';
  w uuid := '00000000-0000-0000-0c0c-0000000000e1';
  glass uuid := '00000000-0000-0000-0c0c-000000000001';
  hose uuid := '00000000-0000-0000-0c0c-000000000002';
  v_id uuid;
  v_line public.inventory_count_items;
  v_hose public.inventory_count_items;
  v_got text;
begin
  insert into public.inventory_counts (document_number, warehouse_id, warehouse_name, status)
  values ('PC-T-1', w, 'PC glass', 'in_progress') returning id into v_id;
  perform public.inventory_count_add_product(v_id, glass);
  perform public.inventory_count_add_product(v_id, hose);
  select * into v_line from public.inventory_count_items where count_id = v_id and product_id = glass;
  select * into v_hose from public.inventory_count_items where count_id = v_id and product_id = hose;

  -- The book: in m², the cut pieces with their sides, in one order.
  if v_line.unit <> 'm²' or not v_line.is_metric then raise exception 'FAIL glass line unit %', v_line.unit; end if;
  if v_line.expected_cut_pieces <> '[1, 1]'::jsonb or v_line.expected_cut_sides <> '[[2, 0.5], [1, 1]]'::jsonb then
    raise exception 'FAIL glass book pieces % %', v_line.expected_cut_pieces, v_line.expected_cut_sides;
  end if;
  if v_hose.unit <> 'Metr' or v_hose.expected_cut_sides is not null then raise exception 'FAIL hose line %', v_hose.unit; end if;

  -- Counted: the whole sheet, the 2 × 0.5 piece (typed the other way round) and a 1.2 × 0.5 one; the 1 × 1 is gone.
  perform public.save_count_progress(v_id, jsonb_build_array(
    jsonb_build_object('line_id', v_line.id, 'kind', 'pieces', 'full_sheets', 1, 'cut_pieces', jsonb_build_array(1, 0.6),
                       'cut_sides', jsonb_build_array(jsonb_build_array(0.5, 2), jsonb_build_array(1.2, 0.5))),
    -- The hose as before: no sides.
    jsonb_build_object('line_id', v_hose.id, 'kind', 'pieces', 'full_sheets', 1, 'cut_pieces', jsonb_build_array(7.5, 3))
  ), a);
  select * into v_line from public.inventory_count_items where id = v_line.id;
  if v_line.actual_qty <> 4.6 or v_line.actual_cut_sides <> '[[0.5, 2], [1.2, 0.5]]'::jsonb then
    raise exception 'FAIL saved glass count % %', v_line.actual_qty, v_line.actual_cut_sides;
  end if;
  if (select actual_qty from public.inventory_count_items where id = v_hose.id) <> 35.5 then raise exception 'FAIL saved hose count'; end if;

  perform public.inventory_count_submit(v_id);
  perform public.inventory_count_post(v_id, a);

  select string_agg(format('%s:%s×%s', trim_scale(length_m), trim_scale(side_l), trim_scale(side_w)), ' ' order by length_m desc, side_l desc) into v_got
  from public.polywood_pieces where product_id = glass and warehouse_id = w and status = 'available';
  if v_got <> '3:2×1.5 1:2×0.5 0.6:1.2×0.5' then raise exception 'FAIL glass pieces after the count: %', v_got; end if;
  if (select status from public.polywood_pieces where product_id = glass and side_l = 1 and side_w = 1) <> 'consumed' then
    raise exception 'FAIL the missing 1 × 1 piece is still there';
  end if;
  select string_agg(trim_scale(length_m)::text, ' ' order by length_m desc) into v_got
  from public.polywood_pieces where product_id = hose and warehouse_id = w and status = 'available';
  if v_got <> '25 7.5 3' then raise exception 'FAIL hose pieces after the count: %', v_got; end if;
end $$;

select 'ALL CHECKS PASSED' as result;
rollback;
