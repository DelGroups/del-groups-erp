-- Checks supabase/migrations/20261216100000_vat_settlement.sql (VAT-2) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Fixture months (far from other tests' data): January 2023 output VAT 180, input VAT 50; February 2023 output
-- 30, input 100. ƏDV deposit account D holds 100, a plain bank M holds 500.
--   offset Jan 50 (= min(180, 50)), offset Feb 30 (= min(30, 100)); limits refuse 60 / 40
--   pay Jan 100 from D: refused from M (not a deposit account), above the open payable (140) and above D (120)
--   summary: Jan 180 / 50 / 50 / 100 / 30 / 0, Feb 30 / 100 / 30 / 0 / 0 / 70; all months = 521.01 and 241.01
--   cancel the payment: storno journal and cash row, D back to 100, Jan open payable 130
--   switch off -> vat_gl_disabled; viewer -> vat_forbidden; anon has no execute; audit rows.

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0a72-00000000000a', 'vat2-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0a72-00000000000b', 'vat2-v@example.test', '{"full_name": "Vüqar Baxış"}'),
  ('00000000-0000-0000-0a72-00000000000c', 'vat2-f@example.test', '{"full_name": "Səbinə Maliyyə"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0a72-0000000000f1', 'VAT2 viewer', '{"can_view_finance": true}', '{}'),
  ('00000000-0000-0000-0a72-0000000000f2', 'VAT2 finance', '{"can_view_finance": true, "can_manage_finance": true}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0a72-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0a72-0000000000f1', is_active = true where id = '00000000-0000-0000-0a72-00000000000b';
update public.profiles set role_id = '00000000-0000-0000-0a72-0000000000f2', is_active = true where id = '00000000-0000-0000-0a72-00000000000c';

insert into public.accounts (id, code, name, type, balance, is_vat_account) values
  ('00000000-0000-0000-0a72-0000000000d1', 'VAT2-D', 'VAT2 ƏDV depozit', 'Bank', 0, true),
  ('00000000-0000-0000-0a72-0000000000d2', 'VAT2-M', 'VAT2 Bank', 'Bank', 0, false)
on conflict (id) do nothing;

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;

-- Runs p_sql and expects an error whose message starts with p_code.
create or replace function pg_temp.expect_error(p_sql text, p_code text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'FAIL no error, expected %: %', p_code, p_sql;
exception when others then
  if sqlerrm like 'FAIL no error%' then raise; end if;
  if sqlerrm not like p_code || '%' then
    raise exception 'FAIL expected %, got "%" for %', p_code, sqlerrm, p_sql;
  end if;
end;
$$;

create or replace function pg_temp.post(p jsonb) returns jsonb language sql as $$
  select public.vat_settlement_post(p);
$$;

create or replace function pg_temp.month_row(p_month date)
returns table (output_vat numeric, input_vat numeric, offsets numeric, paid_to_budget numeric, open_payable numeric, open_receivable numeric)
language sql as $$
  select s.output_vat, s.input_vat, s.offsets, s.paid_to_budget, s.open_payable, s.open_receivable
  from public.vat_month_summary(p_month, p_month) s;
$$;

select pg_temp.as_user('00000000-0000-0000-0a72-00000000000a');

-- Other tests close periods of their own; the fixture months stay open here.
delete from public.accounting_periods where period_year = 2023 and period_month in (1, 2, 3);

-- Money on the two accounts.
select public.post_cash_transaction('00000000-0000-0000-0a72-0000000000d1', 'Mədaxil', 100, 'Digər', 'VAT2 deposit in', null, null, null);
select public.post_cash_transaction('00000000-0000-0000-0a72-0000000000d2', 'Mədaxil', 500, 'Digər', 'VAT2 bank in', null, null, null);

-- Output / input VAT of the two months (only the VAT side matters here).
select public.post_journal_entry(jsonb_build_object('source_type', 'manual', 'entry_date', '2023-01-15', 'memo', 'VAT2 output Jan',
  'lines', jsonb_build_array(
    jsonb_build_object('coa_code', '601.01', 'debit', 180, 'credit', 0),
    jsonb_build_object('coa_code', '521.01', 'debit', 0, 'credit', 180))));
select public.post_journal_entry(jsonb_build_object('source_type', 'manual', 'entry_date', '2023-01-20', 'memo', 'VAT2 input Jan',
  'lines', jsonb_build_array(
    jsonb_build_object('coa_code', '241.01', 'debit', 50, 'credit', 0),
    jsonb_build_object('coa_code', '205.01', 'debit', 0, 'credit', 50))));
select public.post_journal_entry(jsonb_build_object('source_type', 'manual', 'entry_date', '2023-02-10', 'memo', 'VAT2 output Feb',
  'lines', jsonb_build_array(
    jsonb_build_object('coa_code', '601.01', 'debit', 30, 'credit', 0),
    jsonb_build_object('coa_code', '521.01', 'debit', 0, 'credit', 30))));
select public.post_journal_entry(jsonb_build_object('source_type', 'manual', 'entry_date', '2023-02-11', 'memo', 'VAT2 input Feb',
  'lines', jsonb_build_array(
    jsonb_build_object('coa_code', '241.01', 'debit', 100, 'credit', 0),
    jsonb_build_object('coa_code', '205.01', 'debit', 0, 'credit', 100))));

-- 1. Switch off (default): every RPC refuses.
do $$
begin
  if public.vat_gl_enabled() then
    update public.company_settings set vat_gl_enabled = false;
  end if;
  perform pg_temp.expect_error($q$select * from public.vat_month_summary(null, null)$q$, 'vat_gl_disabled');
  perform pg_temp.expect_error($q$select public.vat_settlement_preview('2023-01-01')$q$, 'vat_gl_disabled');
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"offset","period_month":"2023-01-01","amount":1}')$q$, 'vat_gl_disabled');
  perform pg_temp.expect_error($q$select public.vat_settlement_cancel(gen_random_uuid(), 'no reason')$q$, 'vat_gl_disabled');
end $$;

insert into public.company_settings (company_name, vat_gl_enabled) values ('VAT2 test', true);

-- 2. Preview of January.
do $$
declare
  p jsonb := public.vat_settlement_preview('2023-01-17');
  d jsonb;
begin
  if (p->>'month')::date <> '2023-01-01' then raise exception 'FAIL preview month %', p->>'month'; end if;
  if (p->>'open_payable')::numeric <> 180 or (p->>'open_receivable')::numeric <> 50 or (p->>'offset_default')::numeric <> 50 then
    raise exception 'FAIL preview Jan %', p;
  end if;
  if p->>'vat_output_code' <> '521.01' or p->>'vat_input_code' <> '241.01' then raise exception 'FAIL preview codes %', p; end if;
  select x into d from jsonb_array_elements(p->'deposit_accounts') x where x->>'id' = '00000000-0000-0000-0a72-0000000000d1';
  if d is null or (d->>'balance')::numeric <> 100 or d->>'coa_code' not like '223.%' then raise exception 'FAIL preview deposit %', p->'deposit_accounts'; end if;
  if exists (select 1 from jsonb_array_elements(p->'deposit_accounts') x where x->>'id' = '00000000-0000-0000-0a72-0000000000d2') then
    raise exception 'FAIL a plain bank listed as deposit account';
  end if;
end $$;

-- 3. Offsets: limits, posting, replay.
do $$
declare
  r jsonb;
  r2 jsonb;
  v_je uuid;
begin
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"offset","period_month":"2023-01-01","doc_date":"2023-02-20","amount":60}')$q$, 'vat_above_receivable');
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"offset","period_month":"2023-02-01","doc_date":"2023-03-20","amount":40}')$q$, 'vat_above_payable');
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"offset","period_month":"2023-01-01","doc_date":"2023-02-20","amount":0}')$q$, 'vat_amount_required');
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"refund","period_month":"2023-01-01","amount":5}')$q$, 'vat_kind_required');
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"offset","amount":5}')$q$, 'vat_month_required');
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"offset","period_month":"2023-01-01","doc_date":"2022-12-31","amount":5}')$q$, 'vat_date_before_period');
  perform pg_temp.expect_error(format($q$select pg_temp.post('{"kind":"offset","period_month":"2023-01-01","doc_date":"%s","amount":5}')$q$, public.document_today() + 1), 'vat_future_date');

  r := pg_temp.post('{"kind":"offset","period_month":"2023-01-01","doc_date":"2023-02-20","amount":50,"idempotency_key":"vat2-k1"}');
  r2 := pg_temp.post('{"kind":"offset","period_month":"2023-01-01","doc_date":"2023-02-20","amount":50,"idempotency_key":"vat2-k1"}');
  if (r2->>'replayed')::boolean is not true or r2->>'id' <> r->>'id' then raise exception 'FAIL replay %', r2; end if;
  if (select count(*) from public.vat_settlements where idempotency_key = 'vat2-k1') <> 1 then raise exception 'FAIL replay posted twice'; end if;
  v_je := (r->>'journal_entry_id')::uuid;
  if (select entry_date from public.journal_entries where id = v_je) <> '2023-02-20' then raise exception 'FAIL offset entry date'; end if;
  if (select string_agg(c.code || ':' || l.debit || '/' || l.credit, ' ' order by c.code)
      from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id where l.journal_entry_id = v_je)
     <> '241.01:0.00/50.00 521.01:50.00/0.00' then
    raise exception 'FAIL offset lines';
  end if;
  if exists (select 1 from public.transactions where source_type = 'vat_settlement' and source_id = (r->>'id')::uuid) then
    raise exception 'FAIL an offset moved cash';
  end if;

  perform pg_temp.post('{"kind":"offset","period_month":"2023-02-01","doc_date":"2023-03-20","amount":30}');
