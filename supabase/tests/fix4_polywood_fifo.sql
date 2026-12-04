-- Checks supabase/migrations/20261219100000_fix4_polywood_fifo.sql (FIX-4) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Polywood goods (stock in metres, FIFO layers per metre) keep GL inventory_goods (205.01) and the FIFO value
-- in step:
--   1. count  : a polywood count (pieces) with a surplus and a shortage, and a backdated polywood line counted
--               in metres, move the layers by the same value as the journal; unpost puts both back
--   2. sale   : a full_sheet line and a linear_m line consume their metres when cut and post COGS
--               Dt cogs / Kt inventory_goods; calling it again changes nothing; a draft gets nothing
--   3. cancel : cancelling the invoice gives the metres back to their layers and reverses the COGS

begin;

set local time zone 'UTC';

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0f04-00000000000a', 'fix4-a@example.test', '{"full_name": "Firuzə Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0f04-00000000000a';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0f04-0000000000e1', 'FIX4-W', 'FIX4 anbar', false, now()) on conflict (id) do nothing;
insert into public.customers (id, full_name) values
  ('00000000-0000-0000-0f04-0000000000c1', 'FIX4 müştəri') on conflict (id) do nothing;

-- Sheets of 4 m at 40 AZN a sheet = 10 AZN a metre. PS surplus, PT shortage, PB backdated count, PW sales.
insert into public.products (id, code, name, stock, buy_price, is_service, inventory_mode, full_sheet_length_m, base_length) values
  ('00000000-0000-0000-0f04-000000000001', 'FIX4-PS', 'FIX4 artıq',   0, 40, false, 'polywood', 4, 4),
  ('00000000-0000-0000-0f04-000000000002', 'FIX4-PT', 'FIX4 əskik',   0, 40, false, 'polywood', 4, 4),
  ('00000000-0000-0000-0f04-000000000003', 'FIX4-PB', 'FIX4 keçmiş',  0, 40, false, 'polywood', 4, 4),
  ('00000000-0000-0000-0f04-000000000004', 'FIX4-PW', 'FIX4 satış',   0, 40, false, 'polywood', 4, 4)
on conflict (id) do nothing;

-- Pieces (all full sheets) and one FIFO layer per product at 10 a metre for its metres, older first.
insert into public.polywood_pieces (product_id, warehouse_id, length_m, piece_type, status, created_at, updated_at)
select p, '00000000-0000-0000-0f04-0000000000e1', 4, 'full', 'available', now() - interval '3 days', now()
from (values ('00000000-0000-0000-0f04-000000000001'::uuid, 1), ('00000000-0000-0000-0f04-000000000002'::uuid, 2),
             ('00000000-0000-0000-0f04-000000000003'::uuid, 1), ('00000000-0000-0000-0f04-000000000004'::uuid, 3)) v(p, n),
     generate_series(1, n);
update public.products p
set stock = (select sum(length_m) from public.polywood_pieces pp where pp.product_id = p.id and pp.status = 'available')
where p.code like 'FIX4-%';
select public.create_inventory_batch(p.id, gen_random_uuid(), 'purchase', 10, p.stock) from public.products p where p.code like 'FIX4-%';
update public.inventory_batches set created_at = now() - interval '3 days'
where product_id in (select id from public.products where code like 'FIX4-%');

create or replace function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if p_ok is distinct from true then raise exception 'FAIL %', p_what; end if;
end;
$$;

-- Net of GL inventory_goods on journals of the given source ids.
create or replace function pg_temp.gl_goods(p_sources uuid[]) returns numeric language sql as $$
  select coalesce(sum(jl.debit - jl.credit), 0)
  from public.journal_entry_lines jl
  join public.journal_entries je on je.id = jl.journal_entry_id
  join public.chart_of_accounts c on c.id = jl.coa_id
  where c.code = public.gl_account_code_for_role('inventory_goods')
    and (je.source_id = any (p_sources) or je.document_id = any (p_sources));
$$;

-- Net of GL cogs on journals of the given source ids.
create or replace function pg_temp.gl_cogs(p_sources uuid[]) returns numeric language sql as $$
  select coalesce(sum(jl.debit - jl.credit), 0)
  from public.journal_entry_lines jl
  join public.journal_entries je on je.id = jl.journal_entry_id
  join public.chart_of_accounts c on c.id = jl.coa_id
  where c.code = public.gl_account_code_for_role('cogs')
    and (je.source_id = any (p_sources) or je.document_id = any (p_sources));
$$;

-- FIFO value of the FIX4 products: layers left minus metres taken with no layer behind them.
create or replace function pg_temp.fifo() returns numeric language sql as $$
  select coalesce((select sum(round(b.remaining_qty * b.unit_cost, 2)) from public.inventory_batches b
                   join public.products p on p.id = b.product_id where p.code like 'FIX4-%'), 0)
       - coalesce((select sum(c.cogs_amount) from public.inventory_batch_consumptions c
                   join public.products p on p.id = c.product_id where p.code like 'FIX4-%' and c.batch_id is null), 0);
$$;

create temp table f4 (k text primary key, id uuid, v numeric);
grant all on f4 to authenticated;
insert into f4 values ('fifo0', null, pg_temp.fifo());

select pg_temp.check(pg_temp.fifo() = 28 * 10, 'fixture FIFO value (28 m at 10)');

-- ── 1. Inventory counts ─────────────────────────────────────────────────────
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0f04-00000000000a","role":"authenticated"}', true);
do $$
declare
  w1 uuid := '00000000-0000-0000-0f04-0000000000e1';
  a  uuid := '00000000-0000-0000-0f04-00000000000a';
  ps uuid := '00000000-0000-0000-0f04-000000000001';
  pt uuid := '00000000-0000-0000-0f04-000000000002';
  pb uuid := '00000000-0000-0000-0f04-000000000003';
  v_id uuid;
  v_back uuid;
  v_fifo numeric := pg_temp.fifo();
begin
  -- Today's count in pieces: PS 1 sheet + a 2 m cut (+2 m), PT 1 sheet of 2 (-4 m).
  insert into public.inventory_counts (document_number, warehouse_id, warehouse_name, status)
  values ('FIX4-IC-1', w1, 'FIX4 anbar', 'draft') returning id into v_id;
  update public.inventory_counts set status = 'in_progress' where id = v_id;
  perform public.inventory_count_add_product(v_id, ps);
  perform public.inventory_count_add_product(v_id, pt);
  perform pg_temp.check((select bool_and(is_metric) from public.inventory_count_items where count_id = v_id), 'today''s polywood lines are counted in pieces');
  perform public.save_count_progress(v_id, (
    select jsonb_agg(case
      when i.product_id = ps then jsonb_build_object('line_id', i.id, 'kind', 'pieces', 'full_sheets', 1, 'cut_pieces', jsonb_build_array(2))
      else jsonb_build_object('line_id', i.id, 'kind', 'pieces', 'full_sheets', 1, 'cut_pieces', '[]'::jsonb)
    end) from public.inventory_count_items i where i.count_id = v_id));
  perform public.inventory_count_submit(v_id);
  perform public.inventory_count_post(v_id, a);

  perform pg_temp.check((select applied_qty from public.inventory_count_items where count_id = v_id and product_id = ps) = 2, 'PS surplus 2 m');
  perform pg_temp.check((select applied_value from public.inventory_count_items where count_id = v_id and product_id = ps) = 20, 'PS surplus value');
  perform pg_temp.check((select applied_qty from public.inventory_count_items where count_id = v_id and product_id = pt) = -4, 'PT shortage 4 m');
  perform pg_temp.check((select applied_value from public.inventory_count_items where count_id = v_id and product_id = pt) = -40, 'PT shortage at FIFO cost');
  -- The fix: a layer for the surplus, a consumption for the shortage.
  perform pg_temp.check((select sum(initial_qty) from public.inventory_batches where document_id = v_id and document_type = 'inventory_adjustment' and product_id = ps) = 2,
    'PS surplus layer created');
  perform pg_temp.check((select sum(quantity) from public.inventory_batch_consumptions where source_id = v_id and product_id = pt) = 4,
    'PT shortage consumed from the layers');
  perform pg_temp.check(pg_temp.gl_goods(array[v_id]) = -20, format('count journal on goods: %s', pg_temp.gl_goods(array[v_id])));
  perform pg_temp.check(pg_temp.fifo() - v_fifo = pg_temp.gl_goods(array[v_id]), format('count: FIFO moved %s, GL moved %s', pg_temp.fifo() - v_fifo, pg_temp.gl_goods(array[v_id])));

  -- Backdated count of PB counted in metres: 3 m of 4 (-1 m), the ELSIF v_polywood branch.
  insert into public.inventory_counts (document_number, count_date, warehouse_id, warehouse_name, status)
  values ('FIX4-IC-2', public.inventory_count_today() - 1, w1, 'FIX4 anbar', 'draft') returning id into v_back;
  update public.inventory_counts set status = 'in_progress' where id = v_back;
  perform public.inventory_count_add_product(v_back, pb);
  perform pg_temp.check(not (select is_metric from public.inventory_count_items where count_id = v_back), 'backdated polywood line is counted in metres');
  perform public.save_count_progress(v_back, jsonb_build_array(jsonb_build_object(
    'line_id', (select id from public.inventory_count_items where count_id = v_back), 'kind', 'qty', 'actual_qty', 3)));
  perform public.inventory_count_submit(v_back);
  perform public.inventory_count_post(v_back, a);
  perform pg_temp.check((select sum(quantity) from public.inventory_batch_consumptions where source_id = v_back and product_id = pb) = 1,
    'PB backdated shortage consumed');
  perform pg_temp.check(pg_temp.gl_goods(array[v_back]) = -10, 'backdated count journal');
  perform pg_temp.check(pg_temp.fifo() - v_fifo = pg_temp.gl_goods(array[v_id, v_back]), 'both counts: FIFO = GL');

  -- Unpost gives the shortages back and removes the surplus layer; the journals are reversed.
  perform public.inventory_count_unpost(v_back, 'test', a);
  perform public.inventory_count_unpost(v_id, 'test', a);
  perform pg_temp.check(not exists (select 1 from public.inventory_batches where document_id in (v_id, v_back)), 'unpost: surplus layer removed');
  perform pg_temp.check(not exists (select 1 from public.inventory_batch_consumptions where source_id in (v_id, v_back)), 'unpost: consumptions removed');
  perform pg_temp.check(pg_temp.fifo() = v_fifo, format('unpost: FIFO back to %s, is %s', v_fifo, pg_temp.fifo()));
  perform pg_temp.check(pg_temp.gl_goods(array[v_id, v_back]) = 0, 'unpost: GL back to 0');
end $$;

-- ── 2. Sales: COGS when the pieces are cut ──────────────────────────────────
create or replace function pg_temp.sale_payload(p_mode text, p_qty numeric, p_price numeric) returns jsonb language sql as $$
  select jsonb_build_object(
    'header', jsonb_build_object('customer_id', '00000000-0000-0000-0f04-0000000000c1', 'doc_date', public.document_today()::text,
      'total_amount', p_qty * p_price, 'subtotal', p_qty * p_price, 'paid_amount', 0, 'remaining_balance', p_qty * p_price),
    'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0f04-000000000004', 'product_name', 'FIX4 satış',
      'quantity', p_qty, 'unit_price', p_price, 'line_total', p_qty * p_price, 'total', p_qty * p_price,
      'polywood_sale_mode', p_mode, 'warehouse_id', '00000000-0000-0000-0f04-0000000000e1')),
    'payments', '[]'::jsonb);
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0f04-00000000000a","role":"authenticated"}', true);
do $$
declare
  w1 uuid := '00000000-0000-0000-0f04-0000000000e1';
  pw uuid := '00000000-0000-0000-0f04-000000000004';
  v_full uuid;
  v_lin uuid;
  v_draft uuid;
  v_item uuid;
  v_fifo numeric := pg_temp.fifo();
