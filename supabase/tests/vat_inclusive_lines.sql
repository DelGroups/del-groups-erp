-- Checks supabase/migrations/20261231160000_vat_inclusive_lines.sql (VAT-INCL-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Prices entered with VAT: the saved lines are net, the total is exactly the entered one, VAT is the rest;
-- the ledger balances and the purchase FIFO layers are net once, not twice; the old header keys still work.

begin;

set local client_min_messages = warning;
\ir ../migrations/20261231160000_vat_inclusive_lines.sql
\ir ../migrations/20261231160000_vat_inclusive_lines.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0a76-00000000000a', 'vati1-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0a76-00000000000b', 'vati1-s@example.test', '{"full_name": "Səbinə Satıcı"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0a76-0000000000f1', 'VATI1 seller', '{"can_create_invoice": true, "can_view_sales": true}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0a76-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0a76-0000000000f1', is_active = true
where id = '00000000-0000-0000-0a76-00000000000b';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0a76-0000000000e1', 'VATI1-W', 'VATI1 anbar', false, now()) on conflict (id) do nothing;
insert into public.customers (id, full_name, entity_type, voen) values
  ('00000000-0000-0000-0a76-0000000000c1', 'VATI1 şəxs', 'physical', null),
  ('00000000-0000-0000-0a76-0000000000c2', 'VATI1 MMC', 'legal', '1700000006')
on conflict (id) do nothing;
insert into public.suppliers (id, full_name, entity_type) values
  ('00000000-0000-0000-0a76-0000000000d1', 'VATI1 supplier', 'legal') on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0a76-000000000001', 'VATI1-S', 'VATI1 sold', 0, 5, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0a76-000000000002', 'VATI1-P', 'VATI1 bought', 0, 0, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0a76-000000000003', 'VATI1-Q', 'VATI1 bought 2', 0, 0, false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
select public.adjust_warehouse_stock('00000000-0000-0000-0a76-000000000001', '00000000-0000-0000-0a76-0000000000e1', 100);
select public.create_inventory_batch('00000000-0000-0000-0a76-000000000001', gen_random_uuid(), 'test_in', 5, 100);
insert into public.contracts (id, contract_number, party_id, party_name, type, title, status) values
  ('00000000-0000-0000-0a76-0000000000b1', 'VATI1-MQ', '00000000-0000-0000-0a76-0000000000c2', 'VATI1 MMC', 'sale', 'VATI1-MQ', 'active')
on conflict (id) do nothing;

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
select pg_temp.as_user('00000000-0000-0000-0a76-00000000000a');

-- A sales line of qty × price; p_rate is what an old form might send (the invoice rate replaces it).
create or replace function pg_temp.sline(p_qty numeric, p_price numeric, p_rate numeric default 0)
returns jsonb language sql as $$
  select jsonb_build_object('product_id', '00000000-0000-0000-0a76-000000000001', 'product_name', 'VATI1', 'quantity', p_qty,
    'unit_price', p_price, 'discount_percent', 0, 'vat_rate', p_rate, 'line_total', p_qty * p_price, 'total', p_qty * p_price,
    'warehouse_id', '00000000-0000-0000-0a76-0000000000e1')
$$;
create or replace function pg_temp.sale(p_sale uuid, p_customer uuid, p_items jsonb, p_extra jsonb default '{}'::jsonb)
returns uuid language sql as $$
  select (public.save_sales_invoice_draft(jsonb_build_object(
    'sale_id', p_sale,
    'header', jsonb_build_object('customer_id', p_customer, 'doc_date', public.document_today()::text,
      'subtotal', 1, 'vat_total', 1, 'total_amount', 1, 'paid_amount', 0, 'remaining_balance', 1) || p_extra,
    'items', p_items, 'payments', '[]'::jsonb)) ->> 'sale_id')::uuid
$$;
-- 'total / vat / net / mode / rate / reason' of a sale, and its line rates.
create or replace function pg_temp.shead(p uuid) returns text language sql as $$
  select trim_scale(total_amount) || ' / ' || trim_scale(vat_total) || ' / ' || trim_scale(subtotal_amount) || ' / ' || vat_mode
         || ' / ' || trim_scale(vat_rate) || ' / ' || coalesce(vat_override_reason, '-')
  from public.sales where id = p
$$;
create or replace function pg_temp.srates(p uuid) returns text language sql as $$
  select string_agg(distinct trim_scale(vat_rate)::text, ',') from public.sale_items where sale_id = p
$$;
create or replace function pg_temp.pline(p_qty numeric, p_price numeric, p_rate numeric default 0)
returns jsonb language sql as $$
  select jsonb_build_object('product_id', '00000000-0000-0000-0a76-000000000002', 'product_name', 'VATI1', 'quantity', p_qty,
    'unit_price', p_price, 'total', p_qty * p_price, 'vat_rate', p_rate)
$$;
create or replace function pg_temp.purchase(p_no text, p_items jsonb, p_extra jsonb default '{}'::jsonb)
returns uuid language sql as $$
  select (public.save_purchase_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0a76-0000000000d1', 'doc_date', public.document_today()::text,
      'warehouse_id', '00000000-0000-0000-0a76-0000000000e1', 'invoice_number', p_no, 'total_amount', 999, 'paid_amount', 0,
      'debt_amount', 999, 'is_official', false, 'vat_mode', 'none', 'vat_amount', 0) || p_extra,
    'items', p_items, 'payments', '[]'::jsonb)) ->> 'purchase_id')::uuid
