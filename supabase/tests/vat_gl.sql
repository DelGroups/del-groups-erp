-- Checks supabase/migrations/20261213100000_vat_gl_split.sql (VAT-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Setting off (default): sales and purchase invoices post their grand total exactly as before (and the
-- current behaviour is pinned: an exclusive purchase puts total incl. VAT on 205.01 while its FIFO layer is
-- net; an inclusive one has a gross layer). Setting on: sale Dt 211.01 total / Kt 601.01 net / Kt 521.01
-- VAT; purchase Dt 205.01 net / Dt 241.01 VAT / Kt 531.01 total; inclusive purchases get net layers and
-- the sale of their goods a net COGS; cancels mirror the VAT lines; no VAT (none / exempt / non-official)
-- posts no VAT line; imports keep customs VAT on 241.01; vat_gl_history_gap() reports doc vs ledger.

begin;

-- Other tests re-apply COA-2 (20261210100000), which redefines the two invoice journals without the VAT
-- branch: apply this migration again first (this also checks it runs twice).
set local client_min_messages = warning;
\ir ../migrations/20261213100000_vat_gl_split.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0a71-00000000000a', 'vat1-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0a71-00000000000b', 'vat1-n@example.test', '{"full_name": "Nəsimi Heç"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0a71-0000000000f1', 'VAT1 nobody', '{}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0a71-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0a71-0000000000f1', is_active = true
where id = '00000000-0000-0000-0a71-00000000000b';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0a71-0000000000e1', 'VAT1-W', 'VAT1 anbar', false, now()) on conflict (id) do nothing;
insert into public.accounts (id, code, name, type, balance) values
  ('00000000-0000-0000-0a71-0000000000a1', 'VAT1-K', 'VAT1 Kassa', 'Kassa', 10000) on conflict (id) do nothing;
insert into public.customers (id, full_name) values ('00000000-0000-0000-0a71-0000000000c1', 'VAT1 customer') on conflict (id) do nothing;
insert into public.suppliers (id, full_name, entity_type) values
  ('00000000-0000-0000-0a71-0000000000d1', 'VAT1 supplier', 'legal'),
  ('00000000-0000-0000-0a71-0000000000d2', 'VAT1 gömrük', 'legal')
on conflict (id) do nothing;
-- S sold from stock (layer 5), X/I bought with the setting off, Y/J bought with it on, E exempt purchase.
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0a71-000000000001', 'VAT1-S', 'VAT1 sold', 0, 5, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0a71-000000000002', 'VAT1-X', 'VAT1 excl off', 0, 0, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0a71-000000000003', 'VAT1-I', 'VAT1 incl off', 0, 0, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0a71-000000000004', 'VAT1-Y', 'VAT1 excl on', 0, 0, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0a71-000000000005', 'VAT1-J', 'VAT1 incl on', 0, 0, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0a71-000000000006', 'VAT1-E', 'VAT1 exempt', 0, 0, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0a71-000000000007', 'VAT1-C', 'VAT1 cancelled', 0, 0, false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
select public.adjust_warehouse_stock('00000000-0000-0000-0a71-000000000001', '00000000-0000-0000-0a71-0000000000e1', 100);
select public.create_inventory_batch('00000000-0000-0000-0a71-000000000001', gen_random_uuid(), 'test_in', 5, 100);

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
select pg_temp.as_user('00000000-0000-0000-0a71-00000000000a');

-- Posts a sales invoice: p_qty × p_price of S, VAT p_vat on top (vat_total, as the form sends it).
create or replace function pg_temp.sale(p_qty numeric, p_price numeric, p_vat numeric, p_product uuid default '00000000-0000-0000-0a71-000000000001')
returns uuid language plpgsql as $$
declare v uuid;
begin
  v := (public.save_sales_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('customer_id', '00000000-0000-0000-0a71-0000000000c1', 'doc_date', public.document_today()::text,
      'subtotal', p_qty * p_price, 'vat_total', p_vat, 'total_amount', p_qty * p_price + p_vat,
      'paid_amount', 0, 'remaining_balance', p_qty * p_price + p_vat),
    'items', jsonb_build_array(jsonb_build_object('product_id', p_product, 'product_name', 'VAT1', 'quantity', p_qty,
      'unit_price', p_price, 'line_total', p_qty * p_price, 'total', p_qty * p_price, 'warehouse_id', '00000000-0000-0000-0a71-0000000000e1')),
    'payments', '[]'::jsonb)) ->> 'sale_id')::uuid;
  perform public.post_sales_invoice_draft(v);
  return v;