end $$;

-- 4. Pay to budget: limits, posting, the cash row and its guard.
do $$
declare
  r jsonb;
  v_je uuid;
  v_tx public.transactions%rowtype;
  v_line record;
begin
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"pay_budget","period_month":"2023-01-01","doc_date":"2023-02-20","amount":10}')$q$, 'vat_account_required');
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"pay_budget","period_month":"2023-01-01","doc_date":"2023-02-20","amount":10,"account_id":"00000000-0000-0000-0a72-0000000000d2"}')$q$, 'vat_not_deposit_account');
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"pay_budget","period_month":"2023-01-01","doc_date":"2023-02-20","amount":140,"account_id":"00000000-0000-0000-0a72-0000000000d1"}')$q$, 'vat_above_payable');
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"pay_budget","period_month":"2023-01-01","doc_date":"2023-02-20","amount":120,"account_id":"00000000-0000-0000-0a72-0000000000d1"}')$q$, 'vat_deposit_insufficient');

  r := pg_temp.post('{"kind":"pay_budget","period_month":"2023-01-01","doc_date":"2023-02-25","amount":100,"account_id":"00000000-0000-0000-0a72-0000000000d1","idempotency_key":"vat2-pay"}');
  if (select balance from public.accounts where id = '00000000-0000-0000-0a72-0000000000d1') <> 0 then raise exception 'FAIL deposit balance after pay'; end if;
  select * into v_tx from public.transactions where source_type = 'vat_settlement' and source_id = (r->>'id')::uuid;
  if v_tx.id is null or v_tx.type <> 'Məxaric' or v_tx.amount <> 100 or v_tx.account_id <> '00000000-0000-0000-0a72-0000000000d1' then
    raise exception 'FAIL pay cash row';
  end if;
  v_je := (r->>'journal_entry_id')::uuid;
  if v_tx.journal_entry_id is distinct from v_je then raise exception 'FAIL cash row not linked to the journal'; end if;
  for v_line in select c.code, l.debit, l.credit, l.account_id from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id where l.journal_entry_id = v_je loop
    if v_line.code = '521.01' and v_line.debit = 100 then continue; end if;
    if v_line.code = (select c.code from public.accounts a join public.chart_of_accounts c on c.id = a.coa_id where a.id = '00000000-0000-0000-0a72-0000000000d1')
       and v_line.code like '223.%' and v_line.credit = 100 and v_line.account_id = '00000000-0000-0000-0a72-0000000000d1' then continue; end if;
    raise exception 'FAIL pay line % % %', v_line.code, v_line.debit, v_line.credit;
  end loop;
  if (select count(*) from public.journal_entry_lines where journal_entry_id = v_je) <> 2 then raise exception 'FAIL pay line count'; end if;

  perform pg_temp.expect_error(format('delete from public.transactions where id = %L', v_tx.id), 'vat_row_locked');
  perform pg_temp.expect_error(format('update public.transactions set amount = 1 where id = %L', v_tx.id), 'vat_row_locked');
