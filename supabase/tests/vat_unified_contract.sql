-- Checks supabase/migrations/20261223100000_vat_unified_contract.sql (VAT-U4) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- With VAT_UNIFIED on, a sales invoice keeps its contract without any official field: save_sales_invoice_draft
-- (through _vat_unified_sale_apply) stores header contract_id, clears it on '' / null, leaves it when the
-- header has no such key, and refuses a contract of another customer. Posting and amending keep it.

begin;

set local client_min_messages = warning;
\ir ../migrations/20261220100000_vat_unified_sales.sql
\ir ../migrations/20261223100000_vat_unified_contract.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0a7f-00000000000a', 'vatk-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0a7f-00000000000a';
insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0a7f-0000000000e1', 'VATK-W', 'VATK anbar', false, now()) on conflict (id) do nothing;
insert into public.customers (id, full_name, entity_type, voen) values
  ('00000000-0000-0000-0a7f-0000000000c1', 'VATK MMC', 'legal', '1700000001'),
  ('00000000-0000-0000-0a7f-0000000000c2', 'VATK digər MMC', 'legal', '1700000002')
on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0a7f-000000000001', 'VATK-S', 'VATK sold', 0, 5, false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
select public.adjust_warehouse_stock('00000000-0000-0000-0a7f-000000000001', '00000000-0000-0000-0a7f-0000000000e1', 100);
select public.create_inventory_batch('00000000-0000-0000-0a7f-000000000001', gen_random_uuid(), 'test_in', 5, 100);
insert into public.contracts (id, contract_number, party_id, party_name, type, title, status) values
  ('00000000-0000-0000-0a7f-0000000000b1', 'MQ-1', '00000000-0000-0000-0a7f-0000000000c1', 'VATK MMC', 'sale', 'MQ-1', 'active'),
  ('00000000-0000-0000-0a7f-0000000000b2', 'MQ-2', '00000000-0000-0000-0a7f-0000000000c2', 'VATK digər MMC', 'sale', 'MQ-2', 'active')
on conflict (id) do nothing;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0a7f-00000000000a","role":"authenticated"}', true);

create or replace function pg_temp.save(p_sale uuid, p_customer uuid, p_extra jsonb default '{}'::jsonb)
returns uuid language sql as $$
  select (public.save_sales_invoice_draft(jsonb_build_object(
    'sale_id', p_sale,
    'header', jsonb_build_object('customer_id', p_customer, 'doc_date', public.document_today()::text,
      'subtotal', 63, 'vat_total', 9.61, 'total_amount', 63, 'paid_amount', 0, 'remaining_balance', 63) || p_extra,
    'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0a7f-000000000001', 'product_name', 'VATK',
      'quantity', 1, 'unit_price', 63, 'discount_percent', 0, 'vat_rate', 18, 'line_total', 63, 'total', 63,
      'warehouse_id', '00000000-0000-0000-0a7f-0000000000e1')),
    'payments', '[]'::jsonb)) ->> 'sale_id')::uuid
$$;
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return split_part(sqlerrm, ':', 1);
end $$;
create or replace function pg_temp.k(p uuid) returns text language sql as $$
  select coalesce((select contract_number from public.contracts where id = s.contract_id), '-') || '/' || s.is_official::text
  from public.sales s where s.id = p
$$;

insert into public.company_settings (company_name, vat_unified_enabled, sales_price_includes_vat) values ('VATK test', true, true);

do $$
declare v uuid;
  c1 constant uuid := '00000000-0000-0000-0a7f-0000000000c1';
  k1 constant text := '00000000-0000-0000-0a7f-0000000000b1';
  k2 constant text := '00000000-0000-0000-0a7f-0000000000b2';
begin
  -- A new draft with the customer's contract: linked, never official, totals still unified.
  v := pg_temp.save(null, c1, jsonb_build_object('contract_id', k1));
  if pg_temp.k(v) <> 'MQ-1/false' then raise exception 'FAIL new draft contract: %', pg_temp.k(v); end if;
  if (select vat_total <> 9.61 or total_amount <> 63 from public.sales where id = v) then raise exception 'FAIL totals'; end if;

  -- No contract_id key (an older caller): the link stays.
  perform pg_temp.save(v, c1);
  if pg_temp.k(v) <> 'MQ-1/false' then raise exception 'FAIL kept without key: %', pg_temp.k(v); end if;

  -- '' clears it; null clears it.
  perform pg_temp.save(v, c1, jsonb_build_object('contract_id', ''));
  if pg_temp.k(v) <> '-/false' then raise exception 'FAIL cleared by empty: %', pg_temp.k(v); end if;
  perform pg_temp.save(v, c1, jsonb_build_object('contract_id', k1));
  perform pg_temp.save(v, c1, jsonb_build_object('contract_id', null));
  if pg_temp.k(v) <> '-/false' then raise exception 'FAIL cleared by null: %', pg_temp.k(v); end if;

  -- Another customer's contract is refused, and nothing is saved.
  if pg_temp.err(format('select pg_temp.save(%L, %L, %L)', v, c1, jsonb_build_object('contract_id', k2))) <> 'contract_party_mismatch' then
    raise exception 'FAIL other customer''s contract accepted';
  end if;

  -- Posting keeps the link; an amendment can change it.
  perform pg_temp.save(v, c1, jsonb_build_object('contract_id', k1));
  perform public.post_sales_invoice_draft(v);
  if pg_temp.k(v) <> 'MQ-1/false' then raise exception 'FAIL posted: %', pg_temp.k(v); end if;
  perform public.amend_posted_sales_invoice(v, jsonb_build_object(
    'sale_id', v,
    'header', jsonb_build_object('customer_id', c1, 'doc_date', public.document_today()::text, 'contract_id', '',
      'subtotal', 63, 'vat_total', 9.61, 'total_amount', 63, 'paid_amount', 0, 'remaining_balance', 63),
    'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0a7f-000000000001', 'product_name', 'VATK',
      'quantity', 1, 'unit_price', 63, 'discount_percent', 0, 'vat_rate', 18, 'line_total', 63, 'total', 63,
      'warehouse_id', '00000000-0000-0000-0a7f-0000000000e1')),
    'payments', '[]'::jsonb), 'VAT-U4 test');
  if pg_temp.k(v) <> '-/false' then raise exception 'FAIL amended: %', pg_temp.k(v); end if;
end $$;

-- Setting off: the function is not run; the official path (FIX-2) still sets the contract as before.
update public.company_settings set vat_unified_enabled = false;
do $$
declare v uuid;
begin
  v := pg_temp.save(null, '00000000-0000-0000-0a7f-0000000000c1',
    jsonb_build_object('contract_id', '00000000-0000-0000-0a7f-0000000000b1', 'is_official', false));
  if pg_temp.k(v) <> 'MQ-1/false' then raise exception 'FAIL off: %', pg_temp.k(v); end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