end $$;

-- Posts a purchase invoice: p_qty × p_price of p_product, mode p_mode, VAT p_vat, total p_total.
create or replace function pg_temp.purchase(p_no text, p_product uuid, p_qty numeric, p_price numeric, p_mode text, p_vat numeric, p_total numeric)
returns uuid language plpgsql as $$
declare v uuid;
begin
  v := (public.save_purchase_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0a71-0000000000d1', 'doc_date', public.document_today()::text,
      'warehouse_id', '00000000-0000-0000-0a71-0000000000e1', 'invoice_number', p_no, 'total_amount', p_total, 'paid_amount', 0,
      'debt_amount', p_total, 'is_official', p_mode <> 'none', 'vat_mode', p_mode, 'subtotal_amount', p_total - p_vat,
      'vat_rate', 18, 'vat_amount', p_vat, 'grand_total', p_total),
    'items', jsonb_build_array(jsonb_build_object('product_id', p_product, 'product_name', p_no, 'quantity', p_qty, 'unit_price', p_price, 'total', p_qty * p_price)),
    'payments', '[]'::jsonb
  )) ->> 'purchase_id')::uuid;
  perform public.post_purchase_invoice_draft(v);
  return v;
end $$;

-- The original journal of a document: 'code:debit/credit,...'.
create or replace function pg_temp.lines_of(p uuid) returns text language sql as $$
  select string_agg(c.code || ':' || trim_scale(l.debit) || '/' || trim_scale(l.credit), ',' order by l.debit desc, c.code)
  from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
  join public.chart_of_accounts c on c.id = l.coa_id
  where e.document_id = p and e.source_type in ('invoice', 'bill') and e.reversal_of is null
$$;
-- Net debit − credit of a document's invoice/bill journals (originals and reversals) on one code.
create or replace function pg_temp.net(p uuid, p_code text) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0)
  from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
  join public.chart_of_accounts c on c.id = l.coa_id
  where e.document_id = p and e.source_type in ('invoice', 'bill') and c.code = p_code
$$;
create or replace function pg_temp.layer(p uuid) returns numeric language sql as $$
  select trim_scale(unit_cost) from public.inventory_batches where document_type = 'purchase' and document_id = p
$$;
create or replace function pg_temp.balanced() returns void language plpgsql as $$
declare v text;
begin
  select string_agg(e.id::text, ', ') into v from public.journal_entries e
  where exists (select 1 from public.journal_entry_lines l where l.journal_entry_id = e.id)
    and (select sum(debit) - sum(credit) from public.journal_entry_lines l where l.journal_entry_id = e.id) <> 0;
  if v is not null then raise exception 'FAIL unbalanced entries: %', v; end if;
end $$;

create temp table vat1_ids (k text primary key, id uuid);