end $$;

-- 5. The month summary equals the ledger.
do $$
declare
  j record;
  f record;
  v_out uuid := public.resolve_coa_id('521.01');
  v_in uuid := public.resolve_coa_id('241.01');
begin
  select * into j from pg_temp.month_row('2023-01-01');
  if (j.output_vat, j.input_vat, j.offsets, j.paid_to_budget, j.open_payable, j.open_receivable) <> (180::numeric, 50::numeric, 50::numeric, 100::numeric, 30::numeric, 0::numeric) then
    raise exception 'FAIL Jan summary %', j;
  end if;
  select * into f from pg_temp.month_row('2023-02-01');
  if (f.output_vat, f.input_vat, f.offsets, f.paid_to_budget, f.open_payable, f.open_receivable) <> (30::numeric, 100::numeric, 30::numeric, 0::numeric, 0::numeric, 70::numeric) then
    raise exception 'FAIL Feb summary %', f;
  end if;
  -- Every month of the ledger (other tests' data included): open payable = 521.01 credit balance,
  -- open receivable = 241.01 debit balance.
  if (select sum(open_payable) from public.vat_month_summary(null, null))
     <> (select round(sum(credit - debit), 2) from public.journal_entry_lines where coa_id = v_out) then
    raise exception 'FAIL open payable <> 521.01';
  end if;
  if (select sum(open_receivable) from public.vat_month_summary(null, null))
     <> (select round(sum(debit - credit), 2) from public.journal_entry_lines where coa_id = v_in) then
    raise exception 'FAIL open receivable <> 241.01';
  end if;
  if exists (select 1 from public.vat_month_summary('2023-01-01', '2023-01-31') where month <> '2023-01-01') then
    raise exception 'FAIL summary range';
  end if;
end $$;

-- 6. Cancel the payment: storno journal and cash row, the money back, the month open again.
do $$
declare
  v_id uuid := (select id from public.vat_settlements where idempotency_key = 'vat2-pay');
  v_s public.vat_settlements%rowtype;
  j record;
begin
  perform pg_temp.expect_error(format($q$select public.vat_settlement_cancel(%L, 'x')$q$, v_id), 'vat_reason_required');
  perform pg_temp.expect_error(format($q$select public.vat_settlement_cancel(%L, 'no such row')$q$, gen_random_uuid()), 'vat_not_found');
  perform public.vat_settlement_cancel(v_id, 'Wrong month');
  select * into v_s from public.vat_settlements where id = v_id;
  if v_s.status <> 'cancelled' or v_s.cancel_reason <> 'Wrong month' or v_s.cancel_journal_entry_id is null then raise exception 'FAIL cancel row'; end if;
  if (select reversal_of from public.journal_entries where id = v_s.cancel_journal_entry_id) <> v_s.journal_entry_id then raise exception 'FAIL storno journal'; end if;
  if (select balance from public.accounts where id = '00000000-0000-0000-0a72-0000000000d1') <> 100 then raise exception 'FAIL deposit balance after cancel'; end if;
  if (select count(*) from public.transactions where source_type = 'vat_settlement' and source_id = v_id and type = 'Mədaxil' and reference_type = 'storno') <> 1 then
    raise exception 'FAIL storno cash row';
  end if;
  select * into j from pg_temp.month_row('2023-01-01');
  if j.paid_to_budget <> 0 or j.open_payable <> 130 then raise exception 'FAIL Jan after cancel %', j; end if;
  perform pg_temp.expect_error(format($q$select public.vat_settlement_cancel(%L, 'again please')$q$, v_id), 'vat_already_cancelled');

  -- Cancelling an offset gives the month its input VAT back.
  perform public.vat_settlement_cancel((select id from public.vat_settlements where idempotency_key = 'vat2-k1'), 'Recount');
  select * into j from pg_temp.month_row('2023-01-01');
  if j.offsets <> 0 or j.open_payable <> 180 or j.open_receivable <> 50 then raise exception 'FAIL Jan after offset cancel %', j; end if;
end $$;

-- 7. Permissions and grants.
do $$
begin
  perform pg_temp.as_user('00000000-0000-0000-0a72-00000000000b');
  perform pg_temp.expect_error($q$select * from public.vat_month_summary(null, null)$q$, 'vat_forbidden');
  perform pg_temp.expect_error($q$select public.vat_settlement_preview('2023-01-01')$q$, 'vat_forbidden');
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"offset","period_month":"2023-01-01","doc_date":"2023-02-20","amount":1}')$q$, 'vat_forbidden');
  perform pg_temp.expect_error(format($q$select public.vat_settlement_cancel(%L, 'not mine')$q$, (select id from public.vat_settlements limit 1)), 'vat_forbidden');

  perform pg_temp.as_user('00000000-0000-0000-0a72-00000000000c');
  if (public.vat_settlement_preview('2023-01-01')->>'open_payable')::numeric <> 180 then raise exception 'FAIL finance manager preview'; end if;
  perform pg_temp.post('{"kind":"offset","period_month":"2023-01-01","doc_date":"2023-02-21","amount":5}');
  perform pg_temp.as_user('00000000-0000-0000-0a72-00000000000a');

  if has_function_privilege('anon', 'public.vat_month_summary(date, date)', 'execute')
     or has_function_privilege('anon', 'public.vat_settlement_preview(date)', 'execute')
     or has_function_privilege('anon', 'public.vat_settlement_post(jsonb)', 'execute')
     or has_function_privilege('anon', 'public.vat_settlement_cancel(uuid, text)', 'execute') then
    raise exception 'FAIL open to anon';
  end if;
  if has_function_privilege('authenticated', 'public._vat_month_rows(date, date)', 'execute')
     or has_function_privilege('authenticated', 'public._vat_settlement_check()', 'execute') then
    raise exception 'FAIL helpers open to clients';
  end if;
  if has_table_privilege('authenticated', 'public.vat_settlements', 'insert')
     or has_table_privilege('authenticated', 'public.vat_settlements', 'update')
     or has_table_privilege('anon', 'public.vat_settlements', 'select') then
    raise exception 'FAIL table grants';
  end if;
