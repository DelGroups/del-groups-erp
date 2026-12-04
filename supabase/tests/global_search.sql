-- Checks supabase/migrations/20261221100000_global_search.sql (SEARCH-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- search_key folds case, Azerbaijani letters and punctuation; global_search finds a sales invoice by any
-- part of its number ("00039", "ss 2026 00039"), a purchase, a stock transfer, a partner by name, VÖEN or
-- phone, a product by name, code or barcode; fewer than 2 characters find nothing; the limit is kept;
-- row level security decides: a seller without can_view_purchases does not see purchases, and an
-- authenticated caller only sees what the tables let them read.

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-05e1-00000000000a', 'gs-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-05e1-00000000000b', 'gs-s@example.test', '{"full_name": "Səbinə Satıcı"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-05e1-0000000000f1', 'GS seller', '{"can_view_sales": true, "can_view_all_sales": true, "can_view_customers": true}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-05e1-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-05e1-0000000000f1', is_active = true
where id = '00000000-0000-0000-05e1-00000000000b';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-05e1-0000000000e1', 'GS-W1', 'GS anbar bir', false, now()),
  ('00000000-0000-0000-05e1-0000000000e2', 'GS-W2', 'GS anbar iki', false, now())
on conflict (id) do nothing;
insert into public.customers (id, full_name, company_name, entity_type, voen, phone) values
  ('00000000-0000-0000-05e1-0000000000c1', 'Competo Şirkəti MMC', 'Competo Şirkəti MMC', 'legal', '1709876541', '+994 50 123 45 67')
on conflict (id) do nothing;
insert into public.suppliers (id, full_name, company_name) values
  ('00000000-0000-0000-05e1-0000000000d1', 'GS Təchizatçı', 'GS Təchizatçı')
on conflict (id) do nothing;
insert into public.products (id, code, name, barcode, stock, buy_price, is_service, is_composite, inventory_mode, unit) values
  ('00000000-0000-0000-05e1-000000000001', 'GSQ-77', 'Gözəl Laminat Qızılı', '4760001234567', 0, 5, false, false, 'standard', 'Ədəd')
on conflict (id) do nothing;
insert into public.sales (id, invoice_number, customer_id, customer_name, doc_date, status, total_amount, created_by) values
  ('00000000-0000-0000-05e1-000000000a01', 'SS-2026-00039', '00000000-0000-0000-05e1-0000000000c1', 'Competo Şirkəti MMC',
   date '2026-11-20', 'draft', 63, '00000000-0000-0000-05e1-00000000000a'),
  ('00000000-0000-0000-05e1-000000000a02', 'SS-2025-00039', '00000000-0000-0000-05e1-0000000000c1', 'Competo Şirkəti MMC',
   date '2026-11-21', 'draft', 10, '00000000-0000-0000-05e1-00000000000a');
insert into public.purchases (id, invoice_number, supplier_id, doc_date, status, total_amount) values
  ('00000000-0000-0000-05e1-000000000b01', 'PA-2026-00039', '00000000-0000-0000-05e1-0000000000d1', date '2026-11-19', 'draft', 40);
insert into public.stock_transfers (id, reference_number, from_warehouse_id, to_warehouse_id, transfer_date, status) values
  ('00000000-0000-0000-05e1-000000000c01', 'TR-GS-0007', '00000000-0000-0000-05e1-0000000000e1', '00000000-0000-0000-05e1-0000000000e2',
   date '2026-11-18', 'pending');
insert into public.inventory_counts (id, document_number, warehouse_id, warehouse_name, count_date) values
  ('00000000-0000-0000-05e1-000000000d01', 'INV-GS-0042', '00000000-0000-0000-05e1-0000000000e1', 'GS anbar bir', date '2026-11-17');

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
-- 'kind:title' of the hits, in order, joined by ', ' (only this test's rows: GS / Competo / 00039 / 0007).
create or replace function pg_temp.found(p_query text, p_limit int default 5) returns text language sql as $$
  select coalesce(string_agg((h ->> 'kind') || ':' || (h ->> 'title'), ', ' order by o), '-')
  from jsonb_array_elements(public.global_search(p_query, p_limit)) with ordinality as e(h, o)
  where h ->> 'id' like '00000000-0000-0000-05e1-%'
     or (h ->> 'kind' = 'partner' and h ->> 'title' like 'Competo%')
     or (h ->> 'kind' = 'partner' and h ->> 'title' like 'GS %')
$$;

do $$
begin
  if public.search_key('SS-2026-00039') <> 'ss202600039' then raise exception 'FAIL search_key number: %', public.search_key('SS-2026-00039'); end if;
  if public.search_key('Şirkət İlkin Ölçü Ğ Ç Ü ı') <> 'sirketilkinolcugcui' then
    raise exception 'FAIL search_key letters: %', public.search_key('Şirkət İlkin Ölçü Ğ Ç Ü ı'); end if;
  if public.search_key(null) <> '' then raise exception 'FAIL search_key null'; end if;
end $$;

select pg_temp.as_user('00000000-0000-0000-05e1-00000000000a');
set local role authenticated;

do $$
declare v text;
begin
  v := pg_temp.found('00039');
  if v <> 'sale:SS-2025-00039, sale:SS-2026-00039, purchase:PA-2026-00039' then raise exception 'FAIL 00039: %', v; end if;
  v := pg_temp.found('ss 2026 00039');
  if v <> 'sale:SS-2026-00039' then raise exception 'FAIL spaced number: %', v; end if;
  v := pg_temp.found('SS-2026-00039');
  if v <> 'sale:SS-2026-00039' then raise exception 'FAIL exact number: %', v; end if;
  v := pg_temp.found('tr-gs-0007');
  if v <> 'stock_transfer:TR-GS-0007' then raise exception 'FAIL transfer: %', v; end if;
  v := pg_temp.found('inv gs 42');
  if v <> '-' then raise exception 'FAIL count gap: %', v; end if;
  v := pg_temp.found('invgs0042');
  if v <> 'inventory_count:INV-GS-0042' then raise exception 'FAIL count: %', v; end if;
  v := pg_temp.found('competo');
  if v <> 'partner:Competo Şirkəti MMC' then raise exception 'FAIL partner name: %', v; end if;
  v := pg_temp.found('sirketi');
  if v <> 'partner:Competo Şirkəti MMC' then raise exception 'FAIL folded name: %', v; end if;
  v := pg_temp.found('1709876541');
  if v <> 'partner:Competo Şirkəti MMC' then raise exception 'FAIL voen: %', v; end if;
  v := pg_temp.found('50 123 45');
  if v <> 'partner:Competo Şirkəti MMC' then raise exception 'FAIL phone: %', v; end if;
  v := pg_temp.found('gözəl lam');
  if v <> 'product:Gözəl Laminat Qızılı' then raise exception 'FAIL product name: %', v; end if;
  v := pg_temp.found('gsq77');
  if v <> 'product:Gözəl Laminat Qızılı' then raise exception 'FAIL product code: %', v; end if;
  v := pg_temp.found('4760001234567');
  if v <> 'product:Gözəl Laminat Qızılı' then raise exception 'FAIL barcode: %', v; end if;
  v := pg_temp.found('s');
  if v <> '-' then raise exception 'FAIL one character: %', v; end if;
  if jsonb_array_length(public.global_search('-', 5)) <> 0 then raise exception 'FAIL punctuation only'; end if;
  v := pg_temp.found('00039', 1);
  if v <> 'sale:SS-2025-00039, purchase:PA-2026-00039' then raise exception 'FAIL limit 1: %', v; end if;
  -- The hit carries what the palette shows.
  if (select h ->> 'subtitle' || ' / ' || (h ->> 'date') from jsonb_array_elements(public.global_search('SS-2026-00039')) h
      where h ->> 'kind' = 'sale') <> 'Competo Şirkəti MMC / 2026-11-20' then raise exception 'FAIL sale hit fields'; end if;
end $$;

-- A seller without can_view_purchases / can_view_products: no purchases, no products, no stock transfers.
reset role;
select pg_temp.as_user('00000000-0000-0000-05e1-00000000000b');
set local role authenticated;
do $$
declare v text;
begin
  v := pg_temp.found('00039');
  if v <> 'sale:SS-2025-00039, sale:SS-2026-00039' then raise exception 'FAIL seller 00039: %', v; end if;
  v := pg_temp.found('gözəl');
  if v <> '-' then raise exception 'FAIL seller product: %', v; end if;
  v := pg_temp.found('tr-gs-0007');
  if v <> '-' then raise exception 'FAIL seller transfer: %', v; end if;
end $$;
reset role;

-- Granted to signed-in users only; SECURITY INVOKER.
do $$
begin
  if has_function_privilege('anon', 'public.global_search(text, integer)', 'EXECUTE') then raise exception 'FAIL anon may search'; end if;
  if not has_function_privilege('authenticated', 'public.global_search(text, integer)', 'EXECUTE') then raise exception 'FAIL authenticated may not search'; end if;
  if (select prosecdef from pg_proc where oid = 'public.global_search(text, integer)'::regprocedure) then raise exception 'FAIL not SECURITY INVOKER'; end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