-- 1. Setting off (default): today's postings, and today's FIFO layers.
do $$
declare v uuid; v_x uuid; v_i uuid;
begin
  if public.vat_gl_enabled() then raise exception 'FAIL setting on by default'; end if;
  if (select count(*) from public.gl_account_roles r join public.chart_of_accounts c on c.id = r.coa_id
      where (r.role_key, c.code) in (('vat_input', '241.01'), ('vat_output', '521.01'))) <> 2 then
    raise exception 'FAIL vat roles not on 241.01 / 521.01';
  end if;

  v := pg_temp.sale(2, 50, 18);
  if pg_temp.lines_of(v) <> '211.01:118/0,601.01:0/118' then raise exception 'FAIL off sale: %', pg_temp.lines_of(v); end if;

  -- Exclusive: prices net, GL takes the grand total (VAT inside 205.01), the layer is net.
  v_x := pg_temp.purchase('VAT1-PX', '00000000-0000-0000-0a71-000000000002', 10, 10, 'exclusive', 18, 118);
  if pg_temp.lines_of(v_x) <> '205.01:118/0,531.01:0/118' then raise exception 'FAIL off exclusive purchase: %', pg_temp.lines_of(v_x); end if;
  if pg_temp.layer(v_x) <> 10 then raise exception 'FAIL off exclusive layer % (expected net 10)', pg_temp.layer(v_x); end if;
  -- Inclusive: prices gross, GL and layer both gross.
  v_i := pg_temp.purchase('VAT1-PI', '00000000-0000-0000-0a71-000000000003', 10, 11.8, 'inclusive', 18, 118);
  if pg_temp.lines_of(v_i) <> '205.01:118/0,531.01:0/118' then raise exception 'FAIL off inclusive purchase: %', pg_temp.lines_of(v_i); end if;
  if pg_temp.layer(v_i) <> 11.8 then raise exception 'FAIL off inclusive layer % (expected gross 11.8)', pg_temp.layer(v_i); end if;
  insert into vat1_ids values ('off_sale', v), ('off_px', v_x), ('off_pi', v_i);
end $$;

-- 2. Setting on.
insert into public.company_settings (company_name, vat_gl_enabled) values ('VAT1 test', true);

