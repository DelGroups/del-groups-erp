-- Checks supabase/migrations/20270104100000_sheet_pieces.sql on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--   1. 2 m of a 4 m sheet: the sheet is used up, a 2 m off-cut comes in
--   2. 6 m of 4 m sheets: one whole sheet and 2 m of the off-cut
--   3. cancelling: an untouched off-cut goes back into its sheet; one sold since stays sold and only the
--      cancelled metres come back; metres of an off-cut sold since come back as a piece
--   4. the piece lengths of a purchase draft line have a column

begin;

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0a14-0000000000e1', 'SHP-W', 'SHP anbar', false, now()) on conflict (id) do nothing;
insert into public.customers (id, full_name) values ('00000000-0000-0000-0a14-0000000000c1', 'SHP müştəri') on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_dimensional, inventory_mode, full_sheet_length_m, base_length) values
  ('00000000-0000-0000-0a14-000000000001', 'SHP-1', 'SHP vərəq', 0, 40, false, true, 'polywood', 4, 4) on conflict (id) do nothing;
insert into public.polywood_pieces (product_id, warehouse_id, length_m, piece_type, status)
select '00000000-0000-0000-0a14-000000000001', '00000000-0000-0000-0a14-0000000000e1', 4, 'full', 'available' from generate_series(1, 4);
insert into public.inventory_batches (product_id, initial_qty, remaining_qty, unit_cost)
values ('00000000-0000-0000-0a14-000000000001', 16, 16, 10);
insert into public.sales (id, doc_no, customer_id, status, total_amount) values
  ('00000000-0000-0000-0a14-0000000000a1', 'SHP-S1', '00000000-0000-0000-0a14-0000000000c1', 'posted', 1);
insert into public.sale_items (id, sale_id, product_id, warehouse_id, quantity, unit, unit_price, total_price, polywood_sale_mode, polywood_length_m, sale_item_type)
select ('00000000-0000-0000-0a14-0000000001' || lpad(n::text, 2, '0'))::uuid, '00000000-0000-0000-0a14-0000000000a1', '00000000-0000-0000-0a14-000000000001',
       '00000000-0000-0000-0a14-0000000000e1', 2, 'Metr', 1, 2, 'linear_m', 2, 'dimensional'
from generate_series(1, 5) n;

do $$
declare
  p constant uuid := '00000000-0000-0000-0a14-000000000001';
  w constant uuid := '00000000-0000-0000-0a14-0000000000e1';
  i constant text := '00000000-0000-0000-0a14-0000000001';
  have text;
  procedure_text constant text := 'select string_agg(round(length_m, 2)::text, '','' order by length_m desc) from polywood_pieces where product_id = $1 and status = ''available''';
begin
  perform process_mixed_dimensional_sale(p, w, 'dimensional', 'linear_m', 2, 1, (i || '01')::uuid);
  execute procedure_text into have using p;
  if have <> '4.00,4.00,4.00,2.00' then raise exception '1: %', have; end if;

  -- Cancelled with its off-cut still there: the whole sheet again.
  perform rollback_mixed_dimensional_sale((i || '01')::uuid);
  execute procedure_text into have using p;
  if have <> '4.00,4.00,4.00,4.00' then raise exception '3a: %', have; end if;

  perform process_mixed_dimensional_sale(p, w, 'dimensional', 'linear_m', 6, 1, (i || '02')::uuid);
  execute procedure_text into have using p;
  if have <> '4.00,4.00,2.00' then raise exception '2: %', have; end if;

  -- The 2 m off-cut is sold too, then the 6 m line is cancelled: 6 m come back (4 + 2), not 8.
  perform process_mixed_dimensional_sale(p, w, 'dimensional', 'linear_m', 2, 1, (i || '03')::uuid);
  perform rollback_mixed_dimensional_sale((i || '02')::uuid);
  execute procedure_text into have using p;
  if have <> '4.00,4.00,4.00,2.00' then raise exception '3b: %', have; end if;

  -- 1.5 m of that 2 m piece, the last 0.5 m sold too, then the 1.5 m cancelled.
  perform process_mixed_dimensional_sale(p, w, 'dimensional', 'linear_m', 1.5, 1, (i || '04')::uuid);
  perform process_mixed_dimensional_sale(p, w, 'dimensional', 'linear_m', 0.5, 1, (i || '05')::uuid);
  perform rollback_mixed_dimensional_sale((i || '04')::uuid);
  execute procedure_text into have using p;
  if have <> '4.00,4.00,4.00,1.50' then raise exception '3c: %', have; end if;
  -- Everything cancelled: 16 m again.
  perform rollback_mixed_dimensional_sale((i || '05')::uuid);
  perform rollback_mixed_dimensional_sale((i || '03')::uuid);
  if (select sum(length_m) from polywood_pieces where product_id = p and status = 'available') <> 16 then
    raise exception '3d: %', (select sum(length_m) from polywood_pieces where product_id = p and status = 'available');
  end if;

  if not exists (select 1 from information_schema.columns where table_name = 'purchase_items' and column_name = 'piece_lengths') then
    raise exception '4';
  end if;
  if position('piece_lengths' in pg_get_functiondef('public.save_purchase_invoice_draft'::regproc)) = 0 then raise exception '4b'; end if;
end $$;

rollback;
select 'sheet_pieces: ALL CHECKS PASSED';
