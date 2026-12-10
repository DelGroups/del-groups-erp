-- Checks supabase/migrations/20261231200000_currency_documents.sql (CUR-4) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- A sale in USD and a purchase in EUR with "prices include VAT": the header, VAT, ledger and stock cost are
-- AZN at the document's rate, total_fc is the document's own total; AZN documents are as before.

begin;

set local client_min_messages = warning;
\ir ../migrations/20261231200000_currency_documents.sql
\ir ../migrations/20261231200000_currency_documents.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c04-00000000000a', 'cur4-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c04-00000000000a';
insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0c04-0000000000e1', 'CUR4-W', 'CUR4 anbar', false, now()) on conflict (id) do nothing;
insert into public.customers (id, full_name, entity_type) values
  ('00000000-0000-0000-0c04-0000000000c1', 'CUR4 şəxs', 'physical') on conflict (id) do nothing;
insert into public.suppliers (id, full_name, entity_type) values
  ('00000000-0000-0000-0c04-0000000000d1', 'CUR4 supplier', 'legal') on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0c04-000000000001', 'CUR4-S', 'CUR4 sold', 0, 5, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c04-000000000002', 'CUR4-P', 'CUR4 bought', 0, 0, false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
select public.adjust_warehouse_stock('00000000-0000-0000-0c04-000000000001', '00000000-0000-0000-0c04-0000000000e1', 100);
select public.create_inventory_batch('00000000-0000-0000-0c04-000000000001', gen_random_uuid(), 'test_in', 5, 100);
insert into public.company_settings (company_name, vat_unified_enabled, vat_gl_enabled) values ('CUR4 test', true, true);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c04-00000000000a","role":"authenticated"}', true);

create or replace function pg_temp.expect(p_name text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL %: got %, want %', p_name, p_got, p_want; end if;
end $$;
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return split_part(sqlerrm, ':', 1);
end $$;
create or replace function pg_temp.line(p_product text, p_qty numeric, p_price numeric, p_cur text, p_rate numeric) returns jsonb language sql as $$
  select jsonb_build_object('product_id', '00000000-0000-0000-0c04-00000000000' || p_product, 'product_name', 'CUR4', 'quantity', p_qty,
    'unit_price', p_price, 'line_total', round(p_qty * p_price, 2), 'total', round(p_qty * p_price, 2), 'discount_percent', 0, 'vat_rate', 18,
    'currency', p_cur, 'exchange_rate', p_rate, 'warehouse_id', '00000000-0000-0000-0c04-0000000000e1')
$$;
create or replace function pg_temp.sale(p_sale uuid, p_items jsonb, p_extra jsonb) returns uuid language sql as $$
  select (public.save_sales_invoice_draft(jsonb_build_object('sale_id', p_sale,
    'header', jsonb_build_object('customer_id', '00000000-0000-0000-0c04-0000000000c1', 'doc_date', public.document_today()::text,
      'subtotal', 1, 'vat_total', 1, 'total_amount', 1, 'paid_amount', 0, 'remaining_balance', 1, 'vat_rate', 18, 'prices_include_vat', false) || p_extra,
    'items', p_items, 'payments', '[]'::jsonb)) ->> 'sale_id')::uuid
$$;
create or replace function pg_temp.purchase(p_no text, p_items jsonb, p_extra jsonb) returns uuid language sql as $$
  select (public.save_purchase_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0c04-0000000000d1', 'doc_date', public.document_today()::text,
      'warehouse_id', '00000000-0000-0000-0c04-0000000000e1', 'invoice_number', p_no, 'total_amount', 999, 'paid_amount', 0,
      'debt_amount', 999, 'vat_rate', 18, 'prices_include_vat', false) || p_extra,
    'items', p_items, 'payments', '[]'::jsonb)) ->> 'purchase_id')::uuid