begin
  -- One full sheet at 100: 4 m at 10 = 40 COGS.
  v_full := (public.save_sales_invoice_draft(pg_temp.sale_payload('full_sheet', 1, 100)) ->> 'sale_id')::uuid;
  perform public.post_sales_invoice_draft(v_full);
  perform pg_temp.check(not exists (select 1 from public.inventory_batch_consumptions where sale_id = v_full), 'posting alone does not cost a polywood line');
  v_item := (select id from public.sale_items where sale_id = v_full);
  perform public.process_mixed_dimensional_sale(pw, w1, 'dimensional', 'full_sheet', 1, 1, v_item);
  perform pg_temp.check((select sum(quantity) from public.inventory_batch_consumptions where sale_item_id = v_item) = 4, 'full sheet: 4 m consumed');
  perform pg_temp.check((select cogs_amount from public.sale_items where id = v_item) = 40, 'full sheet: line COGS 40');
  perform pg_temp.check((select total_cogs from public.sales where id = v_full) = 40, 'full sheet: sale total_cogs 40');
  perform pg_temp.check((select cogs_journal_entry_id from public.sales where id = v_full) is not null, 'full sheet: COGS journal linked');
  perform pg_temp.check(pg_temp.gl_cogs(array[v_full]) = 40, format('full sheet: Dt cogs 40, is %s', pg_temp.gl_cogs(array[v_full])));
  perform pg_temp.check(pg_temp.gl_goods(array[v_full]) = -40, 'full sheet: Kt inventory_goods 40');
  perform pg_temp.check((select je.entry_date from public.journal_entries je where je.id = (select cogs_journal_entry_id from public.sales where id = v_full))
                        = (select doc_date from public.sales where id = v_full), 'full sheet: COGS on the invoice date');
  insert into f4 values ('full', v_full, null), ('full_item', v_item, null);

  -- 1.5 m (legacy linear_m line: the quantity is the metres) at 30: split from a sheet, 15 COGS.
  v_lin := (public.save_sales_invoice_draft(pg_temp.sale_payload('linear_m', 1.5, 30)) ->> 'sale_id')::uuid;
  perform public.post_sales_invoice_draft(v_lin);
  v_item := (select id from public.sale_items where sale_id = v_lin);
  perform public.process_mixed_dimensional_sale(pw, w1, 'dimensional', 'linear_m', 1.5, 1, v_item);
  perform pg_temp.check((select sum(quantity) from public.inventory_batch_consumptions where sale_item_id = v_item) = 1.5, 'linear_m: 1.5 m consumed');
  perform pg_temp.check(pg_temp.gl_cogs(array[v_lin]) = 15, 'linear_m: Dt cogs 15');
  perform pg_temp.check(pg_temp.fifo() - v_fifo = pg_temp.gl_goods(array[v_full, v_lin]), 'sales: FIFO = GL');
  perform pg_temp.check(pg_temp.fifo() - v_fifo = -55, 'sales: 55 out of the layers');

  -- A draft line is never costed.
  v_draft := (public.save_sales_invoice_draft(pg_temp.sale_payload('full_sheet', 1, 100)) ->> 'sale_id')::uuid;
  insert into f4 values ('draft_item', (select id from public.sale_items where sale_id = v_draft), null);
