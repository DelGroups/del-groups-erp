-- Checks supabase/migrations/20261220100000_vat_unified_sales.sql (VAT-U1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Setting off (default): save_sales_invoice_draft stores the client's totals exactly as before.
-- Setting on: the header comes from the lines (prices include VAT at the company rate, 18%): 63 AZN is
-- 53.39 + 9.61 VAT whatever the client sends; line and global discounts, delivery and extras; VAT 0 needs
-- can_change_vat (admins) and a reason, never for a legal buyer; other rates are refused; prices without
-- VAT (sales_price_includes_vat = false) put VAT on top; posting (VAT_GL on) books 521.01 from it; an
-- amendment of a posted invoice is recomputed too; vat_unified_settings() tells the form what to do.

begin;

-- Other tests re-apply 20261217100000, which redefines save_sales_invoice_draft without the VAT-U1 block:
-- apply this migration again first (this also checks it runs twice).
set local client_min_messages = warning;
\ir ../migrations/20261220100000_vat_unified_sales.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0a7e-00000000000a', 'vatu-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0a7e-00000000000b', 'vatu-s@example.test', '{"full_name": "Səbinə Satıcı"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0a7e-0000000000f1', 'VATU seller', '{"can_create_invoice": true, "can_view_sales": true}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0a7e-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0a7e-0000000000f1', is_active = true
where id = '00000000-0000-0000-0a7e-00000000000b';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0a7e-0000000000e1', 'VATU-W', 'VATU anbar', false, now()) on conflict (id) do nothing;
insert into public.customers (id, full_name, entity_type) values
  ('00000000-0000-0000-0a7e-0000000000c1', 'VATU şəxs', 'physical'),
  ('00000000-0000-0000-0a7e-0000000000c2', 'VATU MMC', 'legal')
on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0a7e-000000000001', 'VATU-S', 'VATU sold', 0, 5, false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
select public.adjust_warehouse_stock('00000000-0000-0000-0a7e-000000000001', '00000000-0000-0000-0a7e-0000000000e1', 100);
select public.create_inventory_batch('00000000-0000-0000-0a7e-000000000001', gen_random_uuid(), 'test_in', 5, 100);

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
select pg_temp.as_user('00000000-0000-0000-0a7e-00000000000a');

-- One line: qty × price at p_rate %; the header carries what the old form sent (VAT on top), so a recompute shows.
create or replace function pg_temp.line(p_qty numeric, p_price numeric, p_rate numeric, p_disc numeric default 0)
returns jsonb language sql as $$
  select jsonb_build_object('product_id', '00000000-0000-0000-0a7e-000000000001', 'product_name', 'VATU', 'quantity', p_qty,
    'unit_price', p_price, 'discount_percent', p_disc, 'vat_rate', p_rate, 'line_total', p_qty * p_price * (1 - p_disc / 100),
    'total', p_qty * p_price * (1 - p_disc / 100), 'warehouse_id', '00000000-0000-0000-0a7e-0000000000e1')
$$;
create or replace function pg_temp.draft(p_customer uuid, p_items jsonb, p_extra jsonb default '{}'::jsonb)
returns uuid language sql as $$
  select (public.save_sales_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('customer_id', p_customer, 'doc_date', public.document_today()::text,
      'subtotal', 63, 'vat_total', 11.34, 'total_amount', 74.34, 'paid_amount', 0, 'remaining_balance', 74.34) || p_extra,
    'items', p_items, 'payments', '[]'::jsonb)) ->> 'sale_id')::uuid
$$;
-- 'total / vat / net / mode / reason' of a sale.
create or replace function pg_temp.head(p uuid) returns text language sql as $$
  select trim_scale(total_amount) || ' / ' || trim_scale(vat_total) || ' / ' || trim_scale(subtotal_amount) || ' / ' || vat_mode
         || ' / ' || coalesce(vat_override_reason, '-')
  from public.sales where id = p
$$;
-- The error message of a statement, or 'ok'.
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return split_part(sqlerrm, ':', 1);
end $$;
create or replace function pg_temp.lines_of(p uuid) returns text language sql as $$
  select string_agg(c.code || ':' || trim_scale(l.debit) || '/' || trim_scale(l.credit), ',' order by l.debit desc, c.code)
  from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
  join public.chart_of_accounts c on c.id = l.coa_id
  where e.document_id = p and e.source_type = 'invoice' and e.reversal_of is null
$$;

create temp table vatu_ids (k text primary key, id uuid);