end $$;

-- 8. Audit rows: one per post, one per cancel.
do $$
begin
  if (select count(*) from public.audit_logs where table_name = 'vat_settlements' and action = 'CREATE'
        and new_values_json->>'operation' = 'vat_settlement_post') <> 4 then
    raise exception 'FAIL post audit rows %', (select count(*) from public.audit_logs where table_name = 'vat_settlements' and action = 'CREATE');
  end if;
  if (select count(*) from public.audit_logs where table_name = 'vat_settlements' and action = 'UPDATE'
        and new_values_json->>'operation' = 'vat_settlement_cancel' and new_values_json->>'reason' in ('Wrong month', 'Recount')) <> 2 then
    raise exception 'FAIL cancel audit rows';
  end if;
  if exists (select 1 from public.audit_logs where table_name = 'vat_settlements' and new_values_json->>'operation' = 'vat_settlement_post'
               and user_id is distinct from '00000000-0000-0000-0a72-00000000000a' and user_id is distinct from '00000000-0000-0000-0a72-00000000000c') then
    raise exception 'FAIL audit user';
  end if;
end $$;

-- 9. Switched off again: refused.
update public.company_settings set vat_gl_enabled = false;
do $$
begin
  perform pg_temp.expect_error($q$select pg_temp.post('{"kind":"offset","period_month":"2023-01-01","doc_date":"2023-02-20","amount":1}')$q$, 'vat_gl_disabled');
end $$;

rollback;
select 'ALL CHECKS PASSED';
