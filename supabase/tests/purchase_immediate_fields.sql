-- Checks supabase/migrations/20261218100000_purchase_immediate_fields.sql (FIX-3) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- The clock is pinned at 2024-03-14 21:30 UTC = 2024-03-15 01:30 in Baku, and the session runs in UTC as
-- production does.
--   1. official : the immediate purchase (process_purchase_receipt_event) stores the official / VAT fields in
--                 the same call; without them it stores the defaults; a failing call leaves nothing behind
--   2. today    : without doc_date the invoice is dated today in Baku (2024-03-15, not the UTC 2024-03-14),
--                 and so is its generated number's year
--   3. mojibake : the default unit is 'Ədəd' and the messages read 'Ən azı ...'
--   4. raise    : the real code and text reach the caller in both purchase posting functions (was
--                 "RAISE option already specified: MESSAGE")

begin;

-- Load this migration again inside the transaction, so the checks see its definitions whatever ran before on
-- this database (rolled back with the rest).
\ir ../migrations/20261218100000_purchase_immediate_fields.sql

set local time zone 'UTC';

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0f03-00000000000a', 'fix3-a@example.test', '{"full_name": "Aysel Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0f03-00000000000a';
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0f03-00000000000a","role":"authenticated"}', true);

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0f03-0000000000e1', 'FIX3-W', 'FIX3 anbar', false, now()) on conflict (id) do nothing;
insert into public.suppliers (id, full_name) values
  ('00000000-0000-0000-0f03-0000000000d1', 'FIX3 təchizatçı') on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode) values
  ('00000000-0000-0000-0f03-000000000001', 'FIX3-P1', 'FIX3 məhsul', 0, 0, false, false, 'standard')
on conflict (id) do nothing;

-- Other tests close periods of their own; the fixture month stays open here.
delete from public.accounting_periods where period_year = 2024 and period_month = 3;

-- Runs p_sql and expects an error whose message is p_text; returns the SQLSTATE.
create or replace function pg_temp.expect_error(p_sql text, p_text text) returns text language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL no error, expected %: %', p_text, p_sql;
exception when others then
  if sqlerrm like 'FAIL no error%' then raise; end if;
  if sqlerrm <> p_text then
    raise exception 'FAIL expected "%", got "%" for %', p_text, sqlerrm, p_sql;
  end if;
  return sqlstate;
end;
$$;

create or replace function pg_temp.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if p_ok is distinct from true then raise exception 'FAIL %', p_what; end if;
end;
$$;

-- One immediate purchase: 10 x 10.00 net, VAT 18% on top when official.
create or replace function pg_temp.receipt(p_key text, p_header jsonb, p_items jsonb default null) returns jsonb language sql as $$
  select public.process_purchase_receipt_event(jsonb_build_object(
    'idempotency_key', p_key,
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0f03-0000000000d1', 'warehouse_id', '00000000-0000-0000-0f03-0000000000e1',
      'paid_amount', 0) || p_header,
    'items', coalesce(p_items, jsonb_build_array(
      jsonb_build_object('product_id', '00000000-0000-0000-0f03-000000000001', 'product_name', 'FIX3 məhsul', 'quantity', 10, 'unit_price', 10)))
  ));
$$;

-- ── The pinned clock ─────────────────────────────────────────────────────────
select pg_temp.check(
  (select prosrc from pg_proc where oid = 'public.document_today()'::regprocedure) ~ 'Asia/Baku',
  'document_today() is the Baku date');
create or replace function public.document_today() returns date language sql stable as $$
  select (timestamptz '2024-03-14 21:30:00+00' at time zone 'Asia/Baku')::date;
$$;
select pg_temp.check(public.document_today() = date '2024-03-15', 'pinned today');
select pg_temp.check(current_date <> date '2024-03-15', 'the session date is not the pinned date (UTC session)');

-- ── 1. official ──────────────────────────────────────────────────────────────
do $$
declare
  v_res jsonb;
  p public.purchases;
begin
  v_res := pg_temp.receipt('fix3-official', jsonb_build_object(
    'invoice_number', 'FIX3-PUR-1', 'doc_date', '2024-03-10', 'total_amount', 118, 'debt_amount', 118,
    'is_official', true, 'contract_id', null, 'vat_mode', 'exclusive', 'subtotal_amount', 100, 'vat_rate', 18, 'vat_amount', 18, 'grand_total', 118));
  select * into p from public.purchases where id = (v_res->>'purchase_id')::uuid;
  perform pg_temp.check(p.status = 'posted', 'the immediate purchase is posted');
  perform pg_temp.check(p.is_official and p.vat_mode = 'exclusive' and p.subtotal_amount = 100 and p.vat_rate = 18
    and p.vat_amount = 18 and p.grand_total = 118 and p.contract_id is null,
    format('official fields stored by the posting call itself: %s %s %s %s %s %s', p.is_official, p.vat_mode, p.subtotal_amount, p.vat_rate, p.vat_amount, p.grand_total));
  -- total_amount stays the posted total (paid + debt), the journal's amount.
  perform pg_temp.check(p.total_amount = 118 and p.paid_amount = 0 and p.debt_amount = 118, 'totals of the official purchase');
  perform pg_temp.check(p.doc_date = date '2024-03-10', 'an explicit doc_date is kept');
  perform pg_temp.check(exists (select 1 from public.journal_entries je where je.document_id = p.id)
    and not exists (select 1 from public.journal_entries je where je.document_id = p.id and je.entry_date <> date '2024-03-10'),
    'the posting journal carries the invoice date');

  -- Without the official keys: the column defaults, as save_purchase_invoice_draft stores them.
  v_res := pg_temp.receipt('fix3-plain', jsonb_build_object('invoice_number', 'FIX3-PUR-2', 'doc_date', '2024-03-10', 'total_amount', 100, 'debt_amount', 100));
  select * into p from public.purchases where id = (v_res->>'purchase_id')::uuid;
  perform pg_temp.check(not p.is_official and p.vat_mode = 'none' and p.vat_rate = 18 and p.vat_amount = 0
    and p.subtotal_amount is null and p.grand_total is null and p.contract_id is null, 'defaults without the official keys');
