-- Checks supabase/migrations/20261222100000_vat_unified_purchases.sql (VAT-U2) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Setting off (default): save_purchase_invoice_draft stores the client's totals exactly as before.
-- Setting on: the header comes from the lines (input VAT at the company rate, 18%, inside the supplier price
-- by default): 10 × 11.8 is 100 + 18 VAT whatever the client sends; a line at 0 needs can_change_vat and a
-- reason and keeps its full FIFO cost; additional expenses carry no VAT; "prices exclude VAT" puts VAT on
-- top; a foreign-currency line counts in AZN; other rates are refused; posting (VAT_GL on) books 241.01;
-- an amendment of a posted purchase is recomputed too; vat_unified_settings() tells the form the default.

begin;

-- Other tests re-apply 20261217100000 / 20261213100000, which redefine save_purchase_invoice_draft and
-- _vat_gl_net_purchase_layers without the VAT-U2 parts: apply this migration again first (this also
-- checks it runs twice).
set local client_min_messages = warning;
\ir ../migrations/20261222100000_vat_unified_purchases.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0a72-00000000000a', 'vatu2-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0a72-00000000000b', 'vatu2-b@example.test', '{"full_name": "Bəhruz Alıcı"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0a72-0000000000f1', 'VATU2 buyer', '{"can_create_purchase": true, "can_view_purchases": true}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0a72-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0a72-0000000000f1', is_active = true
where id = '00000000-0000-0000-0a72-00000000000b';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0a72-0000000000e1', 'VATU2-W', 'VATU2 anbar', false, now()) on conflict (id) do nothing;
insert into public.suppliers (id, full_name, entity_type) values
  ('00000000-0000-0000-0a72-0000000000d1', 'VATU2 supplier', 'legal') on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0a72-000000000001', 'VATU2-A', 'VATU2 A', 0, 0, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0a72-000000000002', 'VATU2-B', 'VATU2 B', 0, 0, false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
select pg_temp.as_user('00000000-0000-0000-0a72-00000000000a');

-- One line: qty × price of product A (or p_product) at p_rate % (null: no rate sent, as the old form).
create or replace function pg_temp.line(p_qty numeric, p_price numeric, p_rate numeric,
  p_product uuid default '00000000-0000-0000-0a72-000000000001', p_currency text default 'AZN', p_fx numeric default 1)
returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('product_id', p_product, 'product_name', 'VATU2', 'quantity', p_qty,
    'unit_price', p_price, 'total', p_qty * p_price, 'vat_rate', p_rate, 'currency', p_currency, 'exchange_rate', p_fx))
$$;
-- A draft; the header carries what the old form sent (unofficial, no VAT, total 999), so a recompute shows.
create or replace function pg_temp.draft(p_no text, p_items jsonb, p_extra jsonb default '{}'::jsonb)
returns uuid language sql as $$
  select (public.save_purchase_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0a72-0000000000d1', 'doc_date', public.document_today()::text,
      'warehouse_id', '00000000-0000-0000-0a72-0000000000e1', 'invoice_number', p_no, 'total_amount', 999, 'paid_amount', 0,
      'debt_amount', 999, 'is_official', false, 'vat_mode', 'none', 'vat_amount', 0) || p_extra,
    'items', p_items, 'payments', '[]'::jsonb)) ->> 'purchase_id')::uuid
$$;
-- 'total / VAT / net items / mode / reason' of a purchase.
create or replace function pg_temp.head(p uuid) returns text language sql as $$
  select trim_scale(total_amount) || ' / ' || trim_scale(vat_amount) || ' / ' || trim_scale(coalesce(subtotal_amount, 0)) || ' / '
         || vat_mode || ' / ' || coalesce(vat_override_reason, '-')
  from public.purchases where id = p
$$;
-- The original journal of a purchase: 'code:debit/credit,...'.
create or replace function pg_temp.lines_of(p uuid) returns text language sql as $$
  select string_agg(c.code || ':' || trim_scale(l.debit) || '/' || trim_scale(l.credit), ',' order by l.debit desc, c.code)
  from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
  join public.chart_of_accounts c on c.id = l.coa_id
  where e.document_id = p and e.source_type = 'bill' and e.reversal_of is null
$$;
-- Net debit − credit of a purchase's bill journals (originals and reversals) on one code.
create or replace function pg_temp.net(p uuid, p_code text) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0)
  from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
  join public.chart_of_accounts c on c.id = l.coa_id
  where e.document_id = p and e.source_type = 'bill' and c.code = p_code
$$;
-- The FIFO layer cost of one product of a purchase.
create or replace function pg_temp.layer(p uuid, p_product uuid default '00000000-0000-0000-0a72-000000000001') returns numeric language sql as $$
  select trim_scale(unit_cost) from public.inventory_batches
  where document_type = 'purchase' and document_id = p and product_id = p_product
$$;
-- The error message of a statement, or 'ok'.
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return split_part(sqlerrm, ':', 1);
end $$;