end $$;
reset role;

do $$
declare
  v_full uuid := (select id from f4 where k = 'full');
  v_item uuid := (select id from f4 where k = 'full_item');
  v_fifo numeric := pg_temp.fifo();
  v_journals int := (select count(*) from public.journal_entries where source_id = (select id from f4 where k = 'full'));
begin
  -- Again for the same line: nothing more.
  perform pg_temp.check(public._sale_polywood_line_cogs(v_item) = 40, 'repeat returns the line COGS');
  perform pg_temp.check(pg_temp.fifo() = v_fifo, 'repeat consumed nothing');
  perform pg_temp.check((select count(*) from public.journal_entries where source_id = v_full) = v_journals, 'repeat posted nothing');
  perform pg_temp.check((select total_cogs from public.sales where id = v_full) = 40, 'repeat kept total_cogs');
  perform pg_temp.check(public._sale_polywood_line_cogs((select id from f4 where k = 'draft_item')) = 0, 'draft line is not costed');
  -- Only the definer functions may call it.
  perform pg_temp.check(not has_function_privilege('authenticated', 'public._sale_polywood_line_cogs(uuid)', 'execute'), 'authenticated cannot call _sale_polywood_line_cogs');
  perform pg_temp.check(not has_function_privilege('authenticated', 'public._inventory_count_fifo(uuid,uuid,text,numeric,numeric)', 'execute'), 'authenticated cannot call _inventory_count_fifo');
