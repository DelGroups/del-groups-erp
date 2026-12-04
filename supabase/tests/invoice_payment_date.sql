-- Checks supabase/migrations/20261017120000_invoice_payment_date.sql on a database built with
-- scripts/db/build-fresh.sh --plain-postgres (CI: .github/workflows/db-baseline.yml).
-- Any failed check raises an exception; the last line prints ALL CHECKS PASSED.
-- Leaves test rows behind: run it on a throwaway database only.

insert into auth.users (id, email) values
  ('00000000-0000-0000-00bd-000000000001', 'pay-date@example.test')
on conflict do nothing;

insert into public.roles (id, name, permissions) values
  ('00000000-0000-0000-00bd-0000000000a1', 'pay-date-test', '{"can_edit_sales": true, "can_edit_purchases": true}')
on conflict do nothing;

insert into public.profiles (id, role_id, is_active) values
  ('00000000-0000-0000-00bd-000000000001', '00000000-0000-0000-00bd-0000000000a1', true)
on conflict (id) do update set role_id = excluded.role_id, is_active = true;

insert into public.accounts (id, code, name, balance) values
  ('00000000-0000-0000-00bd-0000000000c1', 'PAYDATE', 'Pay date cash', 1000)
on conflict do nothing;

insert into public.customers (id, full_name) values
  ('00000000-0000-0000-00bd-0000000000e1', 'Pay date customer')
on conflict do nothing;

-- FIX-1: the checks compare with the business date (public.document_today(), Baku), never with
-- CURRENT_DATE. CURRENT_DATE follows the session time zone, so between 20:00 and 24:00 UTC (Baku already on
-- the next day) the old test compared a Baku-dated entry with the UTC date and failed. The same checks now
-- run under three session time zones (UTC, UTC+14, UTC-11): at any hour of the day at least one of them has a
-- session date that differs from the Baku date, so a test that leaned on CURRENT_DATE would fail here every run.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-00bd-000000000001","role":"authenticated"}', false);

create or replace function pg_temp.pay_date_checks(p_n int) returns void language plpgsql as $$
declare
  v_sale uuid := ('00000000-0000-0000-00bd-0000000000f' || p_n)::uuid;
  v_today date := public.document_today();
  v_result jsonb;
  v_tx record;
  v_je public.journal_entries;
  v_payment jsonb;
  v_past date := public.document_today() - 4;
