-- Checks supabase/migrations/20261224100000_vat_invoice_level.sql (VAT-U5) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- One VAT rate per invoice (header vat_rate, 0–100) on every line; prices without VAT by default (VAT on top),
-- "prices include VAT" per invoice; below the company rate: can_change_vat + reason, never for a legal buyer
-- (sales); a saved draft keeps its mode; the ledger and the FIFO layers follow the invoice rate; the VAT-U4
-- contract link still works.

begin;

set local client_min_messages = warning;
\ir ../migrations/20261224100000_vat_invoice_level.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0a75-00000000000a', 'vatu5-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0a75-00000000000b', 'vatu5-s@example.test', '{"full_name": "Səbinə Satıcı"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0a75-0000000000f1', 'VATU5 seller', '{"can_create_invoice": true, "can_view_sales": true}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0a75-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0a75-0000000000f1', is_active = true
where id = '00000000-0000-0000-0a75-00000000000b';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0a75-0000000000e1', 'VATU5-W', 'VATU5 anbar', false, now()) on conflict (id) do nothing;
insert into public.customers (id, full_name, entity_type, voen) values
  ('00000000-0000-0000-0a75-0000000000c1', 'VATU5 şəxs', 'physical', null),
  ('00000000-0000-0000-0a75-0000000000c2', 'VATU5 MMC', 'legal', '1700000005')
on conflict (id) do nothing;
insert into public.suppliers (id, full_name, entity_type) values
  ('00000000-0000-0000-0a75-0000000000d1', 'VATU5 supplier', 'legal') on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0a75-000000000001', 'VATU5-S', 'VATU5 sold', 0, 5, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0a75-000000000002', 'VATU5-P', 'VATU5 bought', 0, 0, false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
select public.adjust_warehouse_stock('00000000-0000-0000-0a75-000000000001', '00000000-0000-0000-0a75-0000000000e1', 100);
select public.create_inventory_batch('00000000-0000-0000-0a75-000000000001', gen_random_uuid(), 'test_in', 5, 100);
insert into public.contracts (id, contract_number, party_id, party_name, type, title, status) values
  ('00000000-0000-0000-0a75-0000000000b1', 'VATU5-MQ', '00000000-0000-0000-0a75-0000000000c2', 'VATU5 MMC', 'sale', 'VATU5-MQ', 'active')
on conflict (id) do nothing;

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
select pg_temp.as_user('00000000-0000-0000-0a75-00000000000a');

-- A sales line of qty × price; p_rate is what an old form might send (the invoice rate replaces it).
create or replace function pg_temp.sline(p_qty numeric, p_price numeric, p_rate numeric default 0)
returns jsonb language sql as $$
  select jsonb_build_object('product_id', '00000000-0000-0000-0a75-000000000001', 'product_name', 'VATU5', 'quantity', p_qty,
    'unit_price', p_price, 'discount_percent', 0, 'vat_rate', p_rate, 'line_total', p_qty * p_price, 'total', p_qty * p_price,
    'warehouse_id', '00000000-0000-0000-0a75-0000000000e1')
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
  select jsonb_build_object('product_id', '00000000-0000-0000-0a75-000000000002', 'product_name', 'VATU5', 'quantity', p_qty,
    'unit_price', p_price, 'total', p_qty * p_price, 'vat_rate', p_rate)
$$;
create or replace function pg_temp.purchase(p_no text, p_items jsonb, p_extra jsonb default '{}'::jsonb)
returns uuid language sql as $$
  select (public.save_purchase_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0a75-0000000000d1', 'doc_date', public.document_today()::text,
      'warehouse_id', '00000000-0000-0000-0a75-0000000000e1', 'invoice_number', p_no, 'total_amount', 999, 'paid_amount', 0,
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

-- 1. The defaults: prices without VAT, for both sales and purchases.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'company_settings'
             and column_name in ('sales_price_includes_vat', 'purchase_price_includes_vat') and column_default <> 'false') then
    raise exception 'FAIL column defaults';
  end if;
end $$;
insert into public.company_settings (company_name, vat_unified_enabled, vat_gl_enabled) values ('VATU5 test', true, true);
do $$
declare s jsonb := public.vat_unified_settings();
begin
  if s ->> 'price_includes_vat' <> 'false' or s ->> 'purchase_price_includes_vat' <> 'false' or s ->> 'rate' <> '18' then
    raise exception 'FAIL settings: %', s;
  end if;
end $$;

-- 2. Sales.
do $$
declare v uuid;
  c1 constant uuid := '00000000-0000-0000-0a75-0000000000c1';
  c2 constant uuid := '00000000-0000-0000-0a75-0000000000c2';
begin
  -- Default: VAT on top. 63 + 11.34 = 74.34; the invoice rate replaces what the lines carried.
  v := pg_temp.sale(null, c1, jsonb_build_array(pg_temp.sline(1, 63, 0)), '{"vat_rate": 18}');
  if pg_temp.shead(v) <> '74.34 / 11.34 / 63 / exclusive / 18 / -' then raise exception 'FAIL default exclusive: %', pg_temp.shead(v); end if;
  if pg_temp.srates(v) <> '18' then raise exception 'FAIL line rates %', pg_temp.srates(v); end if;

  -- "Prices include VAT" on this invoice: 63 = 53.39 + 9.61.
  v := pg_temp.sale(v, c1, jsonb_build_array(pg_temp.sline(1, 63)), '{"vat_rate": 18, "prices_include_vat": true}');
  if pg_temp.shead(v) <> '63 / 9.61 / 53.39 / inclusive / 18 / -' then raise exception 'FAIL inclusive: %', pg_temp.shead(v); end if;
  -- Saved again without the key (an older caller): it keeps its mode.
  v := pg_temp.sale(v, c1, jsonb_build_array(pg_temp.sline(1, 63)), '{"vat_rate": 18}');
  if pg_temp.shead(v) <> '63 / 9.61 / 53.39 / inclusive / 18 / -' then raise exception 'FAIL mode kept: %', pg_temp.shead(v); end if;

  -- Any rate 0–100: 8 % on two lines (admin, with a reason), 2 decimals.
  v := pg_temp.sale(null, c1, jsonb_build_array(pg_temp.sline(1, 50, 18), pg_temp.sline(2, 25, 0)),
         '{"vat_rate": 8.004, "vat_override_reason": "Güzəştli dərəcə"}');
  if pg_temp.shead(v) <> '108 / 8 / 100 / exclusive / 8 / Güzəştli dərəcə' then raise exception 'FAIL 8 %%: %', pg_temp.shead(v); end if;
  if pg_temp.srates(v) <> '8' then raise exception 'FAIL 8 %% line rates %', pg_temp.srates(v); end if;
  -- 0 %, with a reason.
  v := pg_temp.sale(null, c1, jsonb_build_array(pg_temp.sline(1, 20)), '{"vat_rate": 0, "vat_override_reason": "İxrac"}');
  if pg_temp.shead(v) <> '20 / 0 / 20 / none / 0 / İxrac' then raise exception 'FAIL 0 %%: %', pg_temp.shead(v); end if;
  -- Above the company rate needs nothing.
  v := pg_temp.sale(null, c2, jsonb_build_array(pg_temp.sline(1, 100)), '{"vat_rate": 20}');
  if pg_temp.shead(v) <> '120 / 20 / 100 / exclusive / 20 / -' then raise exception 'FAIL 20 %% legal: %', pg_temp.shead(v); end if;

  -- Refusals: no reason below 18; a legal buyer below 18; out of range.
  if pg_temp.err(format('select pg_temp.sale(null, %L, %L, %L)', c1, jsonb_build_array(pg_temp.sline(1, 10)), '{"vat_rate": 10}'))
     <> 'vat_reason_required' then raise exception 'FAIL 10 %% without reason'; end if;
  if pg_temp.err(format('select pg_temp.sale(null, %L, %L, %L)', c2, jsonb_build_array(pg_temp.sline(1, 10)), '{"vat_rate": 0, "vat_override_reason": "x"}'))
     <> 'vat_required_legal' then raise exception 'FAIL legal buyer 0'; end if;
  if pg_temp.err(format('select pg_temp.sale(null, %L, %L, %L)', c1, jsonb_build_array(pg_temp.sline(1, 10)), '{"vat_rate": 101}'))
     <> 'vat_rate_invalid' then raise exception 'FAIL 101 accepted'; end if;
  if pg_temp.err(format('select pg_temp.sale(null, %L, %L, %L)', c1, jsonb_build_array(pg_temp.sline(1, 10)), '{"vat_rate": -1}'))
     <> 'vat_rate_invalid' then raise exception 'FAIL -1 accepted'; end if;

  -- An older caller without vat_rate: the lines keep theirs (7 % is now allowed, with a reason).
  v := pg_temp.sale(null, c1, jsonb_build_array(pg_temp.sline(1, 100, 7)), '{"vat_override_reason": "köhnə"}');
  if pg_temp.shead(v) <> '107 / 7 / 100 / exclusive / 7 / köhnə' then raise exception 'FAIL no header rate: %', pg_temp.shead(v); end if;

  -- The VAT-U4 contract still travels with the draft; posting books 521.01 from the invoice VAT.
  v := pg_temp.sale(null, c2, jsonb_build_array(pg_temp.sline(1, 63)),
         jsonb_build_object('vat_rate', 18, 'contract_id', '00000000-0000-0000-0a75-0000000000b1'));
  if (select contract_id from public.sales where id = v) <> '00000000-0000-0000-0a75-0000000000b1' then raise exception 'FAIL contract'; end if;
  perform public.post_sales_invoice_draft(v);
  if (select coalesce(sum(l.credit - l.debit), 0) from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
      join public.chart_of_accounts c on c.id = l.coa_id where e.document_id = v and e.source_type = 'invoice' and c.code = '521.01') <> 11.34 then
    raise exception 'FAIL ledger 521.01 is not 11.34';
  end if;
end $$;

-- 3. A seller (no can_change_vat): 18 yes, 10 no.
select pg_temp.as_user('00000000-0000-0000-0a75-00000000000b');
do $$
declare v uuid;
begin
  v := pg_temp.sale(null, '00000000-0000-0000-0a75-0000000000c1', jsonb_build_array(pg_temp.sline(1, 10)), '{"vat_rate": 18}');
  if pg_temp.shead(v) <> '11.8 / 1.8 / 10 / exclusive / 18 / -' then raise exception 'FAIL seller 18: %', pg_temp.shead(v); end if;
  if pg_temp.err(format('select pg_temp.sale(null, %L, %L, %L)', '00000000-0000-0000-0a75-0000000000c1',
       jsonb_build_array(pg_temp.sline(1, 10)), '{"vat_rate": 10, "vat_override_reason": "x"}')) <> 'vat_change_forbidden' then
    raise exception 'FAIL seller 10 %%';
  end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0a75-00000000000a');

-- 4. Purchases: the invoice rate on every line, VAT on top by default; inside the price on request; FIFO net.
do $$
declare v uuid;
begin
  v := pg_temp.purchase('VATU5-P1', jsonb_build_array(pg_temp.pline(10, 10, 0)), '{"vat_rate": 18}');
  if pg_temp.phead(v) <> '118 / 18 / 100 / exclusive / 18 / -' then raise exception 'FAIL purchase default: %', pg_temp.phead(v); end if;
  if (select string_agg(distinct trim_scale(vat_rate)::text, ',') from public.purchase_items where purchase_id = v) <> '18' then
    raise exception 'FAIL purchase line rate';
  end if;

  v := pg_temp.purchase('VATU5-P2', jsonb_build_array(pg_temp.pline(10, 10.8, 18)),
         '{"vat_rate": 8, "prices_include_vat": true, "vat_override_reason": "Güzəştli"}');
  if pg_temp.phead(v) <> '108 / 8 / 100 / inclusive / 8 / Güzəştli' then raise exception 'FAIL purchase 8 %% inside: %', pg_temp.phead(v); end if;
  perform public.post_purchase_invoice_draft(v);
  if (select trim_scale(unit_cost) from public.inventory_batches where document_type = 'purchase' and document_id = v) <> 10 then
    raise exception 'FAIL purchase FIFO layer is not net of 8 %%';
  end if;

  if pg_temp.err(format('select pg_temp.purchase(%L, %L, %L)', 'VATU5-P3', jsonb_build_array(pg_temp.pline(1, 10)), '{"vat_rate": 5}'))
     <> 'vat_reason_required' then raise exception 'FAIL purchase 5 %% without reason'; end if;
  if pg_temp.err(format('select pg_temp.purchase(%L, %L, %L)', 'VATU5-P4', jsonb_build_array(pg_temp.pline(1, 10)), '{"vat_rate": 200}'))
     <> 'vat_rate_invalid' then raise exception 'FAIL purchase 200 accepted'; end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