do $$
declare v uuid; v2 uuid; v_y uuid; v_j uuid; v_e uuid; v_n uuid; v_c uuid; v_entry uuid; v_again uuid;
begin
  if not public.vat_gl_enabled() then raise exception 'FAIL setting not read'; end if;

  -- Sale with VAT.
  v := pg_temp.sale(2, 50, 18);
  if pg_temp.lines_of(v) <> '211.01:118/0,521.01:0/18,601.01:0/100' then raise exception 'FAIL on sale: %', pg_temp.lines_of(v); end if;
  -- Not official / exempt: no VAT on the invoice, no VAT line.
  v2 := pg_temp.sale(1, 40, 0);
  if pg_temp.lines_of(v2) <> '211.01:40/0,601.01:0/40' then raise exception 'FAIL on sale without VAT: %', pg_temp.lines_of(v2); end if;

  -- Purchase exclusive: net to inventory, VAT to 241.01; the layer stays net.
  v_y := pg_temp.purchase('VAT1-PY', '00000000-0000-0000-0a71-000000000004', 10, 10, 'exclusive', 18, 118);
  if pg_temp.lines_of(v_y) <> '205.01:100/0,241.01:18/0,531.01:0/118' then raise exception 'FAIL on exclusive purchase: %', pg_temp.lines_of(v_y); end if;
  if pg_temp.layer(v_y) <> 10 then raise exception 'FAIL on exclusive layer %', pg_temp.layer(v_y); end if;
  -- Purchase inclusive: same lines; the gross layer 11.8 becomes net 10.
  v_j := pg_temp.purchase('VAT1-PJ', '00000000-0000-0000-0a71-000000000005', 10, 11.8, 'inclusive', 18, 118);
  if pg_temp.lines_of(v_j) <> '205.01:100/0,241.01:18/0,531.01:0/118' then raise exception 'FAIL on inclusive purchase: %', pg_temp.lines_of(v_j); end if;
  if pg_temp.layer(v_j) <> 10 then raise exception 'FAIL on inclusive layer % (expected net 10)', pg_temp.layer(v_j); end if;
  -- A repeated journal call returns the same entry and leaves the layer alone.
  select id into v_entry from public.journal_entries where document_id = v_j and source_type = 'bill';
  v_again := public.post_purchase_bill_gl_journal(v_j, 'VAT1-PJ', 118, '00000000-0000-0000-0a71-0000000000d1',
    (select idempotency_key from public.journal_entries where id = v_entry));
  if v_again <> v_entry or pg_temp.layer(v_j) <> 10 then raise exception 'FAIL repeated purchase journal (% / layer %)', v_again, pg_temp.layer(v_j); end if;

  -- Exempt (VAT 0) and "none" with a stray VAT amount: no VAT line, everything to inventory.
  v_e := pg_temp.purchase('VAT1-PE', '00000000-0000-0000-0a71-000000000006', 5, 20, 'exclusive', 0, 100);
  if pg_temp.lines_of(v_e) <> '205.01:100/0,531.01:0/100' then raise exception 'FAIL on exempt purchase: %', pg_temp.lines_of(v_e); end if;
  v_n := pg_temp.purchase('VAT1-PN', '00000000-0000-0000-0a71-000000000006', 5, 20, 'none', 18, 100);
  if pg_temp.lines_of(v_n) <> '205.01:100/0,531.01:0/100' then raise exception 'FAIL on purchase without VAT mode: %', pg_temp.lines_of(v_n); end if;

  -- Selling J's goods costs the net layer: 3 × 10.
  v := pg_temp.sale(3, 20, 10.8, '00000000-0000-0000-0a71-000000000005');
  if (select coalesce(sum(l.debit), 0) from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
      join public.chart_of_accounts c on c.id = l.coa_id where e.document_id = v and e.source_type = 'sale_cogs' and c.code = '701.01') <> 30 then
    raise exception 'FAIL COGS of net layers is not 30';
  end if;
  if pg_temp.lines_of(v) <> '211.01:70.8/0,521.01:0/10.8,601.01:0/60' then raise exception 'FAIL on sale of J: %', pg_temp.lines_of(v); end if;

  -- Cancels mirror every line, VAT included: each account nets to zero.
  v_c := pg_temp.sale(1, 100, 18);
  perform public.cancel_sales_invoice_atomic(v_c, 'VAT1 sale cancel');
  if pg_temp.net(v_c, '211.01') <> 0 or pg_temp.net(v_c, '601.01') <> 0 or pg_temp.net(v_c, '521.01') <> 0 then
    raise exception 'FAIL sale cancel did not mirror the VAT lines';
  end if;
  if (select count(*) from public.journal_entry_lines l join public.journal_entries e on e.id = l.journal_entry_id
      join public.chart_of_accounts c on c.id = l.coa_id
      where e.document_id = v_c and e.reversal_of is not null and c.code = '521.01' and l.debit = 18) <> 1 then
    raise exception 'FAIL sale cancel has no Dt 521.01 18';
  end if;
  v_c := pg_temp.purchase('VAT1-PC', '00000000-0000-0000-0a71-000000000007', 4, 11.8, 'inclusive', 7.2, 47.2);
  if pg_temp.lines_of(v_c) <> '205.01:40/0,241.01:7.2/0,531.01:0/47.2' then raise exception 'FAIL on purchase to cancel: %', pg_temp.lines_of(v_c); end if;
  perform public.cancel_purchase_invoice_atomic(v_c, 'VAT1 purchase cancel');
  if pg_temp.net(v_c, '205.01') <> 0 or pg_temp.net(v_c, '241.01') <> 0 or pg_temp.net(v_c, '531.01') <> 0 then
    raise exception 'FAIL purchase cancel did not mirror the VAT lines';
  end if;

  insert into vat1_ids values ('on_sale', v), ('on_py', v_y), ('on_pj', v_j);
  perform pg_temp.balanced();
end $$;

-- 3. Imports: customs VAT and VAT on local costs go to 241.01 with the setting on, as before.
select public.import_shipment_save_draft(
  null,
  '{"supplier_id": "00000000-0000-0000-0a71-0000000000d1", "currency_code": "AZN", "invoice_no": "INV-VAT1-1", "invoice_date": "2026-10-01", "invoice_rate": 1, "default_warehouse_id": "00000000-0000-0000-0a71-0000000000e1"}',
  '[{"position": 0, "product_id": "00000000-0000-0000-0a71-000000000002", "qty_purchase_unit": 10, "qty_stock_unit": 10, "unit_price_fc": 10}]',
  '[{"position": 0, "cost_type": "customs_vat", "amount": 36, "currency_code": "AZN", "rate_to_azn": 1, "is_capitalized": false, "split_method": "by_value", "partner_id": "00000000-0000-0000-0a71-0000000000d2"},
    {"position": 1, "cost_type": "freight_local", "amount": 50, "currency_code": "AZN", "rate_to_azn": 1, "vat_amount_azn": 9, "is_capitalized": true, "split_method": "by_value", "paid_now": true, "cash_account_id": "00000000-0000-0000-0a71-0000000000a1"}]',
  '[{"cost_position": 1, "line_position": 0, "amount_azn": 50}]',
  '00000000-0000-0000-0a71-00000000000a');