$$;
-- 'total AZN / VAT / currency / rate / total in the currency'
create or replace function pg_temp.head(p_table regclass, p uuid) returns text language plpgsql as $$
declare v text;
begin
  execute format('select trim_scale(total_amount) || '' / '' || trim_scale(vat_amount) || '' / '' || currency || '' / '' || trim_scale(exchange_rate)
    || '' / '' || coalesce(trim_scale(total_fc)::text, ''-'') from %s where id = $1', p_table) into v using p;
  return v;
end $$;
-- credit − debit of an account on a document's journals
create or replace function pg_temp.acc(p_doc uuid, p_code text) returns text language sql as $$
  select trim_scale(coalesce(sum(l.credit - l.debit), 0))::text from public.journal_entries e
  join public.journal_entry_lines l on l.journal_entry_id = e.id
  join public.chart_of_accounts c on c.id = l.coa_id where e.document_id = p_doc and c.code = p_code
$$;
create or replace function pg_temp.balanced(p_doc uuid) returns void language plpgsql as $$
begin
  if not exists (select 1 from public.journal_entries where document_id = p_doc) then raise exception 'FAIL no journal'; end if;
  if exists (select 1 from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
             where e.document_id = p_doc group by e.id having sum(l.debit) <> sum(l.credit)) then raise exception 'FAIL unbalanced'; end if;
end $$;

-- 1. A sale of 2 × 100 USD at 1.70, VAT on top: 200 + 36 = 236 USD; 340 + 61.20 = 401.20 AZN.
do $$
declare v uuid; usd constant jsonb := '{"currency": "USD", "exchange_rate": 1.7, "total_fc": 236}';
begin
  v := pg_temp.sale(null, jsonb_build_array(pg_temp.line('1', 2, 100, 'USD', 1.7)), usd);
  perform pg_temp.expect('usd sale', pg_temp.head('sales', v), '401.2 / 61.2 / USD / 1.7 / 236');
  perform pg_temp.expect('usd line', (select trim_scale(unit_price) || ' ' || currency || ' ' || trim_scale(exchange_rate) from public.sale_items where sale_id = v), '100 USD 1.7');
  -- A total nobody can explain, or none, is worked out from the AZN total.
  perform pg_temp.sale(v, jsonb_build_array(pg_temp.line('1', 2, 100, 'USD', 1.7)), usd || '{"total_fc": 9999}');
  perform pg_temp.expect('total_fc not believed', pg_temp.head('sales', v), '401.2 / 61.2 / USD / 1.7 / 236');
  -- Back to AZN: forgotten.
  perform pg_temp.sale(v, jsonb_build_array(pg_temp.line('1', 2, 100, 'AZN', 1)), '{"currency": "AZN", "exchange_rate": 1}');
  perform pg_temp.expect('back to azn', pg_temp.head('sales', v), '236 / 36 / AZN / 1 / -');
  -- Entered with VAT (118 USD each) and posted.
  perform pg_temp.sale(v, jsonb_build_array(pg_temp.line('1', 2, 100, 'USD', 1.7)), usd || '{"vat_inclusive": {"total": 401.2, "lines": []}}');
  perform public.post_sales_invoice_draft(v);
  perform pg_temp.expect('usd sale posted', pg_temp.head('sales', v), '401.2 / 61.2 / USD / 1.7 / 236');
  perform pg_temp.balanced(v);
  perform pg_temp.expect('revenue', pg_temp.acc(v, '601.01'), '340');
  perform pg_temp.expect('vat', pg_temp.acc(v, '521.01'), '61.2');
  perform pg_temp.expect('receivable', pg_temp.acc(v, '211.01'), '-401.2');
end $$;

-- 2. A purchase of 2 × 118 EUR with VAT at 1.97 (100 EUR net): 236 EUR; 394 + 70.92 = 464.92 AZN.
do $$
declare v uuid; eur constant jsonb := '{"currency": "EUR", "exchange_rate": 1.97, "total_fc": 236, "vat_inclusive": {"total": 464.92, "lines": []}}';
begin
  v := pg_temp.purchase('CUR4-P1', jsonb_build_array(pg_temp.line('2', 2, 100, 'EUR', 1.97)), eur);
  perform pg_temp.expect('eur purchase', pg_temp.head('purchases', v), '464.92 / 70.92 / EUR / 1.97 / 236');
  perform pg_temp.expect('eur line', (select trim_scale(unit_price) || ' ' || currency || ' ' || trim_scale(exchange_rate) from public.purchase_items where purchase_id = v), '100 EUR 1.97');
  perform public.post_purchase_invoice_draft(v);
  perform pg_temp.balanced(v);
  perform pg_temp.expect('layer in azn, net once', (select string_agg(trim_scale(unit_cost)::text, ',') from public.inventory_batches where document_type = 'purchase' and document_id = v), '197');
  perform pg_temp.expect('buy price in azn', (select trim_scale(buy_price)::text from public.products where id = '00000000-0000-0000-0c04-000000000002'), '197');
  perform pg_temp.expect('payable', pg_temp.acc(v, '531.01'), '464.92');
  perform pg_temp.expect('supplier debt', (select trim_scale(debt_amount)::text from public.purchases where id = v), '464.92');

  -- VAT inside the line prices (the old way): the layer loses its VAT once.
  v := pg_temp.purchase('CUR4-P2', jsonb_build_array(pg_temp.line('2', 1, 118, 'EUR', 2)), '{"currency": "EUR", "exchange_rate": 2, "prices_include_vat": true}');
  perform public.post_purchase_invoice_draft(v);
  perform pg_temp.expect('old inclusive', pg_temp.head('purchases', v), '236 / 36 / EUR / 2 / 118');
  perform pg_temp.expect('old inclusive layer', (select string_agg(trim_scale(unit_cost)::text, ',') from public.inventory_batches where document_type = 'purchase' and document_id = v), '200');

  -- AZN as before, also from a form that knows nothing about currencies.
  v := pg_temp.purchase('CUR4-P3', jsonb_build_array(pg_temp.line('2', 2, 10, 'AZN', 1) - 'currency' - 'exchange_rate'), '{}');
  perform public.post_purchase_invoice_draft(v);
  perform pg_temp.expect('azn purchase', pg_temp.head('purchases', v), '23.6 / 3.6 / AZN / 1 / -');
  perform pg_temp.expect('azn layer', (select string_agg(trim_scale(unit_cost)::text, ',') from public.inventory_batches where document_type = 'purchase' and document_id = v), '10');
end $$;

-- 3. The other currencies, refused ones and a missing rate.
do $$
declare v uuid;
begin
  v := pg_temp.sale(null, jsonb_build_array(pg_temp.line('1', 1, 1000000000000, 'IRR', 0.0000028)), '{"currency": "IRR", "exchange_rate": 0.0000028, "total_fc": 1180000000000}');
  perform pg_temp.expect('rial sale', pg_temp.head('sales', v), '3304000 / 504000 / IRR / 0.0000028 / 1180000000000');
  v := pg_temp.sale(null, jsonb_build_array(pg_temp.line('1', 3, 33.33, 'TRY', 0.0412)), '{"currency": "TRY", "exchange_rate": 0.0412, "total_fc": 117.99}');
  perform pg_temp.expect('lira sale', pg_temp.head('sales', v), '4.86 / 0.74 / TRY / 0.0412 / 117.99');
  v := pg_temp.purchase('CUR4-P4', jsonb_build_array(pg_temp.line('2', 1, 1000, 'RUB', 0.0215)), '{"currency": "RUB", "exchange_rate": 0.0215}');
  perform pg_temp.expect('rouble purchase', pg_temp.head('purchases', v), '25.37 / 3.87 / RUB / 0.0215 / 1180');
  perform pg_temp.expect('unknown currency', pg_temp.err($q$select pg_temp.purchase('CUR4-P5', jsonb_build_array(pg_temp.line('2', 1, 10, 'XXX', 2)), '{"currency": "XXX", "exchange_rate": 2}')$q$),
    'new row for relation "purchases" violates check constraint "purchases_currency_check"');
  perform pg_temp.expect('no rate', pg_temp.err($q$select pg_temp.purchase('CUR4-P6', jsonb_build_array(pg_temp.line('2', 1, 10, 'USD', 2)), '{"currency": "USD"}')$q$), 'fc_rate_required');
end $$;

-- 4. The helpers stay closed to signed-in users.
do $$
begin
  if has_function_privilege('authenticated', 'public._line_rate(text,numeric)', 'execute')
     or has_function_privilege('authenticated', 'public._document_total_fc(text,numeric,numeric,text,integer)', 'execute')
     or has_function_privilege('authenticated', 'public._vat_gl_net_purchase_layers(uuid,numeric)', 'execute') then
    raise exception 'FAIL helpers are open';
  end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