-- 1. Setting off: the client's header is stored as sent; the line keeps no rate.
do $$
declare v uuid;
begin
  v := pg_temp.draft('VATU2-OFF', jsonb_build_array(pg_temp.line(10, 11.8, null)));
  if pg_temp.head(v) <> '999 / 0 / 0 / none / -' then raise exception 'FAIL off: %', pg_temp.head(v); end if;
  if (select vat_rate from public.purchase_items where purchase_id = v) is not null then raise exception 'FAIL off line rate'; end if;
end $$;

-- 2. Setting on (and the VAT split in the ledger).
-- A fresh build has no company_settings row (the settings are bool_or over the rows).
insert into public.company_settings (company_name, vat_unified_enabled, vat_gl_enabled, purchase_price_includes_vat)
values ('VATU2 test', true, true, true);

do $$
declare s jsonb := public.vat_unified_settings();
begin
  if s ->> 'purchase_price_includes_vat' <> 'true' or s ->> 'rate' <> '18' or s ->> 'can_change_vat' <> 'true' then
    raise exception 'FAIL settings: %', s; end if;
end $$;

do $$
declare v uuid;
begin
  -- VAT inside the supplier price: 118 = 100 + 18; the line without a rate gets the company rate.
  v := pg_temp.draft('VATU2-INC', jsonb_build_array(pg_temp.line(10, 11.8, null)));
  if pg_temp.head(v) <> '118 / 18 / 100 / inclusive / -' then raise exception 'FAIL inclusive: %', pg_temp.head(v); end if;
  if (select vat_rate from public.purchase_items where purchase_id = v) <> 18 then raise exception 'FAIL line rate filled'; end if;
  if (select debt_amount from public.purchases where id = v) <> 118 then raise exception 'FAIL debt'; end if;
  perform public.post_purchase_invoice_draft(v);
  if pg_temp.lines_of(v) <> '205.01:100/0,241.01:18/0,531.01:0/118' then raise exception 'FAIL inclusive ledger: %', pg_temp.lines_of(v); end if;
  if pg_temp.layer(v) <> 10 then raise exception 'FAIL inclusive layer: %', pg_temp.layer(v); end if;

  -- One line at 0 (supplier outside VAT for it): reason kept, its layer keeps the full price.
  v := pg_temp.draft('VATU2-MIX', jsonb_build_array(pg_temp.line(10, 11.8, 18),
         pg_temp.line(5, 20, 0, '00000000-0000-0000-0a72-000000000002')), '{"vat_override_reason": "ƏDV ödəyicisi deyil"}');
  if pg_temp.head(v) <> '218 / 18 / 200 / inclusive / ƏDV ödəyicisi deyil' then raise exception 'FAIL mixed: %', pg_temp.head(v); end if;
  perform public.post_purchase_invoice_draft(v);
  if pg_temp.lines_of(v) <> '205.01:200/0,241.01:18/0,531.01:0/218' then raise exception 'FAIL mixed ledger: %', pg_temp.lines_of(v); end if;
  if pg_temp.layer(v) <> 10 or pg_temp.layer(v, '00000000-0000-0000-0a72-000000000002') <> 20 then
    raise exception 'FAIL mixed layers: % / %', pg_temp.layer(v), pg_temp.layer(v, '00000000-0000-0000-0a72-000000000002'); end if;

  -- All lines at 0: no VAT at all, no 241.01 line.
  v := pg_temp.draft('VATU2-ZERO', jsonb_build_array(pg_temp.line(5, 20, 0)), '{"vat_override_reason": "Sadələşdirilmiş vergi"}');
  if pg_temp.head(v) <> '100 / 0 / 100 / none / Sadələşdirilmiş vergi' then raise exception 'FAIL all zero: %', pg_temp.head(v); end if;
  perform public.post_purchase_invoice_draft(v);
  if pg_temp.lines_of(v) <> '205.01:100/0,531.01:0/100' then raise exception 'FAIL all zero ledger: %', pg_temp.lines_of(v); end if;

  -- A reason without lowered VAT is not kept.
  v := pg_temp.draft('VATU2-RSN', jsonb_build_array(pg_temp.line(1, 11.8, 18)), '{"vat_override_reason": "artıq"}');
  if pg_temp.head(v) <> '11.8 / 1.8 / 10 / inclusive / -' then raise exception 'FAIL stray reason: %', pg_temp.head(v); end if;

  -- Additional expenses carry no VAT; the layer keeps its expense share whole: (100 + 20) / 10.
  v := pg_temp.draft('VATU2-EXP', jsonb_build_array(pg_temp.line(10, 11.8, 18)),
         jsonb_build_object('additional_expenses_total', 20));
  update public.purchases set additional_expenses = '[{"amount": 20, "description": "Daşıma"}]'::jsonb where id = v;
  if pg_temp.head(v) <> '138 / 18 / 100 / inclusive / -' then raise exception 'FAIL expenses: %', pg_temp.head(v); end if;
  perform public.post_purchase_invoice_draft(v);
  if pg_temp.layer(v) <> 12 then raise exception 'FAIL expenses layer: %', pg_temp.layer(v); end if;
  if pg_temp.net(v, '241.01') <> 18 then raise exception 'FAIL expenses 241.01: %', pg_temp.net(v, '241.01'); end if;

  -- Prices without VAT on this invoice: VAT on top, the layer is already net.
  v := pg_temp.draft('VATU2-EXC', jsonb_build_array(pg_temp.line(10, 10, 18)), '{"prices_include_vat": false}');
  if pg_temp.head(v) <> '118 / 18 / 100 / exclusive / -' then raise exception 'FAIL exclusive: %', pg_temp.head(v); end if;
  perform public.post_purchase_invoice_draft(v);
  if pg_temp.lines_of(v) <> '205.01:100/0,241.01:18/0,531.01:0/118' then raise exception 'FAIL exclusive ledger: %', pg_temp.lines_of(v); end if;
  if pg_temp.layer(v) <> 10 then raise exception 'FAIL exclusive layer: %', pg_temp.layer(v); end if;

  -- A dollar line: 10 × 10 USD at 1.7 = 170 AZN, 25.93 VAT inside.
  v := pg_temp.draft('VATU2-USD', jsonb_build_array(pg_temp.line(10, 10, 18, '00000000-0000-0000-0a72-000000000001', 'USD', 1.7)));
  if pg_temp.head(v) <> '170 / 25.93 / 144.07 / inclusive / -' then raise exception 'FAIL usd: %', pg_temp.head(v); end if;

  -- Refusals.
  if pg_temp.err(format('select pg_temp.draft(%L, %L)', 'VATU2-R1', jsonb_build_array(pg_temp.line(1, 10, 0)))) <> 'vat_reason_required' then
    raise exception 'FAIL reason required'; end if;
  if pg_temp.err(format('select pg_temp.draft(%L, %L)', 'VATU2-R2', jsonb_build_array(pg_temp.line(1, 10, 7)))) <> 'vat_rate_invalid' then
    raise exception 'FAIL rate 7'; end if;
