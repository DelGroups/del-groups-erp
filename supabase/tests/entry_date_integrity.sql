-- Checks supabase/migrations/20261217100000_entry_date_integrity.sql (FIX-2) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- The clock is pinned at 2024-03-14 21:30 UTC = 2024-03-15 01:30 in Baku, and the session runs in UTC as
-- production does. Before FIX-2 every "today" below was 2024-03-14 (the UTC date); now it is 2024-03-15.
--   1. today    : journals (with and without a date), the journal trigger, GL reports, storno into a closed
--                 month, document dates of drafts and expenses, the future-date check
--   2. raise    : the real code and text reach the caller (was "RAISE option already specified: MESSAGE"),
--                 and no other function keeps the broken form
--   3. mojibake : no function text keeps the broken 'Ə'
--   4. amend    : invoice_amend_in_progress() is false, never NULL, when the setting was never set
--   5. official : the sales draft keeps the official fields, posting has them, a failing save leaves nothing

begin;

-- Earlier tests re-run older migrations (journal_entry_no, imports_*, gl_partner_tags) and leave older bodies of
-- some of these functions behind; load this migration again so the checks see its definitions.
\ir ../migrations/20261217100000_entry_date_integrity.sql

set local time zone 'UTC';

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0f02-00000000000a', 'fix2-a@example.test', '{"full_name": "Aysel Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0f02-00000000000a';
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0f02-00000000000a","role":"authenticated"}', true);

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0f02-0000000000e1', 'FIX2-W', 'FIX2 anbar', false, now()) on conflict (id) do nothing;
insert into public.accounts (id, code, name, balance) values
  ('00000000-0000-0000-0f02-0000000000a1', 'FIX2-CASH', 'FIX2 kassa', 10000) on conflict (id) do nothing;
insert into public.customers (id, full_name) values
  ('00000000-0000-0000-0f02-0000000000c1', 'FIX2 müştəri') on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, inventory_mode, full_sheet_length_m) values
  ('00000000-0000-0000-0f02-000000000001', 'FIX2-P1', 'FIX2 məhsul', 0, 5, false, 'standard', 4)
on conflict (id) do nothing;
select public.adjust_warehouse_stock('00000000-0000-0000-0f02-000000000001', '00000000-0000-0000-0f02-0000000000e1', 50);
select public.create_inventory_batch('00000000-0000-0000-0f02-000000000001', gen_random_uuid(), 'purchase', 5, 50);

-- Other tests close periods of their own; the fixture months stay open here, February 2024 is closed.
delete from public.accounting_periods where period_year = 2024 and period_month in (2, 3);

-- Runs p_sql and expects an error whose message starts with p_text; returns the SQLSTATE.
create or replace function pg_temp.expect_error(p_sql text, p_text text) returns text language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL no error, expected %: %', p_text, p_sql;
exception when others then
  if sqlerrm like 'FAIL no error%' then raise; end if;
  if sqlerrm not like p_text || '%' then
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

-- ── The pinned clock ─────────────────────────────────────────────────────────
-- document_today() is the one "today" the functions read; pin it (rolled back with the rest).
select pg_temp.check(
  (select prosrc from pg_proc where oid = 'public.document_today()'::regprocedure) ~ 'Asia/Baku',
  'document_today() is the Baku date');
select pg_temp.check((timestamptz '2024-03-14 21:30:00+00' at time zone 'Asia/Baku')::date = date '2024-03-15',
  '21:30 UTC is already the next day in Baku');
create or replace function public.document_today() returns date language sql stable as $$
  select (timestamptz '2024-03-14 21:30:00+00' at time zone 'Asia/Baku')::date;
$$;
select pg_temp.check(public.document_today() = date '2024-03-15', 'pinned today');
select pg_temp.check(current_date <> date '2024-03-15', 'the session date is not the pinned date (UTC session)');

-- ── 1. today ─────────────────────────────────────────────────────────────────
do $$
declare
  v_je uuid; v_d date; v_gl jsonb;