begin
  -- Dated before the payments below: a payment may not be earlier than its invoice (fix F1).
  insert into public.sales (id, doc_no, customer_id, total_amount, paid_amount, remaining_balance, payments, doc_date)
  values (v_sale, 'PD-' || p_n, '00000000-0000-0000-00bd-0000000000e1', 300, 0, 300, '[]', v_today - 10)
  on conflict do nothing;

  -- A payment dated four days ago lands on that date in cash, journal and the invoice.
  v_result := public.process_invoice_payment_event(jsonb_build_object(
    'document_type', 'sale',
    'document_id', v_sale,
    'amount', 100,
    'account_id', '00000000-0000-0000-00bd-0000000000c1',
    'method', 'Cash',
    'payment_id', 'pd-' || p_n || '-1',
    'payment_date', v_past::text
  ));
  if (v_result->>'success')::boolean is not true then raise exception 'FAIL [%] payment not recorded: %', current_setting('TimeZone'), v_result; end if;

  select * into v_tx from public.transactions where id = (v_result->>'transaction_id')::uuid;
  -- Back-dated rows carry the payment date in Baku time (document_timestamp).
  if (v_tx.transaction_date at time zone 'Asia/Baku')::date <> v_past then
    raise exception 'FAIL [%] transaction_date % <> %', current_setting('TimeZone'), v_tx.transaction_date, v_past;
  end if;

  select * into v_je from public.journal_entries where id = (v_result->>'journal_entry_id')::uuid;
  if v_je.entry_date <> v_past or (v_je.date at time zone 'Asia/Baku')::date <> v_past then
    raise exception 'FAIL [%] journal entry dated % / %, expected %', current_setting('TimeZone'), v_je.entry_date, v_je.date, v_past;
  end if;

  select p into v_payment from public.sales s, jsonb_array_elements(s.payments) p
  where s.id = v_sale and p->>'id' = 'pd-' || p_n || '-1';
  if v_payment->>'date' <> v_past::text then raise exception 'FAIL [%] payments[].date = %', current_setting('TimeZone'), v_payment->>'date'; end if;

  -- Without payment_date the payment is dated today in Baku (document_today) on the invoice, whatever the
  -- session zone. The journal entry follows the ledger's dating rule, which this test pins so it cannot change
  -- unnoticed:
  --   * with FIX-2 (create_journal_entry dates by document_today()): Baku today, at any hour;
  --   * before FIX-2: the UTC date of je.date, which journal_entry_date() and every report read, so Baku today
  --     or the day before while Baku is between 00:00 and 04:00 (20:00-24:00 UTC).
  -- The same file holds on both, so FIX-1 and FIX-2 carry it unchanged.
  v_result := public.process_invoice_payment_event(jsonb_build_object(
    'document_type', 'sale',
    'document_id', v_sale,
    'amount', 50,
    'account_id', '00000000-0000-0000-00bd-0000000000c1',
    'payment_id', 'pd-' || p_n || '-2'
  ));
  select * into v_je from public.journal_entries where id = (v_result->>'journal_entry_id')::uuid;
  select p into v_payment from public.sales s, jsonb_array_elements(s.payments) p
  where s.id = v_sale and p->>'id' = 'pd-' || p_n || '-2';
  if v_payment->>'date' <> v_today::text then raise exception 'FAIL [%] default payments[].date % <> Baku today %', current_setting('TimeZone'), v_payment->>'date', v_today; end if;
  if v_je.entry_date <> public.journal_entry_date(v_je) then
    raise exception 'FAIL [%] entry_date % <> journal_entry_date %', current_setting('TimeZone'), v_je.entry_date, public.journal_entry_date(v_je);
  end if;
  if position('document_today()' in pg_get_functiondef('public.create_journal_entry(jsonb)'::regprocedure)) > 0 then
    if v_je.entry_date <> v_today then
      raise exception 'FAIL [%] default journal date % <> Baku today %', current_setting('TimeZone'), v_je.entry_date, v_today;
    end if;
  elsif v_je.entry_date <> (now() at time zone 'UTC')::date
     or v_je.entry_date not in (v_today, v_today - 1)
     or (v_je.entry_date = v_today - 1 and (now() at time zone 'Asia/Baku')::time >= time '04:00') then
    raise exception 'FAIL [%] default journal date % (Baku today %)', current_setting('TimeZone'), v_je.entry_date, v_today;
  end if;

  -- A future date is refused.
  begin
    perform public.process_invoice_payment_event(jsonb_build_object(
      'document_type', 'sale',
      'document_id', v_sale,
      'amount', 10,
      'account_id', '00000000-0000-0000-00bd-0000000000c1',
      'payment_id', 'pd-' || p_n || '-3',
      'payment_date', (v_today + 10)::text
    ));
    raise exception 'FAIL [%] future payment date accepted', current_setting('TimeZone');
  exception when sqlstate '22023' then null;
  end;

  if (select paid_amount from public.sales where id = v_sale) <> 150 then
    raise exception 'FAIL [%] paid_amount should be 150', current_setting('TimeZone');
  end if;
end;
$$;

set time zone 'UTC';
select pg_temp.pay_date_checks(1);
set time zone 'Pacific/Kiritimati';
select pg_temp.pay_date_checks(2);
set time zone 'Pacific/Pago_Pago';
select pg_temp.pay_date_checks(3);
reset time zone;

-- The clock pinned on both sides of 20:00 UTC: the Baku business date is the UTC date before 20:00 and the
-- next day from 20:00, which is exactly where CURRENT_DATE (UTC session) and document_today() part.
do $$
begin
  if ((timestamptz '2026-12-03 19:59:00+00') at time zone 'Asia/Baku')::date <> date '2026-12-03' then raise exception 'FAIL Baku date before 20:00 UTC'; end if;
  if ((timestamptz '2026-12-03 20:00:00+00') at time zone 'Asia/Baku')::date <> date '2026-12-04' then raise exception 'FAIL Baku date from 20:00 UTC'; end if;
  if ((timestamptz '2026-12-03 20:00:00+00') at time zone 'UTC')::date = ((timestamptz '2026-12-03 20:00:00+00') at time zone 'Asia/Baku')::date then
    raise exception 'FAIL the window this test guards against does not exist';
  end if;
end;
$$;

select 'ALL CHECKS PASSED';
