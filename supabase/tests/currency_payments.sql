-- Checks supabase/migrations/20261231180000_currency_payments.sql (CUR-2) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. Any failed check raises an exception; the last line prints
-- ALL CHECKS PASSED. Runs in one transaction and rolls it back.

begin;

insert into public.roles (name, permissions, description, is_system)
select 'Cur2 test: finance', '{"can_view_finance": true, "can_manage_finance": true, "can_edit_sales": true, "can_create_invoice": true}'::jsonb, 'CUR-2 test', false
where not exists (select 1 from public.roles where name = 'Cur2 test: finance');
insert into public.roles (name, permissions, description, is_system)
select 'Cur2 test: none', '{}'::jsonb, 'CUR-2 test', false
where not exists (select 1 from public.roles where name = 'Cur2 test: none');
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c02-00000000000e', 'cur2-e@example.test', '{"full_name": "Cur2 Finance"}'),
  ('00000000-0000-0000-0c02-00000000000f', 'cur2-f@example.test', '{"full_name": "Cur2 None"}')
on conflict (id) do nothing;
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Cur2 test: finance' limit 1)
where id = '00000000-0000-0000-0c02-00000000000e';
update public.profiles set is_active = true, role_id = (select id from public.roles where name = 'Cur2 test: none' limit 1)
where id = '00000000-0000-0000-0c02-00000000000f';

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.expect(p_step text, p_ok boolean) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAIL %', p_step; end if;
end $$;
create or replace function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return '';
exception when others then
  return sqlerrm;
end $$;
-- The account's balance in its currency and in AZN as "fc/azn"; the AZN one also equals its transactions.
create or replace function pg_temp.bal(p uuid) returns text language plpgsql as $$
declare r record;
begin
  select a.balance_fc, a.balance, coalesce((select sum(case when t.type = 'Mədaxil' then t.amount else -t.amount end) from public.transactions t where t.account_id = a.id), 0) as rows
    into r from public.accounts a where a.id = p;
  if r.balance <> r.rows then raise exception 'FAIL account balance % is not its rows %', r.balance, r.rows; end if;
  return trim(to_char(r.balance_fc, 'FM999999990.00')) || '/' || trim(to_char(r.balance, 'FM999999990.00'));
end $$;
-- debit - credit of a ledger role, and whether every entry balances.
create or replace function pg_temp.gl(p_role text) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0) from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id
   where c.code = public.gl_account_code_for_role(p_role);
$$;
create or replace function pg_temp.balanced() returns boolean language sql as $$
  select not exists (select 1 from public.journal_entry_lines group by journal_entry_id having abs(sum(debit - credit)) > 0.001);
$$;

delete from public.exchange_rates where currency_code in ('USD', 'EUR', 'IRR');
insert into public.exchange_rates (currency_code, rate_date, rate_to_azn, source) values
  ('USD', '2001-01-01', 1.6, 'cbar'), ('USD', public.document_today(), 1.65, 'cbar'), ('USD', public.document_today(), 1.7, 'manual'),
  ('EUR', public.document_today(), 2, 'cbar');
select pg_temp.expect('manual rate wins', public._currency_rate('USD', public.document_today()) = 1.7);
select pg_temp.expect('an earlier day', public._currency_rate('USD', '2005-01-01') = 1.6);
select pg_temp.expect('no rate', public._currency_rate('IRR', public.document_today()) is null);

-- ─── Opening balance ─────────────────────────────────────────────────────────

select pg_temp.as_user('00000000-0000-0000-0c02-00000000000f');
select pg_temp.expect('account forbidden', pg_temp.err($q$select public.create_account_currency('C2X', 'Cur2 X', 'Bank', 'USD', 10, 1.7)$q$) like 'forbidden%');
select pg_temp.expect('transfer forbidden', pg_temp.err($q$select public.post_cash_transfer_fc('{}')$q$) like '%icazəniz yoxdur%');

select pg_temp.as_user('00000000-0000-0000-0c02-00000000000e');
create temp table g0 as select pg_temp.gl('opening_balance') as opening, pg_temp.gl('fx_gain') as gain, pg_temp.gl('fx_loss') as loss,
  pg_temp.gl('ar_customers') as ar, pg_temp.gl('ap_suppliers') as ap;
create temp table ids as
select public.create_account_currency('C2U', 'Cur2 USD', 'Bank', 'USD', 1000, 1.7) as usd,
       public.create_account_currency('C2E', 'Cur2 EUR', 'Bank', 'EUR') as eur,
       public.create_account_currency('C2R', 'Cur2 IRR', 'Kassa', 'IRR') as irr,
       public.create_account_atomic('C2A', 'Cur2 Kassa', 'Kassa', 1000) as azn,
       gen_random_uuid() as partner;