$$;
create or replace function pg_temp.phead(p uuid) returns text language sql as $$
  select trim_scale(total_amount) || ' / ' || trim_scale(vat_amount) || ' / ' || trim_scale(coalesce(subtotal_amount, 0)) || ' / '
         || vat_mode || ' / ' || trim_scale(vat_rate) || ' / ' || coalesce(vat_override_reason, '-')
  from public.purchases where id = p
$$;
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return split_part(sqlerrm, ':', 1);
end $$;


insert into public.company_settings (company_name, vat_unified_enabled, vat_gl_enabled) values ('VATI1 test', true, true);

-- Balance of an account on a document's journals.
create or replace function pg_temp.acc(p_doc uuid, p_code text) returns numeric language sql as $$
  select coalesce(sum(l.credit - l.debit), 0) from public.journal_entries e
  join public.journal_entry_lines l on l.journal_entry_id = e.id
  join public.chart_of_accounts c on c.id = l.coa_id where e.document_id = p_doc and c.code = p_code
$$;

-- 1. Sales.
do $$
declare v uuid;
  c1 constant uuid := '00000000-0000-0000-0a76-0000000000c1';
  ex jsonb := jsonb_build_array(pg_temp.sline(2, 50), pg_temp.sline(1, 200), pg_temp.sline(3, 8.4746));
  inc constant jsonb := '{"vat_rate": 18, "prices_include_vat": false, "vat_inclusive": {"total": 384, "lines": []}}';
begin
  -- Del's example: 2 × 59, 1 × 236, 3 × 10 with VAT.
  v := pg_temp.sale(null, c1, ex, inc);
  if pg_temp.shead(v) <> '384 / 58.58 / 325.42 / exclusive / 18 / -' then raise exception 'FAIL example: %', pg_temp.shead(v); end if;
  if (select vat_inclusive ->> 'total' from public.sales where id = v) <> '384' then raise exception 'FAIL not remembered'; end if;

  -- 1000 × 10 with VAT: 8.4746 is kept, 8474.60 + 1525.40 = 10000.
  v := pg_temp.sale(null, c1, jsonb_build_array(pg_temp.sline(1000, 8.4746)), jsonb_set(inc, '{vat_inclusive,total}', '10000'));
  if pg_temp.shead(v) <> '10000 / 1525.4 / 8474.6 / exclusive / 18 / -' then raise exception 'FAIL 1000 x 10: %', pg_temp.shead(v); end if;
  if (select unit_price from public.sale_items where sale_id = v) <> 8.4746 then raise exception 'FAIL the price lost its decimals'; end if;
  -- Net lines count in cents: 3 × (3 × 8.4746 = 25.42) = 76.26, not 76.27.
  v := pg_temp.sale(null, c1, jsonb_build_array(pg_temp.sline(3, 8.4746), pg_temp.sline(3, 8.4746), pg_temp.sline(3, 8.4746)), jsonb_set(inc, '{vat_inclusive,total}', '90'));
  if pg_temp.shead(v) <> '90 / 13.74 / 76.26 / exclusive / 18 / -' then raise exception 'FAIL cents: %', pg_temp.shead(v); end if;
  v := pg_temp.sale(null, c1, ex, inc);

  -- Saved again by a caller that says nothing about prices: kept. With the old key only: cleared, VAT on top.
  v := pg_temp.sale(v, c1, ex, '{"vat_rate": 18}');
  if pg_temp.shead(v) <> '384 / 58.58 / 325.42 / exclusive / 18 / -' then raise exception 'FAIL kept: %', pg_temp.shead(v); end if;
  v := pg_temp.sale(v, c1, ex, '{"vat_rate": 18, "prices_include_vat": false}');
  if pg_temp.shead(v) <> '384 / 58.58 / 325.42 / exclusive / 18 / -' then raise exception 'FAIL cleared: %', pg_temp.shead(v); end if;
  if (select vat_inclusive from public.sales where id = v) is not null then raise exception 'FAIL still remembered'; end if;
  -- An old browser tab: gross lines and "inclusive", as before.
  v := pg_temp.sale(v, c1, jsonb_build_array(pg_temp.sline(1, 63)), '{"vat_rate": 18, "prices_include_vat": true}');
  if pg_temp.shead(v) <> '63 / 9.61 / 53.39 / inclusive / 18 / -' then raise exception 'FAIL old inclusive: %', pg_temp.shead(v); end if;

  -- A total that rounding cannot explain is not believed; nor any VAT at 0 %.
  v := pg_temp.sale(null, c1, ex, jsonb_set(inc, '{vat_inclusive,total}', '300'));
  if pg_temp.shead(v) <> '384 / 58.58 / 325.42 / exclusive / 18 / -' then raise exception 'FAIL 300 believed: %', pg_temp.shead(v); end if;
  v := pg_temp.sale(null, c1, ex, jsonb_set(inc, '{vat_inclusive,total}', '390'));
  if pg_temp.shead(v) <> '384 / 58.58 / 325.42 / exclusive / 18 / -' then raise exception 'FAIL 390 believed: %', pg_temp.shead(v); end if;
  v := pg_temp.sale(null, c1, jsonb_build_array(pg_temp.sline(1, 20)),
         '{"vat_rate": 0, "vat_override_reason": "İxrac", "prices_include_vat": false, "vat_inclusive": {"total": 20.01, "lines": []}}');
  if pg_temp.shead(v) <> '20 / 0 / 20 / none / 0 / İxrac' then raise exception 'FAIL 0 %%: %', pg_temp.shead(v); end if;

  -- Paid delivery 20 (with VAT inside): total 404, VAT 58.58 + 3.05.
  v := pg_temp.sale(null, c1, ex, jsonb_set(inc, '{vat_inclusive,total}', '404') || '{"delivery_type": "paid", "delivery_fee": 20}');
  if pg_temp.shead(v) <> '404 / 61.63 / 342.37 / exclusive / 18 / -' then raise exception 'FAIL delivery: %', pg_temp.shead(v); end if;

  -- 10 % off the whole invoice: net 325.42 − 32.54, total 384 − 38.40.
  v := pg_temp.sale(null, c1, ex, jsonb_set(inc, '{vat_inclusive,total}', '345.6') || '{"discount_total": 32.54}');
  if pg_temp.shead(v) <> '345.6 / 52.72 / 292.88 / exclusive / 18 / -' then raise exception 'FAIL discount: %', pg_temp.shead(v); end if;

  -- Posted: 521.01 gets exactly the rest, every journal balances.
  v := pg_temp.sale(null, c1, ex, inc);
  perform public.post_sales_invoice_draft(v);
  if pg_temp.acc(v, '521.01') <> 58.58 then raise exception 'FAIL 521.01: %', pg_temp.acc(v, '521.01'); end if;
  if pg_temp.shead(v) <> '384 / 58.58 / 325.42 / exclusive / 18 / -' then raise exception 'FAIL after posting: %', pg_temp.shead(v); end if;
  if exists (select 1 from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
             where e.document_id = v group by e.id having sum(l.debit) <> sum(l.credit)) then raise exception 'FAIL unbalanced sale'; end if;