end $$;

-- 3. A buyer without can_change_vat may enter purchases at the company rate, not at 0.
select pg_temp.as_user('00000000-0000-0000-0a72-00000000000b');
do $$
declare v uuid;
begin
  v := pg_temp.draft('VATU2-B1', jsonb_build_array(pg_temp.line(1, 11.8, 18)));
  if pg_temp.head(v) <> '11.8 / 1.8 / 10 / inclusive / -' then raise exception 'FAIL buyer at 18: %', pg_temp.head(v); end if;
  if pg_temp.err(format('select pg_temp.draft(%L, %L, %L)', 'VATU2-B2', jsonb_build_array(pg_temp.line(1, 10, 0)),
       '{"vat_override_reason": "x"}')) <> 'vat_change_forbidden' then raise exception 'FAIL buyer at 0 not forbidden'; end if;
  if (public.vat_unified_settings() ->> 'can_change_vat') <> 'false' then raise exception 'FAIL buyer may change VAT'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0a72-00000000000a');

-- 4. Amending a posted purchase recomputes it, and 241.01 follows.
do $$
declare v uuid;
begin
  v := pg_temp.draft('VATU2-AM', jsonb_build_array(pg_temp.line(10, 11.8, 18)));
  perform public.post_purchase_invoice_draft(v);
  perform public.amend_posted_purchase_invoice(v, jsonb_build_object(
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0a72-0000000000d1', 'doc_date', public.document_today()::text,
      'warehouse_id', '00000000-0000-0000-0a72-0000000000e1', 'invoice_number', 'VATU2-AM', 'total_amount', 1, 'paid_amount', 0,
      'vat_mode', 'none', 'vat_amount', 0),
    'items', jsonb_build_array(pg_temp.line(20, 11.8, 18)), 'payments', '[]'::jsonb), 'VATU2 amend');
  if pg_temp.head(v) <> '236 / 36 / 200 / inclusive / -' then raise exception 'FAIL amend: %', pg_temp.head(v); end if;
  if pg_temp.net(v, '241.01') <> 36 then raise exception 'FAIL amend 241.01: %', pg_temp.net(v, '241.01'); end if;
end $$;

-- 5. Company default "prices exclude VAT".
update public.company_settings set purchase_price_includes_vat = false;
do $$
declare v uuid;
begin
  v := pg_temp.draft('VATU2-DEF', jsonb_build_array(pg_temp.line(1, 10, 18)));
  if pg_temp.head(v) <> '11.8 / 1.8 / 10 / exclusive / -' then raise exception 'FAIL company default exclusive: %', pg_temp.head(v); end if;
end $$;

-- 6. Internal helpers stay closed.
do $$
begin
  if has_function_privilege('authenticated', 'public._vat_unified_purchase_apply(uuid,jsonb,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public._vat_unified_purchase_price_includes_vat()', 'execute') then
    raise exception 'FAIL helpers callable';
  end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