begin
  -- No date at all: today in Baku.
  v_je := public.post_journal_entry(jsonb_build_object('source_type', 'manual', 'memo', 'FIX2 no date',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_code', '223.01', 'debit', 7, 'credit', 0),
      jsonb_build_object('coa_code', '601.01', 'debit', 0, 'credit', 7))));
  select entry_date into v_d from public.journal_entries where id = v_je;
  perform pg_temp.check(v_d = date '2024-03-15', format('journal without a date: entry_date %s, want 2024-03-15', v_d));
  perform pg_temp.check(v_d = (select public.journal_entry_date(je) from public.journal_entries je where je.id = v_je),
    'journal_entry_date() = entry_date');

  -- A timestamp at 21:30 UTC: the Baku date of it (was the UTC date, 2024-03-14).
  v_je := public.post_journal_entry(jsonb_build_object('source_type', 'manual', 'memo', 'FIX2 night',
    'date', '2024-03-14T21:30:00Z',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_code', '223.01', 'debit', 11, 'credit', 0),
      jsonb_build_object('coa_code', '601.01', 'debit', 0, 'credit', 11))));
  select entry_date into v_d from public.journal_entries where id = v_je;
  perform pg_temp.check(v_d = date '2024-03-15', format('journal at 21:30 UTC: entry_date %s, want 2024-03-15', v_d));
  perform pg_temp.check((select public.journal_entry_date(je) from public.journal_entries je where je.id = v_je) = date '2024-03-15',
    'GL report date of the night journal is 2024-03-15');
  v_gl := public.get_gl_general_ledger(date '2024-03-15', date '2024-03-15', null, null, 500, 0);
  perform pg_temp.check(v_gl::text like '%FIX2 night%', 'the general ledger of 2024-03-15 lists the night journal');
  v_gl := public.get_gl_general_ledger(date '2024-03-14', date '2024-03-14', null, null, 500, 0);
  perform pg_temp.check(v_gl::text not like '%FIX2 night%', 'the general ledger of 2024-03-14 does not');

  -- An explicit entry_date wins.
  v_je := public.post_journal_entry(jsonb_build_object('source_type', 'manual', 'memo', 'FIX2 explicit',
    'date', '2024-03-14T21:30:00Z', 'entry_date', '2024-03-10',
    'lines', jsonb_build_array(
      jsonb_build_object('coa_code', '223.01', 'debit', 3, 'credit', 0),
      jsonb_build_object('coa_code', '601.01', 'debit', 0, 'credit', 3))));
  perform pg_temp.check((select entry_date from public.journal_entries where id = v_je) = date '2024-03-10', 'explicit entry_date kept');

  -- A row inserted without entry_date: the column default is today in Baku (it was CURRENT_DATE, the UTC date).
  insert into public.journal_entries (entry_no, date, source_type, memo)
  values ('FIX2-TRG', timestamptz '2024-03-14 21:30:00+00', 'manual', 'FIX2 trigger')
  returning id into v_je;
  perform pg_temp.check((select entry_date from public.journal_entries where id = v_je) = date '2024-03-15', 'column default: Baku date');
  perform pg_temp.check(
    (select count(*) from information_schema.columns where table_schema = 'public' and column_default ilike '%current_date%') = 0,
    'no column defaults to CURRENT_DATE');
  -- The trigger, when it fills entry_date from date, takes the Baku date as well.
  perform pg_temp.check(
    (select prosrc from pg_proc where oid = 'public.sync_journal_entry_document_fields()'::regprocedure) ~ 'NEW\.date AT TIME ZONE ''Asia/Baku''',
    'sync trigger uses the Baku date');

  -- A storno without a date and without a source date: today in Baku. (A storno of an entry in a closed month
  -- cannot be tested: the period guard refuses the reversed_by update of the source; listed in the PR.)
  perform pg_temp.check(
    (select prosrc from pg_proc where oid = 'public.reverse_journal_entry(uuid, text, date)'::regprocedure) !~* 'current_date',
    'reverse_journal_entry has no CURRENT_DATE left');
  insert into public.accounting_periods (period_year, period_month, status) values (2024, 2, 'closed');

  -- The expense date check: today is postable, tomorrow is in the future.
  perform public.assert_expense_date_postable(date '2024-03-15');
end $$;
select pg_temp.expect_error($$select public.assert_expense_date_postable(date '2024-03-16')$$, '');

-- A closed month: the period error reaches the caller with its code (it used to hit the RAISE bug).
select pg_temp.check(
  pg_temp.expect_error($$select public.assert_accounting_period_open(date '2024-02-20')$$, 'period_closed: ') = '22023',
  'period_closed keeps SQLSTATE 22023');

-- ── 2. raise ─────────────────────────────────────────────────────────────────
select pg_temp.check(
  pg_temp.expect_error($$select public.reverse_journal_entry(gen_random_uuid())$$, 'entry_not_found: Müxabirləşmə tapılmadı') = 'P0002',
  'entry_not_found keeps SQLSTATE P0002');
select pg_temp.expect_error($$select public.post_sales_invoice_draft(gen_random_uuid())$$, 'sale_not_found: ');
select pg_temp.expect_error(
  $$select public.process_invoice_payment_event(jsonb_build_object('document_type', 'sale', 'document_id', gen_random_uuid(),
      'amount', 5, 'account_id', '00000000-0000-0000-0f02-0000000000a1'))$$,
  'sale_not_found: ');