end $$;

-- 2. Purchases: net lines, VAT the rest, FIFO layers at the net price (not netted again).
do $$
declare v uuid;
  lines jsonb := jsonb_build_array(pg_temp.pline(3, 8.4746), pg_temp.pline(1, 200) || '{"product_id": "00000000-0000-0000-0a76-000000000003"}');
  inc constant jsonb := '{"vat_rate": 18, "vat_mode": "exclusive", "prices_include_vat": false, "vat_inclusive": {"total": 266, "lines": []}}';
begin
  v := pg_temp.purchase('VATI1-P1', lines, inc);
  if pg_temp.phead(v) <> '266 / 40.58 / 225.42 / exclusive / 18 / -' then raise exception 'FAIL purchase: %', pg_temp.phead(v); end if;
  perform public.post_purchase_invoice_draft(v);
  if pg_temp.phead(v) <> '266 / 40.58 / 225.42 / exclusive / 18 / -' then raise exception 'FAIL posted purchase: %', pg_temp.phead(v); end if;
  if (select string_agg(trim_scale(unit_cost)::text, ',' order by unit_cost) from public.inventory_batches
      where document_type = 'purchase' and document_id = v) <> '8.4746,200' then raise exception 'FAIL FIFO layers not net once'; end if;
  if exists (select 1 from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
             where e.document_id = v group by e.id having sum(l.debit) <> sum(l.credit)) then raise exception 'FAIL unbalanced purchase'; end if;

  -- A total out of reach, and the old key, as before.
  v := pg_temp.purchase('VATI1-P2', lines, jsonb_set(inc, '{vat_inclusive,total}', '999'));
  if pg_temp.phead(v) <> '266 / 40.58 / 225.42 / exclusive / 18 / -' then raise exception 'FAIL purchase 999: %', pg_temp.phead(v); end if;
  v := pg_temp.purchase('VATI1-P3', jsonb_build_array(pg_temp.pline(1, 118)), '{"vat_rate": 18, "prices_include_vat": true}');
  if pg_temp.phead(v) <> '118 / 18 / 100 / inclusive / 18 / -' then raise exception 'FAIL old inclusive purchase: %', pg_temp.phead(v); end if;
end $$;

-- 3. The functions stay closed to signed-in users.
do $$
begin
  if has_function_privilege('authenticated', 'public._vat_unified_sale_apply(uuid,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public._vat_unified_purchase_apply(uuid,jsonb,jsonb)', 'execute') then
    raise exception 'FAIL apply functions are open';
  end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