end $$;

-- ── 3. Cancel gives the metres back and reverses the COGS ───────────────────
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0f04-00000000000a","role":"authenticated"}', true);
do $$
declare
  v_full uuid := (select id from f4 where k = 'full');
  v_fifo numeric := pg_temp.fifo();
begin
  perform public.cancel_sales_invoice_atomic(v_full, 'FIX4 test');
  perform pg_temp.check(not exists (select 1 from public.inventory_batch_consumptions where sale_id = v_full), 'cancel: consumptions removed');
  perform pg_temp.check(pg_temp.fifo() - v_fifo = 40, format('cancel: 40 back in the layers, is %s', pg_temp.fifo() - v_fifo));
  perform pg_temp.check(pg_temp.gl_cogs(array[v_full]) = 0, 'cancel: COGS reversed');
  perform pg_temp.check(pg_temp.gl_goods(array[v_full]) = 0, 'cancel: inventory_goods reversed');
  perform pg_temp.check(pg_temp.fifo() - (select v from f4 where k = 'fifo0') = pg_temp.gl_goods(array[(select id from f4 where k = 'full')]) - 15,
    'after all: FIFO moved by the same as the GL (only the 1.5 m sale is left)');
end $$;
reset role;

rollback;

select 'ALL CHECKS PASSED';