-- 1. Setting off: the client's totals are stored as sent, as before.
do $$
declare v uuid;
begin
  if public.vat_unified_enabled() then raise exception 'FAIL setting on by default'; end if;
  if (public.vat_unified_settings() ->> 'enabled')::boolean then raise exception 'FAIL settings say enabled'; end if;
  v := pg_temp.draft('00000000-0000-0000-0a7e-0000000000c1', jsonb_build_array(pg_temp.line(1, 63, 18)));
  if (select trim_scale(total_amount) || '/' || trim_scale(vat_total) || '/' || vat_mode from public.sales where id = v) <> '74.34/11.34/none' then
    raise exception 'FAIL off: client totals not kept (%)', pg_temp.head(v);
  end if;
  -- A VAT-0 line for a legal buyer is not checked while off.
  if pg_temp.err(format('select pg_temp.draft(%L, %L)', '00000000-0000-0000-0a7e-0000000000c2', jsonb_build_array(pg_temp.line(1, 10, 0)))) <> 'ok' then
    raise exception 'FAIL off: VAT 0 refused';
  end if;
end $$;

-- 2. Setting on (and VAT_GL on, to see the ledger).
-- Prices with VAT inside, as VAT-U1 shipped (VAT-U5 made "without VAT" the default; vat_invoice_level.sql tests that).
insert into public.company_settings (company_name, vat_unified_enabled, vat_gl_enabled, sales_price_includes_vat) values ('VATU test', true, true, true);

do $$
declare v uuid; s jsonb;
begin
  if not public.vat_unified_enabled() then raise exception 'FAIL setting not read'; end if;
  s := public.vat_unified_settings();
  if s <> '{"enabled": true, "rate": 18, "price_includes_vat": true, "can_change_vat": true}'::jsonb then
    raise exception 'FAIL admin settings %', s;
  end if;

  -- SS-2026-00039 the right way: 63 includes the VAT, whatever totals the client sends.
  v := pg_temp.draft('00000000-0000-0000-0a7e-0000000000c1', jsonb_build_array(pg_temp.line(1, 63, 18)));
  if pg_temp.head(v) <> '63 / 9.61 / 53.39 / inclusive / -' then raise exception 'FAIL 63 inclusive: %', pg_temp.head(v); end if;
  if (select is_official or vat_amount <> 9.61 or grand_total <> 63 or remaining_balance <> 63 or vat_rate <> 18 from public.sales where id = v) then
    raise exception 'FAIL mirrors of 63';
  end if;
  perform public.post_sales_invoice_draft(v);
  if pg_temp.lines_of(v) <> '211.01:63/0,521.01:0/9.61,601.01:0/53.39' then raise exception 'FAIL 63 ledger: %', pg_temp.lines_of(v); end if;
  insert into vatu_ids values ('posted63', v);

  -- Line discount 10 %, global discount 10, paid delivery 5, a second line: the VAT follows each share.
  -- Gross 110, discounts 10 + 10, total 95; bases 81 and 9 → 12.36 + 1.37, delivery 5 → 0.76; VAT 14.49.
  v := pg_temp.draft('00000000-0000-0000-0a7e-0000000000c1',
         jsonb_build_array(pg_temp.line(2, 50, 18, 10), pg_temp.line(1, 10, 18)),
         '{"discount_total": 20, "delivery_type": "paid", "delivery_fee": 5}'::jsonb);
  if pg_temp.head(v) <> '95 / 14.49 / 80.51 / inclusive / -' then raise exception 'FAIL discounts and delivery: %', pg_temp.head(v); end if;
  if (select subtotal <> 110 or discount_total <> 20 from public.sales where id = v) then raise exception 'FAIL subtotal / discount_total'; end if;

  -- VAT 0 on one line by an admin, with a reason: only the other line carries VAT.
  v := pg_temp.draft('00000000-0000-0000-0a7e-0000000000c1',
         jsonb_build_array(pg_temp.line(1, 59, 18), pg_temp.line(1, 20, 0)), '{"vat_override_reason": "İxrac"}'::jsonb);
  if pg_temp.head(v) <> '79 / 9 / 70 / inclusive / İxrac' then raise exception 'FAIL one line VAT 0: %', pg_temp.head(v); end if;
  -- The whole invoice without VAT.
  v := pg_temp.draft('00000000-0000-0000-0a7e-0000000000c1', jsonb_build_array(pg_temp.line(1, 20, 0)), '{"vat_override_reason": "ƏDV-siz"}'::jsonb);
  if pg_temp.head(v) <> '20 / 0 / 20 / none / ƏDV-siz' then raise exception 'FAIL no VAT: %', pg_temp.head(v); end if;
  -- A reason sent with full VAT is not kept.
  v := pg_temp.draft('00000000-0000-0000-0a7e-0000000000c1', jsonb_build_array(pg_temp.line(1, 11.8, 18)), '{"vat_override_reason": "x"}'::jsonb);
  if pg_temp.head(v) <> '11.8 / 1.8 / 10 / inclusive / -' then raise exception 'FAIL reason kept without lower VAT: %', pg_temp.head(v); end if;

  -- Refusals: no reason; a legal buyer (even for an admin); a rate that is neither 18 nor 0.
  if pg_temp.err(format('select pg_temp.draft(%L, %L)', '00000000-0000-0000-0a7e-0000000000c1', jsonb_build_array(pg_temp.line(1, 10, 0))))
     <> 'vat_reason_required' then raise exception 'FAIL VAT 0 without a reason accepted'; end if;
  if pg_temp.err(format('select pg_temp.draft(%L, %L, %L)', '00000000-0000-0000-0a7e-0000000000c2', jsonb_build_array(pg_temp.line(1, 10, 0)),
       '{"vat_override_reason": "x"}')) <> 'vat_required_legal' then raise exception 'FAIL VAT 0 for a legal buyer accepted'; end if;
  if pg_temp.err(format('select pg_temp.draft(%L, %L)', '00000000-0000-0000-0a7e-0000000000c1', jsonb_build_array(pg_temp.line(1, 10, 7))))
     <> 'vat_rate_invalid' then raise exception 'FAIL VAT 7 accepted'; end if;
  -- A legal buyer with the company rate is fine.
  v := pg_temp.draft('00000000-0000-0000-0a7e-0000000000c2', jsonb_build_array(pg_temp.line(2, 59, 18)));
  if pg_temp.head(v) <> '118 / 18 / 100 / inclusive / -' then raise exception 'FAIL legal buyer: %', pg_temp.head(v); end if;
