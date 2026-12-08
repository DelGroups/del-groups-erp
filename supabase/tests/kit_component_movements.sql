-- Checks supabase/migrations/20261225100000_kit_component_movements.sql (KIT-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED.
-- Leaves test rows behind: run it on a throwaway database only.
--
-- A kit K (chair) = 1 × E (base) + 2 × R (seat). Selling, amending, re-dating and cancelling a kit sale moves
-- E and R in warehouse_stocks, in their FIFO layers AND in stock_movements, never K. Then: the fifo_mismatch
-- kind of stock_integrity_report() and the opening-balance conflict check.

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c17-00000000000a', 'kit-a@example.test', '{"full_name": "Kamil Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c17-00000000000a';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0c17-0000000000a1', 'KIT-A', 'KIT anbar', true, now())
on conflict (id) do nothing;
insert into public.customers (id, full_name) values ('00000000-0000-0000-0c17-0000000000c1', 'KIT customer') on conflict (id) do nothing;

insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0c17-000000000001', 'KIT-E', 'KIT base',     0, 10, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c17-000000000002', 'KIT-R', 'KIT seat',     0, 20, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c17-000000000003', 'KIT-K', 'KIT chair',    0, 0,  false, true,  'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c17-000000000004', 'KIT-X', 'KIT no layer', 0, 1,  false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c17-000000000005', 'KIT-N', 'KIT new',      0, 1,  false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
insert into public.product_bom (parent_product_id, component_product_id, quantity) values
  ('00000000-0000-0000-0c17-000000000003', '00000000-0000-0000-0c17-000000000001', 1),
  ('00000000-0000-0000-0c17-000000000003', '00000000-0000-0000-0c17-000000000002', 2);

-- E 10 and R 20, each with a FIFO layer of the same size; X has stock without a layer.
select public.adjust_warehouse_stock('00000000-0000-0000-0c17-000000000001', '00000000-0000-0000-0c17-0000000000a1', 10);
select public.adjust_warehouse_stock('00000000-0000-0000-0c17-000000000002', '00000000-0000-0000-0c17-0000000000a1', 20);
select public.adjust_warehouse_stock('00000000-0000-0000-0c17-000000000004', '00000000-0000-0000-0c17-0000000000a1', 5);
select public.create_inventory_batch('00000000-0000-0000-0c17-000000000001', gen_random_uuid(), 'purchase', 10, 10);
select public.create_inventory_batch('00000000-0000-0000-0c17-000000000002', gen_random_uuid(), 'purchase', 20, 20);
-- The layers were bought a month ago, so the sale can be moved back in time.
update public.inventory_batches set created_at = now() - interval '30 days'
where product_id in ('00000000-0000-0000-0c17-000000000001', '00000000-0000-0000-0c17-000000000002');

create or replace function pg_temp.qty(p uuid) returns numeric language sql as $$
  select public.stock_available(p, '00000000-0000-0000-0c17-0000000000a1'::uuid);
$$;
create or replace function pg_temp.fifo(p uuid) returns numeric language sql as $$
  select coalesce(sum(remaining_qty), 0) from public.inventory_batches where product_id = p;
$$;
-- Net movement of a product for a sale (in − out), and the number of kit movements.
create or replace function pg_temp.net(p uuid, s uuid) returns numeric language sql as $$
  select coalesce(sum(case when movement_type = 'in' then quantity else -quantity end), 0)
  from public.stock_movements where product_id = p and reference_id = s;
$$;
create or replace function pg_temp.kit_moves(s uuid) returns bigint language sql as $$
  select count(*) from public.stock_movements where product_id = '00000000-0000-0000-0c17-000000000003' and reference_id = s;
$$;
-- Stock, FIFO and movements agree for E and R (expected stock e / r, net movement of the sale).
create or replace function pg_temp.check(p_step text, s uuid, e numeric, r numeric) returns void language plpgsql as $$
declare
  ce uuid := '00000000-0000-0000-0c17-000000000001';
  cr uuid := '00000000-0000-0000-0c17-000000000002';
begin
  if pg_temp.qty(ce) <> e or pg_temp.qty(cr) <> r then
    raise exception 'FAIL % stock: E % (want %), R % (want %)', p_step, pg_temp.qty(ce), e, pg_temp.qty(cr), r;
  end if;
  if pg_temp.fifo(ce) <> e or pg_temp.fifo(cr) <> r then
    raise exception 'FAIL % FIFO: E %, R %', p_step, pg_temp.fifo(ce), pg_temp.fifo(cr);
  end if;
  if pg_temp.net(ce, s) <> e - 10 or pg_temp.net(cr, s) <> r - 20 then
    raise exception 'FAIL % movements: E % (want %), R % (want %)', p_step, pg_temp.net(ce, s), e - 10, pg_temp.net(cr, s), r - 20;
  end if;
  if pg_temp.kit_moves(s) <> 0 then
    raise exception 'FAIL % the kit itself got % movement(s)', p_step, pg_temp.kit_moves(s);
  end if;
  if (select products.stock from public.products where id = ce) <> e or (select products.stock from public.products where id = cr) <> r then
    raise exception 'FAIL % products.stock differs from the warehouse rows', p_step;
  end if;
end $$;
create or replace function pg_temp.codes(p jsonb, p_kind text) returns text[] language sql as $$
  select coalesce(array_agg(x->>'code' order by x->>'code'), '{}') from jsonb_array_elements(p->p_kind) x;
$$;
create or replace function pg_temp.payload(p_qty numeric, p_date date) returns jsonb language sql as $$
  select jsonb_build_object(
    'header', jsonb_build_object('customer_id', '00000000-0000-0000-0c17-0000000000c1', 'doc_date', p_date::text,
      'total_amount', p_qty * 50, 'subtotal', p_qty * 50, 'paid_amount', 0, 'remaining_balance', p_qty * 50),
    'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c17-000000000003', 'product_name', 'KIT chair',
      'quantity', p_qty, 'unit_price', 50, 'line_total', p_qty * 50, 'total', p_qty * 50, 'unit', 'Ədəd',
      'warehouse_id', '00000000-0000-0000-0c17-0000000000a1')),
    'payments', '[]'::jsonb);