insert into public.partners (id, name, is_customer, is_supplier) select partner, 'Cur2 Partner', true, true from ids;
update g0 set opening = opening - 1000; -- the AZN account above

select pg_temp.expect('opening 1000 USD', pg_temp.bal((select usd from ids)) = '1000.00/1700.00');
select pg_temp.expect('opening on the opening balance role', pg_temp.gl('opening_balance') - (select opening from g0) = -1700);
select public.set_account_opening_balance_fc((select usd from ids), 500, 1.6);
select pg_temp.expect('opening changed', pg_temp.bal((select usd from ids)) = '500.00/800.00');
select pg_temp.expect('the old entry is reversed', pg_temp.gl('opening_balance') - (select opening from g0) = -800);
select pg_temp.expect('one opening row', (select count(*) from public.transactions where account_id = (select usd from ids)) = 1);
select pg_temp.expect('the row has its currency', (select currency_code = 'USD' and amount_fc = 500 and rate = 1.6 and amount = 800 from public.transactions where account_id = (select usd from ids)));
select pg_temp.expect('opening needs a rate', pg_temp.err(format('select public.set_account_opening_balance_fc(%L, 10, null)', (select usd from ids))) like 'fc_rate_required%');
select pg_temp.expect('opening of an AZN account', pg_temp.err(format('select public.set_account_opening_balance_fc(%L, 10, 1)', (select azn from ids))) like 'invalid_currency%');
select public.set_account_opening_balance_fc((select irr from ids), 100000000, 0.0000012);
select pg_temp.expect('rials', pg_temp.bal((select irr from ids)) = '100000000.00/120.00');
select public.set_account_opening_balance_fc((select irr from ids), 0, 0.0000012);
select pg_temp.expect('opening taken away', pg_temp.bal((select irr from ids)) = '0.00/0.00');

-- ─── Receipts and payments ───────────────────────────────────────────────────

-- 100 USD and 30 AZN from a customer: one payment, two accounts.
select public.create_partner_payment(jsonb_build_object('partner_id', partner, 'payment_type', 'in', 'payment_method', 'lines', 'payment_date', public.document_today(),
  'lines', jsonb_build_array(
    jsonb_build_object('account_id', usd, 'amount_fc', 100, 'rate', 1.7, 'method', 'transfer'),
    jsonb_build_object('account_id', azn, 'amount', 30, 'method', 'cash')))) from ids;
select pg_temp.expect('received', pg_temp.bal((select usd from ids)) = '600.00/970.00' and pg_temp.bal((select azn from ids)) = '0.00/1030.00');
select pg_temp.expect('payment row', (select currency_code = 'USD' and amount_fc = 100 and rate = 1.7 and amount = 170 from public.payments where cash_account_id = (select usd from ids)));
select pg_temp.expect('an AZN payment row keeps nulls', (select currency_code is null and amount_fc is null from public.payments where cash_account_id = (select azn from ids)));
select pg_temp.expect('receivable in AZN', pg_temp.gl('ar_customers') - (select ar from g0) = -200);

-- A supplier payment; the AZN may close the debt to the cent (58.82 USD = 99.994 AZN, the debt is 100).
select public.create_partner_payment(jsonb_build_object('partner_id', partner, 'payment_type', 'out', 'payment_method', 'lines', 'payment_date', public.document_today(),
  'lines', jsonb_build_array(jsonb_build_object('account_id', usd, 'amount', 100, 'amount_fc', 58.82, 'rate', 1.7, 'method', 'transfer')))) from ids;
select pg_temp.expect('paid', pg_temp.bal((select usd from ids)) = '541.18/870.00' and pg_temp.gl('ap_suppliers') - (select ap from g0) = 100);

select pg_temp.expect('wrong AZN refused', pg_temp.err(format($q$select public.create_partner_payment(jsonb_build_object('partner_id', %L, 'payment_type', 'in', 'payment_method', 'lines',
  'lines', jsonb_build_array(jsonb_build_object('account_id', %L, 'amount', 100, 'amount_fc', 50, 'rate', 1.7))))$q$, partner, usd)) like 'fc_amount_mismatch%') from ids;
select pg_temp.expect('no rate refused', pg_temp.err(format($q$select public.create_partner_payment(jsonb_build_object('partner_id', %L, 'payment_type', 'in', 'payment_method', 'lines',
  'lines', jsonb_build_array(jsonb_build_object('account_id', %L, 'amount', 100))))$q$, partner, usd)) like 'foreign_account_blocked%') from ids;