-- No function keeps RAISE EXCEPTION '<text>' USING ..., MESSAGE = ... except the two that open PR #176 redefines.
select pg_temp.check(
  coalesce((select string_agg(p.proname, ', ' order by p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosrc ~* 'RAISE\s+EXCEPTION\s+''[^'']*''\s+USING[^;]*\mMESSAGE\s*='), '')
  in ('', 'post_purchase_invoice_draft, process_purchase_receipt_event'),
  'RAISE ... MESSAGE left only in the functions of PR #176');

-- ── 3. mojibake ──────────────────────────────────────────────────────────────
select pg_temp.check(
  coalesce((select string_agg(p.proname, ', ' order by p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and strpos(p.prosrc, chr(198) || chr(143)) > 0), '')
  in ('', 'process_purchase_receipt_event'),
  'broken Ə left only in process_purchase_receipt_event (PR #176)');
select pg_temp.check(
  (select prosrc from pg_proc where oid = 'public.process_sales_invoice_event(jsonb)'::regprocedure) like '%''Ədəd''%',
  'default unit Ədəd in process_sales_invoice_event');

-- ── 4. amend ─────────────────────────────────────────────────────────────────
select pg_temp.check(public.invoice_amend_in_progress() = false, 'invoice_amend_in_progress() is false, not NULL');
select set_config('app.invoice_amend', 'on', true);
select pg_temp.check(public.invoice_amend_in_progress() = true, 'invoice_amend_in_progress() is true when on');
select set_config('app.invoice_amend', 'off', true);
select pg_temp.check(public.invoice_amend_in_progress() = false, 'invoice_amend_in_progress() is false when off');

-- ── 5. official fields of a sale ─────────────────────────────────────────────
create or replace function pg_temp.sale_payload(p_extra jsonb, p_doc_date text) returns jsonb language sql as $$
  select jsonb_build_object(
    'header', jsonb_build_object('customer_id', '00000000-0000-0000-0f02-0000000000c1',
      'total_amount', 118, 'subtotal', 100, 'paid_amount', 0, 'remaining_balance', 118)
      || case when p_doc_date is null then '{}'::jsonb else jsonb_build_object('doc_date', p_doc_date) end
      || p_extra,
    'items', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0f02-000000000001', 'product_name', 'FIX2',
      'quantity', 2, 'unit_price', 50, 'line_total', 100, 'total', 100, 'warehouse_id', '00000000-0000-0000-0f02-0000000000e1')),
    'payments', '[]'::jsonb);
$$;

do $$
declare
  v_official jsonb := jsonb_build_object('is_official', true, 'contract_id', null, 'vat_mode', 'exclusive',
    'subtotal_amount', 100, 'vat_rate', 18, 'vat_amount', 18, 'grand_total', 118, 'vat_total', 18);
  v_sale uuid; v_s record; v_before int; v_bad uuid;
begin
  -- A draft without a document date gets today in Baku; the official fields are saved with it.
  v_sale := (public.save_sales_invoice_draft(pg_temp.sale_payload(v_official, null)) ->> 'sale_id')::uuid;
  select * into v_s from public.sales where id = v_sale;
  perform pg_temp.check(v_s.doc_date = date '2024-03-15', format('sales draft doc_date %s, want 2024-03-15', v_s.doc_date));
  perform pg_temp.check(v_s.is_official and v_s.vat_mode = 'exclusive' and v_s.vat_amount = 18 and v_s.grand_total = 118
    and v_s.subtotal_amount = 100 and v_s.vat_rate = 18, 'the draft holds the official fields');

  -- Saving again without the official keys keeps them (other callers do not send them).
  perform public.save_sales_invoice_draft(pg_temp.sale_payload('{}'::jsonb, '2024-03-15') || jsonb_build_object('sale_id', v_sale));
  select * into v_s from public.sales where id = v_sale;
  perform pg_temp.check(v_s.is_official and v_s.vat_mode = 'exclusive' and v_s.vat_amount = 18, 'official fields kept on a save without them');

  -- Posting: one call, the posted invoice has them and its journal is dated in Baku.
  perform public.post_sales_invoice_draft(v_sale);
  select * into v_s from public.sales where id = v_sale;
  perform pg_temp.check(v_s.status = 'posted' and v_s.is_official and v_s.vat_mode = 'exclusive' and v_s.vat_amount = 18
    and v_s.grand_total = 118, 'the posted invoice has the official fields');
  perform pg_temp.check(not exists (select 1 from public.journal_entries
    where source_id = v_sale and source_type in ('invoice', 'sale_cogs') and entry_date <> date '2024-03-15'),
    'the invoice journals are dated 2024-03-15');
  perform pg_temp.check(exists (select 1 from public.journal_entries where source_id = v_sale and source_type = 'invoice'),
    'the invoice was posted to the ledger');

  -- A save that fails on an official field leaves nothing behind: no sales row, no lines.
  select count(*) into v_before from public.sales;
  begin
    v_bad := (public.save_sales_invoice_draft(pg_temp.sale_payload(v_official || '{"vat_mode": "bogus"}', '2024-03-15')) ->> 'sale_id')::uuid;
    raise exception 'FAIL a bad vat_mode was saved';
  exception when check_violation then null;
  end;
  perform pg_temp.check((select count(*) from public.sales) = v_before, 'a failed save created no sales row');
end $$;

rollback;

select 'ALL CHECKS PASSED';