$$;

create temp table kit_ids (k text primary key, id uuid);
grant all on kit_ids to authenticated;

set role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c17-00000000000a","role":"authenticated"}', false);

-- ── Post: 2 chairs = 2 bases + 4 seats ───────────────────────────────────────
do $$
declare
  v_sale uuid;
begin
  v_sale := (public.save_sales_invoice_draft(pg_temp.payload(2, public.document_today() - 3)) ->> 'sale_id')::uuid;
  insert into kit_ids values ('sale', v_sale);
  perform public.post_sales_invoice_draft(v_sale);
  perform pg_temp.check('post', v_sale, 8, 16);
  if (select count(*) from public.stock_movements where reference_id = v_sale and reference_type = 'sale') <> 2 then
    raise exception 'FAIL post: one sale movement per component expected';
  end if;
  if not exists (select 1 from public.stock_movements where reference_id = v_sale and product_id = '00000000-0000-0000-0c17-000000000002'
                   and movement_type = 'out' and quantity = 4 and description like '%KIT seat (KIT chair)%') then
    raise exception 'FAIL post: the seat movement does not name the component and the kit';
  end if;
end $$;

-- ── Date change: the movements move, the quantities stay ─────────────────────
do $$
declare
  v_sale uuid := (select id from kit_ids where k = 'sale');
  t date := public.document_today();
  p jsonb;
  v_ack text[];
begin
  p := public.preview_document_date_change('sale', v_sale, t - 5);
  if array_length(pg_temp.codes(p, 'blockers'), 1) > 0 then raise exception 'FAIL date change blocked: %', p; end if;
  v_ack := pg_temp.codes(p, 'warnings');
  perform public.apply_document_date_change('sale', v_sale, t - 5, 'Chair delivered earlier', '{}', v_ack);
  perform pg_temp.check('date change', v_sale, 8, 16);
  if exists (select 1 from public.stock_movements where reference_id = v_sale and (created_at at time zone 'Asia/Baku')::date <> t - 5) then
    raise exception 'FAIL date change: a component movement kept the old date';
  end if;
end $$;

-- ── Amend to 1 chair: the old lines come back as components, the new ones go out ──
do $$
declare
  v_sale uuid := (select id from kit_ids where k = 'sale');