select pg_temp.expect('a plain payment refused', pg_temp.err(format($q$select public.create_partner_payment(jsonb_build_object('partner_id', %L, 'payment_type', 'in', 'payment_method', 'bank', 'amount', 5, 'cash_account_id', %L))$q$, partner, usd)) like 'foreign_account_blocked%') from ids;
-- 541.18 USD are there, worth 870 AZN in the books: 541 can go out at any rate, 542 cannot.
select pg_temp.expect('not enough dollars', pg_temp.err(format($q$select public.create_partner_payment(jsonb_build_object('partner_id', %L, 'payment_type', 'out', 'payment_method', 'lines',
  'lines', jsonb_build_array(jsonb_build_object('account_id', %L, 'amount_fc', 542, 'rate', 1.5))))$q$, partner, usd)) like 'insufficient_balance%') from ids;

-- An invoice payment from a foreign account, then its reversal.
create temp table lines as select public._payment_lines(jsonb_build_array(jsonb_build_object('account_id', usd, 'amount_fc', 10, 'rate', 1.7, 'method', 'Bank'))) as l from ids;
select pg_temp.expect('lines carry the currency', (select (l -> 0 ->> 'amount')::numeric = 17 and (l -> 0 ->> 'amount_fc')::numeric = 10 from lines));
create temp table doc as select gen_random_uuid() as id;
select public._post_payment_lines('in', (select l from lines), 'Satış Ödənişi', 'cur2', 'sale', (select id from doc), null);
select pg_temp.expect('invoice paid', pg_temp.bal((select usd from ids)) = '551.18/887.00');
select public.reverse_document_cash_transactions('sale', (select id from doc), 'DOC-X1', 'test');
select pg_temp.expect('invoice payment reversed in both currencies', pg_temp.bal((select usd from ids)) = '541.18/870.00');
select pg_temp.expect('entries balance', pg_temp.balanced());

-- Every other flow stays closed.
select pg_temp.expect('expense refused', pg_temp.err(format($q$select public.post_cash_transaction(%L, 'Məxaric', 10, 'Digər', 'cur2')$q$, usd)) like 'foreign_account_blocked%') from ids;
select pg_temp.expect('plain transfer refused', pg_temp.err(format($q$select public.post_cash_transfer(jsonb_build_object('from_account_id', %L, 'to_account_id', %L, 'amount', 10))$q$, azn, usd)) like 'foreign_account_blocked%') from ids;
select pg_temp.expect('a currency row on an AZN account refused', pg_temp.err(format($q$insert into public.transactions (account_id, type, amount, amount_fc, rate, category) values (%L, 'Mədaxil', 17, 10, 1.7, 'Test')$q$, azn)) like 'foreign_account_blocked%') from ids;
select pg_temp.expect('the AZN of a row cannot drift', pg_temp.err(format($q$update public.transactions set amount = 5 where account_id = %L and category = 'İlkin Qalıq'$q$, usd)) like 'fc_amount_mismatch%') from ids;
select pg_temp.expect('other guards stay', exists (select 1 from pg_trigger where tgrelid = 'public.expenses'::regclass and tgname = 'trg_foreign_account_vat_account_id'));

-- ─── Transfers ───────────────────────────────────────────────────────────────

-- USD to AZN below the rate: 100 USD are worth 170, 165 came in: 5 AZN loss; 2 USD fee.
create temp table tr as select public.post_cash_transfer_fc(jsonb_build_object('from_account_id', usd, 'to_account_id', azn, 'amount', 100, 'amount_to', 165, 'fee_amount', 2,
  'transfer_date', public.document_today(), 'idempotency_key', 'cur2-1')) as r from ids;
select pg_temp.expect('USD to AZN', pg_temp.bal((select usd from ids)) = '439.18/696.60' and pg_temp.bal((select azn from ids)) = '0.00/1195.00');
select pg_temp.expect('loss', pg_temp.gl('fx_loss') - (select loss from g0) = 5 and pg_temp.gl('fx_gain') = (select gain from g0));
select pg_temp.expect('transfer row', (select from_currency = 'USD' and to_currency = 'AZN' and amount_from = 100 and amount_to = 165 and fee_from = 2
  and amount = 170 and fee_amount = 3.4 and azn_in = 165 from public.cash_transfers where id = (select (r ->> 'transfer_id')::uuid from tr)));