do $$
declare v_id uuid := (select id from public.import_shipments where invoice_no = 'INV-VAT1-1');
begin
  perform public.confirm_import_shipment(v_id, null, 'vat1-import-confirm');
  if (select coalesce(sum(l.debit - l.credit), 0) from public.journal_entries e join public.journal_entry_lines l on l.journal_entry_id = e.id
      join public.chart_of_accounts c on c.id = l.coa_id where e.document_id = v_id and c.code = '241.01') <> 45 then
    raise exception 'FAIL import VAT on 241.01 is not 36 + 9';
  end if;
  perform pg_temp.balanced();
end $$;

-- 4. vat_gl_history_gap(): the off sale (18) and off purchases (18 + 18) are the gap; the on ones match.
do $$
declare r record;
begin
  select * into r from public.vat_gl_history_gap() where month = date_trunc('month', public.document_today())::date;
  if r is null then raise exception 'FAIL no row for this month'; end if;
  -- Output: posted sales VAT 18 (off) + 18 + 10.8 (on); the cancelled one is not posted. Ledger: 18 + 10.8.
  if r.doc_output_vat - r.gl_output_vat <> r.output_gap or r.output_gap <> 18 then
    raise exception 'FAIL output gap % (doc %, gl %)', r.output_gap, r.doc_output_vat, r.gl_output_vat;
  end if;
  if r.gl_output_vat <> 28.8 then raise exception 'FAIL gl output %', r.gl_output_vat; end if;
  -- Input: off X 18 + I 18 (not in GL), on Y 18 + J 18 (in GL). Stray VAT on 'none' is not counted.
  if r.input_gap <> 36 or r.gl_input_vat <> 36 then
    raise exception 'FAIL input gap % / gl %', r.input_gap, r.gl_input_vat;
  end if;
  -- The whole of 241.01 (every month, every source) also has the import's 45, outside the bill column.
  if (select sum(gl_input_total) - sum(gl_input_vat) from public.vat_gl_history_gap()) < 45 then
    raise exception 'FAIL gl input total misses the import';
  end if;

  perform pg_temp.as_user('00000000-0000-0000-0a71-00000000000b');
  begin
    perform public.vat_gl_history_gap();
    raise exception 'FAIL history gap open without can_view_finance';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.as_user('00000000-0000-0000-0a71-00000000000a');
end $$;

-- 5. Privileges: helpers closed, the report and the switch readable by signed-in users.
do $$
begin
  if has_function_privilege('authenticated', 'public._vat_gl_net_purchase_layers(uuid,numeric)', 'execute')
     or has_function_privilege('authenticated', 'public._vat_gl_sale_vat(uuid,numeric)', 'execute')
     or has_function_privilege('authenticated', 'public._vat_gl_purchase_vat(uuid,numeric)', 'execute') then
    raise exception 'FAIL a VAT helper is open to authenticated';
  end if;
  if has_function_privilege('anon', 'public.vat_gl_history_gap()', 'execute') or has_function_privilege('anon', 'public.vat_gl_enabled()', 'execute') then
    raise exception 'FAIL open to anon';
  end if;
  if not has_function_privilege('authenticated', 'public.vat_gl_history_gap()', 'execute') then
    raise exception 'FAIL history gap not granted';
  end if;
end $$;

-- 6. Switching off again: back to the grand total.
update public.company_settings set vat_gl_enabled = false;
do $$
declare v uuid;
begin
  v := pg_temp.sale(2, 50, 18);
  if pg_temp.lines_of(v) <> '211.01:118/0,601.01:0/118' then raise exception 'FAIL off again: %', pg_temp.lines_of(v); end if;
end $$;

rollback;
select 'ALL CHECKS PASSED';
