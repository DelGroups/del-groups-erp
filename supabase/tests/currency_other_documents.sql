-- Checks supabase/migrations/20261231220000_currency_other_documents.sql (CUR-6) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Expenses in a foreign currency and paid from foreign-currency accounts (post, VAT apart, cancel, employee paid
-- back), contracts and quotations with a currency; AZN documents as before.

begin;

set local client_min_messages = warning;
\ir ../migrations/20261231220000_currency_other_documents.sql
\ir ../migrations/20261231220000_currency_other_documents.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c06-00000000000a', 'cur6-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c06-00000000000a';
insert into public.customers (id, full_name, entity_type, voen) values
  ('00000000-0000-0000-0c06-0000000000c1', 'CUR6 müştəri', 'legal', '1234567890') on conflict (id) do nothing;
insert into public.employees (id, code, full_name) values ('00000000-0000-0000-0c06-0000000000e1', 'CUR6', 'CUR6 işçi') on conflict (id) do nothing;
-- The ledger lines of an employee name a partner: journal_entry_lines_partner_id_fkey.
insert into public.partners (id, name) values ('00000000-0000-0000-0c06-0000000000e1', 'CUR6 işçi') on conflict (id) do nothing;
insert into public.deals (id, title, client_id) values
  ('00000000-0000-0000-0c06-0000000000d1', 'CUR6', '00000000-0000-0000-0c06-0000000000c1') on conflict (id) do nothing;
insert into public.exchange_rates (currency_code, rate_date, rate_to_azn, source) values ('EUR', public.document_today(), 2, 'manual')
on conflict do nothing;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c06-00000000000a","role":"authenticated"}', true);
create temp table acc as
select public.create_account_currency('C6U', 'Cur6 USD', 'Bank', 'USD', 10000, 1.7) as usd,
       public.create_account_currency('C6E', 'Cur6 EUR', 'Bank', 'EUR', 10000, 2) as eur,
       public.create_account_atomic('C6A', 'Cur6 Kassa', 'Kassa', 10000) as azn,
       public.create_account_atomic('C6V', 'Cur6 VAT', 'Bank', 10000) as vat;