begin
  perform public.amend_posted_sales_invoice(v_sale, pg_temp.payload(1, public.document_today() - 5), 'Customer kept one chair');
  perform pg_temp.check('amend', v_sale, 9, 18);
  if (select count(*) from public.stock_movements where reference_id = v_sale and reference_type = 'sale_void') <> 2 then
    raise exception 'FAIL amend: one reversal movement per component expected';
  end if;
end $$;

-- ── Cancel: everything back ──────────────────────────────────────────────────
do $$
declare
  v_sale uuid := (select id from kit_ids where k = 'sale');
begin
  perform public.cancel_sales_invoice_atomic(v_sale, 'test');
  perform pg_temp.check('cancel', v_sale, 10, 20);
end $$;

reset role;

-- ── The stock replay (_stock_events, server-only) nets the component movements to 0 ──
do $$
declare
  v_events numeric;
begin
  select coalesce(sum(e.qty), 0) into v_events
  from public._stock_events('00000000-0000-0000-0c17-000000000002', '00000000-0000-0000-0c17-0000000000a1') e;
  -- 4 out, 4 in, 2 out, 2 in for the sale above.
  if v_events <> 0 then raise exception 'FAIL _stock_events of the seat: %', v_events; end if;
end $$;

-- ── fifo_mismatch: X has 5 in stock and no FIFO layer; E and R agree ─────────
set role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c17-00000000000a","role":"authenticated"}', false);
do $$
declare
  r record;
begin
  select * into r from public.stock_integrity_report() s
  where s.issue = 'fifo_mismatch' and s.product_id = '00000000-0000-0000-0c17-000000000004';
  if not found or r.fixable or r.stock_before <> 5 or r.stock_after <> 0 then
    raise exception 'FAIL fifo_mismatch for the product without a layer: %', row_to_json(r);
  end if;
  if exists (select 1 from public.stock_integrity_report() s where s.issue = 'fifo_mismatch'
             and s.product_id in ('00000000-0000-0000-0c17-000000000001', '00000000-0000-0000-0c17-000000000002', '00000000-0000-0000-0c17-000000000003')) then
    raise exception 'FAIL fifo_mismatch for products that agree (or for the kit)';
  end if;
end $$;
reset role;

-- ── Opening balance on top of existing stock ─────────────────────────────────
insert into public.inventory_initial_balances (id, document_number, warehouse_id, status, entry_type) values
  ('00000000-0000-0000-0c17-0000000000f1', 'KIT-OB-1', '00000000-0000-0000-0c17-0000000000a1', 'draft', 'opening_balance'),
  ('00000000-0000-0000-0c17-0000000000f2', 'KIT-RC-1', '00000000-0000-0000-0c17-0000000000a1', 'draft', 'receipt');
insert into public.inventory_initial_balance_items (document_id, line_no, product_id, product_name, quantity, unit_cost, line_total) values
  ('00000000-0000-0000-0c17-0000000000f1', 1, '00000000-0000-0000-0c17-000000000005', 'KIT new',  3, 1, 3),
  ('00000000-0000-0000-0c17-0000000000f1', 2, '00000000-0000-0000-0c17-000000000001', 'KIT base', 5, 10, 50),
  ('00000000-0000-0000-0c17-0000000000f2', 1, '00000000-0000-0000-0c17-000000000001', 'KIT base', 5, 10, 50);
do $$
declare
  v_rows jsonb;
begin
  select jsonb_agg(to_jsonb(c)) into v_rows from public.inventory_initial_balance_conflicts('00000000-0000-0000-0c17-0000000000f1') c;
  if jsonb_array_length(coalesce(v_rows, '[]')) <> 1 or (v_rows->0->>'line_no')::int <> 2
     or (v_rows->0->>'current_stock')::numeric <> 10 or v_rows->0->>'product_name' <> 'KIT base' then
    raise exception 'FAIL opening balance conflicts: %', v_rows;
  end if;
  -- A stock receipt adds by design: no conflict.
  if exists (select 1 from public.inventory_initial_balance_conflicts('00000000-0000-0000-0c17-0000000000f2')) then
    raise exception 'FAIL a receipt reported as a conflict';
  end if;
  -- Server-only.
  if has_function_privilege('authenticated', 'public.inventory_initial_balance_conflicts(uuid)', 'execute') then
    raise exception 'FAIL inventory_initial_balance_conflicts is callable by authenticated';
  end if;
end $$;

select 'ALL CHECKS PASSED';