end $$;

-- 3. A seller (can_create_invoice, no can_change_vat): full VAT yes, VAT 0 no.
select pg_temp.as_user('00000000-0000-0000-0a7e-00000000000b');
do $$
declare v uuid;
begin
  if (public.vat_unified_settings() ->> 'can_change_vat')::boolean then raise exception 'FAIL seller may change VAT'; end if;
  v := pg_temp.draft('00000000-0000-0000-0a7e-0000000000c1', jsonb_build_array(pg_temp.line(1, 63, 18)));
  if pg_temp.head(v) <> '63 / 9.61 / 53.39 / inclusive / -' then raise exception 'FAIL seller draft: %', pg_temp.head(v); end if;
  if pg_temp.err(format('select pg_temp.draft(%L, %L, %L)', '00000000-0000-0000-0a7e-0000000000c1', jsonb_build_array(pg_temp.line(1, 10, 0)),
       '{"vat_override_reason": "x"}')) <> 'vat_change_forbidden' then raise exception 'FAIL seller set VAT 0'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0a7e-00000000000a');

-- 4. Amending a posted invoice goes through the same recompute: 63 → 2 × 63 = 126, VAT 19.22.
do $$
declare v uuid := (select id from vatu_ids where k = 'posted63');
begin
  perform public.amend_posted_sales_invoice(v, jsonb_build_object(
    'header', jsonb_build_object('customer_id', '00000000-0000-0000-0a7e-0000000000c1', 'subtotal', 126, 'vat_total', 22.68, 'total_amount', 148.68),
    'items', jsonb_build_array(pg_temp.line(2, 63, 18)), 'payments', '[]'::jsonb), 'VATU amend');
  if pg_temp.head(v) <> '126 / 19.22 / 106.78 / inclusive / -' then raise exception 'FAIL amend: %', pg_temp.head(v); end if;
  if (select coalesce(sum(l.credit - l.debit), 0) from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
      join public.chart_of_accounts c on c.id = l.coa_id where e.document_id = v and e.source_type = 'invoice' and c.code = '521.01') <> 19.22 then
    raise exception 'FAIL amend ledger 521.01 is not 19.22';
  end if;
end $$;

-- 5. Prices without VAT: VAT on top.
update public.company_settings set sales_price_includes_vat = false;
do $$
declare v uuid;
begin
  v := pg_temp.draft('00000000-0000-0000-0a7e-0000000000c1', jsonb_build_array(pg_temp.line(1, 63, 18)));
  if pg_temp.head(v) <> '74.34 / 11.34 / 63 / exclusive / -' then raise exception 'FAIL exclusive: %', pg_temp.head(v); end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