create or replace function pg_temp.expect(p_name text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL %: got %, want %', p_name, p_got, p_want; end if;
end $$;
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlerrm;
end $$;
-- An expense of p_net + p_vat AZN; p_more: currency, exchange_rate, total_fc, accounts, post.
create or replace function pg_temp.expense(p_net numeric, p_vat numeric, p_more jsonb) returns uuid language sql as $$
  select (public.record_expense_atomic(jsonb_build_object('expense_date', public.document_today()::text,
    'category_id', (select c.id from public.financial_categories c where c.type = 'EXPENSE' order by c.id limit 1),
    'net_amount', p_net, 'vat_rate', case when p_vat > 0 then 18 else 0 end, 'vat_amount', p_vat) || p_more) ->> 'id')::uuid
$$;
create or replace function pg_temp.doc(p_id uuid) returns text language sql as $$
  select concat_ws(' ', status, currency, trim_scale(exchange_rate), amount, total_fc) from public.expenses where id = p_id
$$;
-- The cash rows: account currency, AZN, amount in it, rate.
create or replace function pg_temp.cash(p_id uuid) returns text language sql as $$
  select string_agg(concat_ws(' ', a.currency_code, trim_scale(t.amount), trim_scale(t.amount_fc), trim_scale(t.rate), nullif(t.reference_type, 'expense')), '; '
                    order by t.reference_type, t.amount desc)
    from public.transactions t join public.accounts a on a.id = t.account_id where t.source_type = 'expense' and t.source_id = p_id
$$;
create or replace function pg_temp.bal(p_account uuid) returns text language sql as $$
  select concat_ws(' ', trim_scale(balance), trim_scale(balance_fc)) from public.accounts where id = p_account
$$;
-- Debit less credit of an entry, per role of interest.
create or replace function pg_temp.gl(p_journal uuid) returns text language sql as $$
  select concat_ws(' ', 'cash', trim_scale(coalesce(sum(l.debit - l.credit) filter (where l.account_id is not null), 0)),
    'gain', trim_scale(coalesce(sum(l.debit - l.credit) filter (where c.id = public.resolve_coa_id(public.gl_account_code_for_role('fx_gain'))), 0)),
    'loss', trim_scale(coalesce(sum(l.debit - l.credit) filter (where c.id = public.resolve_coa_id(public.gl_account_code_for_role('fx_loss'))), 0)),
    'owed', trim_scale(coalesce(sum(l.debit - l.credit) filter (where c.id = public.resolve_coa_id(public.gl_account_code_for_role('employee_payable'))), 0)),
    'sum', trim_scale(sum(l.debit - l.credit)))
    from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id where l.journal_entry_id = p_journal
$$;

-- ── Expenses ─────────────────────────────────────────────────────────────────
do $$
declare
  a   acc%rowtype;
  v   uuid;
  v_j uuid;
begin
  select * into a from acc;

  -- AZN, as before.
  v := pg_temp.expense(100, 18, jsonb_build_object('account_id', a.azn, 'post', true));
  perform pg_temp.expect('azn document', pg_temp.doc(v), 'posted AZN 1 118.00');
  perform pg_temp.expect('azn cash', pg_temp.cash(v), 'AZN 118');
  perform pg_temp.expect('azn balance', pg_temp.bal(a.azn), '9882 0');

  -- 59 USD from the dollar account.
  v := pg_temp.expense(85, 15.3, jsonb_build_object('currency', 'usd', 'exchange_rate', 1.7, 'total_fc', 59, 'account_id', a.usd, 'post', true));
  perform pg_temp.expect('usd document', pg_temp.doc(v), 'posted USD 1.7 100.30 59.00');
  perform pg_temp.expect('usd cash', pg_temp.cash(v), 'USD 100.3 59 1.7');
  perform pg_temp.expect('usd balance', pg_temp.bal(a.usd), '16899.7 9941');
  perform pg_temp.expect('usd ledger', pg_temp.gl((select journal_entry_id from public.expenses where id = v)), 'cash -100.3 gain 0 loss 0 owed 0 sum 0');
  -- Cancelled: the dollars come back.
  perform public.cancel_expense_atomic(v, 'test');
  perform pg_temp.expect('usd cancelled cash', pg_temp.cash(v), 'USD 100.3 59 1.7; USD 100.3 59 1.7 storno');
  perform pg_temp.expect('usd cancelled balance', pg_temp.bal(a.usd), '17000 10000');

  -- The VAT from the AZN deposit account, the rest from the dollar account.
  v := pg_temp.expense(85, 15.3, jsonb_build_object('currency', 'USD', 'exchange_rate', 1.7, 'total_fc', 59, 'account_id', a.usd, 'vat_account_id', a.vat, 'post', true));
  perform pg_temp.expect('vat apart', pg_temp.cash(v), 'USD 85 50 1.7; AZN 15.3');
  perform pg_temp.expect('vat account stays AZN', left(pg_temp.err(format(
    'select pg_temp.expense(85, 15.3, jsonb_build_object(''account_id'', %L, ''vat_account_id'', %L))', a.azn, a.usd)), 24), 'foreign_account_blocked:');

  -- A dollar expense from an AZN account and from a euro account (the rate of the day, then a typed one).
  v := pg_temp.expense(170, 0, jsonb_build_object('currency', 'USD', 'exchange_rate', 1.7, 'total_fc', 100, 'account_id', a.azn, 'post', true));
  perform pg_temp.expect('usd from azn', pg_temp.cash(v), 'AZN 170');
  v := pg_temp.expense(170, 0, jsonb_build_object('currency', 'USD', 'exchange_rate', 1.7, 'total_fc', 100, 'account_id', a.eur, 'post', true));
  perform pg_temp.expect('usd from eur', pg_temp.cash(v), 'EUR 170 85 2');
  v := pg_temp.expense(170, 0, jsonb_build_object('account_id', a.eur, 'payment_rate', 2.5, 'post', true));
  perform pg_temp.expect('azn from eur', pg_temp.cash(v), 'EUR 170 68 2.5');

  -- A draft keeps its currency, is edited back to AZN and posted.
  v := pg_temp.expense(170, 0, jsonb_build_object('currency', 'USD', 'exchange_rate', 1.7, 'total_fc', 100, 'account_id', a.azn));
  perform pg_temp.expect('draft', pg_temp.doc(v), 'draft USD 1.7 170.00 100.00');
  perform pg_temp.expense(170, 0, jsonb_build_object('id', v, 'account_id', a.azn));
  perform pg_temp.expect('draft back to azn', pg_temp.doc(v), 'draft AZN 1 170.00');
  -- A total that does not fit the AZN amount is worked out again.
  v := pg_temp.expense(170, 0, jsonb_build_object('currency', 'USD', 'exchange_rate', 1.7, 'total_fc', 900, 'account_id', a.azn));
  perform pg_temp.expect('wrong total_fc', pg_temp.doc(v), 'draft USD 1.7 170.00 100.00');

  -- Refused.
  perform pg_temp.expect('no rate', left(pg_temp.err('select pg_temp.expense(170, 0, jsonb_build_object(''currency'', ''USD''))'), 16), 'fc_rate_required');
  perform pg_temp.expect('unknown currency', left(pg_temp.err('select pg_temp.expense(170, 0, jsonb_build_object(''currency'', ''XXX'', ''exchange_rate'', 2))'), 16), 'currency_unknown');
  perform pg_temp.expect('not enough dollars', pg_temp.err(format(
    'select pg_temp.expense(17001.7, 0, jsonb_build_object(''currency'', ''USD'', ''exchange_rate'', 1.7, ''total_fc'', 10001, ''account_id'', %L, ''post'', true))', a.usd)),
    'Kassa/bank balansı kifayət etmir (lazım: 10001.00, mövcud: 9950.00)');

  -- Paid by an employee: 100 USD at 1.70, paid back with dollars worth 1.80, with AZN, and at the day's rate of the euro.
  v := pg_temp.expense(170, 0, jsonb_build_object('currency', 'USD', 'exchange_rate', 1.7, 'total_fc', 100, 'payment_mode', 'employee',
    'employee_id', '00000000-0000-0000-0c06-0000000000e1', 'submit', true));
  perform public.approve_expense_atomic(v);
  perform public.reimburse_expense_atomic(v, a.usd, public.document_today(), 1.8);
  perform pg_temp.expect('paid back in usd', pg_temp.cash(v), 'USD 180 100 1.8');
  select reimbursement_journal_id into v_j from public.expenses where id = v;
  perform pg_temp.expect('paid back in usd, ledger', pg_temp.gl(v_j), 'cash -180 gain 0 loss 10 owed 170 sum 0');
  perform public.cancel_expense_atomic(v, 'test');
  perform pg_temp.expect('paid back, cancelled', pg_temp.cash(v), 'USD 180 100 1.8; USD 180 100 1.8 storno');

  v := pg_temp.expense(170, 0, jsonb_build_object('currency', 'USD', 'exchange_rate', 1.7, 'total_fc', 100, 'payment_mode', 'employee',
    'employee_id', '00000000-0000-0000-0c06-0000000000e1', 'submit', true));
  perform public.approve_expense_atomic(v);
  perform public.reimburse_expense_atomic(v, a.usd, p_rate => 1.6);
  select reimbursement_journal_id into v_j from public.expenses where id = v;
  perform pg_temp.expect('paid back cheaper', pg_temp.gl(v_j), 'cash -160 gain -10 loss 0 owed 170 sum 0');

  v := pg_temp.expense(170, 0, jsonb_build_object('payment_mode', 'employee', 'employee_id', '00000000-0000-0000-0c06-0000000000e1', 'submit', true));
  perform public.approve_expense_atomic(v);
  perform public.reimburse_expense_atomic(v, a.eur);
  perform pg_temp.expect('azn paid back in eur', pg_temp.cash(v), 'EUR 170 85 2');

  v := pg_temp.expense(170, 0, jsonb_build_object('currency', 'USD', 'exchange_rate', 1.7, 'total_fc', 100, 'payment_mode', 'employee',
    'employee_id', '00000000-0000-0000-0c06-0000000000e1', 'submit', true));
  perform public.approve_expense_atomic(v);
  perform public.reimburse_expense_atomic(v, a.azn);
  perform pg_temp.expect('usd paid back in azn', pg_temp.cash(v), 'AZN 170');
end $$;

-- ── Contracts and quotations ─────────────────────────────────────────────────
do $$
declare
  v uuid;
  q uuid;
begin
  insert into public.contracts (contract_number, party_id, type, title, total_amount, currency, exchange_rate, total_fc)
  values ('CUR6-1', '00000000-0000-0000-0c06-0000000000c1', 'sale', 'CUR6', 1700, 'usd', 1.7, 1000) returning id into v;
  perform pg_temp.expect('contract', (select concat_ws(' ', currency, trim_scale(exchange_rate), trim_scale(total_amount), total_fc) from public.contracts where id = v), 'USD 1.7 1700 1000.00');
  -- Only the AZN amount changed: the foreign one follows.
  update public.contracts set total_amount = 3400 where id = v;
  perform pg_temp.expect('contract amount', (select total_fc::text from public.contracts where id = v), '2000.00');
  update public.contracts set total_amount = null where id = v;
  perform pg_temp.expect('contract without amount', (select total_fc::text from public.contracts where id = v), null);
  update public.contracts set currency = 'AZN', total_amount = 50 where id = v;
  perform pg_temp.expect('contract back to azn', (select concat_ws(' ', currency, trim_scale(exchange_rate), total_fc) from public.contracts where id = v), 'AZN 1');
  perform pg_temp.expect('contract without rate', left(pg_temp.err(format('update public.contracts set currency = ''EUR'', exchange_rate = 0 where id = %L', v)), 16), 'fc_rate_required');

  insert into public.quotations (deal_id, quote_number, total_amount, currency, exchange_rate, total_fc)
  values ('00000000-0000-0000-0c06-0000000000d1', 'CUR6-Q1', 200, 'EUR', 2, 100) returning id into q;
  perform pg_temp.expect('quotation', (select concat_ws(' ', currency, trim_scale(exchange_rate), total_fc) from public.quotations where id = q), 'EUR 2 100.00');
  insert into public.quotations (deal_id, quote_number, total_amount)
  values ('00000000-0000-0000-0c06-0000000000d1', 'CUR6-Q2', 200) returning id into q;
  perform pg_temp.expect('azn quotation', (select concat_ws(' ', currency, trim_scale(exchange_rate), total_fc) from public.quotations where id = q), 'AZN 1');
end $$;

-- ── Rights ───────────────────────────────────────────────────────────────────
do $$
begin
  perform pg_temp.expect('helpers are internal', (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('_document_rate', '_expense_account_amount', '_document_currency_fields', 'expense_cash_out')
      and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))), '0');
  perform pg_temp.expect('one reimburse', (select count(*)::text from pg_proc where proname = 'reimburse_expense_atomic'), '1');
end $$;

rollback;
\echo ALL CHECKS PASSED