end $$;

-- A call that fails (invalid vat_mode) leaves no purchase, no line, no stock and no journal.
do $$
declare
  v_before record;
  v_state text;
begin
  select (select count(*) from public.purchases) as pur, (select count(*) from public.purchase_items) as items,
         (select count(*) from public.journal_entries) as je, (select count(*) from public.inventory_batches) as batches
    into v_before;
  begin
    perform pg_temp.receipt('fix3-bad', jsonb_build_object('invoice_number', 'FIX3-PUR-BAD', 'total_amount', 118, 'debt_amount', 118,
      'is_official', true, 'vat_mode', 'half', 'vat_amount', 18, 'grand_total', 118));
    raise exception 'FAIL an invalid vat_mode was accepted';
  exception when check_violation then v_state := sqlstate;
  end;
  perform pg_temp.check(v_state = '23514', 'check_violation for the invalid vat_mode');
  perform pg_temp.check(
    (select count(*) from public.purchases) = v_before.pur and (select count(*) from public.purchase_items) = v_before.items
    and (select count(*) from public.journal_entries) = v_before.je and (select count(*) from public.inventory_batches) = v_before.batches
    and not exists (select 1 from public.purchases where invoice_number = 'FIX3-PUR-BAD'),
    'a failed immediate purchase leaves nothing half-done');
end $$;

-- ── 2. today ─────────────────────────────────────────────────────────────────
do $$
declare
  v_res jsonb;
  p public.purchases;
begin
  v_res := pg_temp.receipt('fix3-today', jsonb_build_object('total_amount', 100, 'debt_amount', 100));
  select * into p from public.purchases where id = (v_res->>'purchase_id')::uuid;
  perform pg_temp.check(p.doc_date = date '2024-03-15', format('doc_date without a date is Baku today (got %s)', p.doc_date));
  perform pg_temp.check(p.invoice_number like 'PUR-2024-%', format('generated number uses the Baku year (%s)', p.invoice_number));
  -- (Its journal is not checked here: only document_today() is pinned, not now(), so a document dated "today"
  -- gets the real clock's timestamp. Section 1 checks the journal date of a dated purchase.)
end $$;

-- ── 3. mojibake ──────────────────────────────────────────────────────────────
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.receipt('fix3-unit', jsonb_build_object('invoice_number', 'FIX3-PUR-3', 'doc_date', '2024-03-10', 'total_amount', 100, 'debt_amount', 100));
  perform pg_temp.check((select unit from public.purchase_items where purchase_id = (v_res->>'purchase_id')::uuid) = 'Ədəd', 'default unit Ədəd');
  perform pg_temp.check(
    position(convert_from('\xc386'::bytea, 'UTF8') || chr(143) in (select prosrc from pg_proc where oid = 'public.process_purchase_receipt_event(jsonb)'::regprocedure)) = 0,
    'no broken Ə left in process_purchase_receipt_event');
end $$;

-- ── 4. raise ─────────────────────────────────────────────────────────────────
select pg_temp.check(
  pg_temp.expect_error($q$select pg_temp.receipt('fix3-empty', '{"total_amount": 10, "debt_amount": 10}', '[]'::jsonb)$q$,
                       'items_required: Ən azı bir məhsul tələb olunur') = '22023',
  'items_required with its SQLSTATE');
select pg_temp.check(
  pg_temp.expect_error($q$select public.post_purchase_invoice_draft('00000000-0000-0000-0f03-0000000000ff')$q$,
                       'purchase_not_found: Alış sənədi tapılmadı') = 'P0002',
  'purchase_not_found with its SQLSTATE');
do $$
declare
  f text;
begin
  foreach f in array array['process_purchase_receipt_event(jsonb)', 'post_purchase_invoice_draft(uuid)'] loop
    perform pg_temp.check(
      (select prosrc from pg_proc where oid = ('public.' || f)::regprocedure) !~* 'RAISE\s+EXCEPTION\s+''[a-z_]+''\s+USING[^;]*MESSAGE\s*=',
      'no broken RAISE left in ' || f);
  end loop;
end $$;

rollback;
select 'ALL CHECKS PASSED';