select pg_temp.expect('the same key is one transfer', (select (public.post_cash_transfer_fc('{"idempotency_key": "cur2-1"}') ->> 'transfer_id') = (r ->> 'transfer_id') from tr));
select public.cancel_cash_transfer((select (r ->> 'transfer_id')::uuid from tr), 'test');
select pg_temp.expect('cancelled in both currencies', pg_temp.bal((select usd from ids)) = '541.18/870.00' and pg_temp.bal((select azn from ids)) = '0.00/1030.00');
select pg_temp.expect('loss taken back', pg_temp.gl('fx_loss') = (select loss from g0));

-- USD to EUR: 100 USD = 170, 90 EUR = 180: 10 AZN gain.
truncate tr;
insert into tr select public.post_cash_transfer_fc(jsonb_build_object('from_account_id', usd, 'to_account_id', eur, 'amount', 100, 'amount_to', 90)) from ids;
select pg_temp.expect('USD to EUR', pg_temp.bal((select usd from ids)) = '441.18/700.00' and pg_temp.bal((select eur from ids)) = '90.00/180.00');
select pg_temp.expect('gain', pg_temp.gl('fx_gain') - (select gain from g0) = -10);
-- The euros are spent: the transfer cannot be cancelled.
select public.create_partner_payment(jsonb_build_object('partner_id', partner, 'payment_type', 'out', 'payment_method', 'lines', 'payment_date', public.document_today(),
  'lines', jsonb_build_array(jsonb_build_object('account_id', eur, 'amount_fc', 50, 'rate', 2)))) from ids;
select pg_temp.expect('spent money', pg_temp.err(format('select public.cancel_cash_transfer(%L, %L)', (select r ->> 'transfer_id' from tr), 'test')) like '%artıq xərclənib%');

-- AZN to rials with no rate yet: the transfer gives the rate, no difference.
select public.post_cash_transfer_fc(jsonb_build_object('from_account_id', azn, 'to_account_id', irr, 'amount', 120, 'amount_to', 100000000)) from ids;
select pg_temp.expect('AZN to IRR', pg_temp.bal((select irr from ids)) = '100000000.00/120.00' and pg_temp.bal((select azn from ids)) = '0.00/910.00');
select pg_temp.expect('USD to IRR without a rate', pg_temp.err(format($q$select public.post_cash_transfer_fc(jsonb_build_object('from_account_id', %L, 'to_account_id', %L, 'amount', 1, 'amount_to', 100))$q$, usd, irr)) like 'fc_rate_required%') from ids;
select pg_temp.expect('not enough for the transfer', pg_temp.err(format($q$select public.post_cash_transfer_fc(jsonb_build_object('from_account_id', %L, 'to_account_id', %L, 'amount', 441, 'amount_to', 700, 'fee_amount', 1))$q$, usd, azn)) like 'insufficient_balance%') from ids;
select pg_temp.expect('two AZN accounts', pg_temp.err(format($q$select public.post_cash_transfer_fc(jsonb_build_object('from_account_id', %L, 'to_account_id', (select id from public.accounts where currency_code = 'AZN' and id <> %L limit 1), 'amount', 1, 'amount_to', 1))$q$, azn, azn)) <> '') from ids;
-- AZN to AZN as before.
select public.create_account_atomic('C2B', 'Cur2 Kassa B', 'Kassa', 0);
select public.post_cash_transfer(jsonb_build_object('from_account_id', azn, 'to_account_id', (select id from public.accounts where code = 'C2B'), 'amount', 10)) from ids;
select pg_temp.expect('AZN transfer', pg_temp.bal((select azn from ids)) = '0.00/900.00' and (select amount_from is null from public.cash_transfers where from_account_id = (select azn from ids) and amount = 10));

-- A deleted row and a full reconciliation leave both balances right.
delete from public.transactions where account_id = (select usd from ids) and category = 'İlkin Qalıq';
select public.reconcile_account_balance_atomic((select usd from ids));
select pg_temp.expect('deleted row', pg_temp.bal((select usd from ids)) = '-58.82/-100.00');
select pg_temp.expect('entries balance at the end', pg_temp.balanced());

select pg_temp.expect('grants',
  not has_function_privilege('anon', 'public.post_cash_transfer_fc(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.set_account_opening_balance_fc(uuid, numeric, numeric)', 'execute')
  and not has_function_privilege('authenticated', 'public._post_cash_fc(uuid, text, numeric, numeric, text, text, text, uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.post_cash_transfer_fc(jsonb)', 'execute'));

rollback;
select 'ALL CHECKS PASSED';
