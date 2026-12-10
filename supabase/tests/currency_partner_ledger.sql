-- Checks supabase/migrations/20261231210000_currency_partner_ledger.sql (CUR-5) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Payments in the currency of their invoice at another rate (gain, loss, part, several accounts, cancel), the
-- balance per currency, the reports in AZN and the immediate purchase.

begin;

set local client_min_messages = warning;
\ir ../migrations/20261231210000_currency_partner_ledger.sql
\ir ../migrations/20261231210000_currency_partner_ledger.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c05-00000000000a', 'cur5-a@example.test', '{"full_name": "Aynur Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0c05-00000000000b', 'cur5-b@example.test', '{"full_name": "Cur5 customers"}'),
  ('00000000-0000-0000-0c05-00000000000c', 'cur5-c@example.test', '{"full_name": "Cur5 none"}')
on conflict (id) do nothing;
insert into public.roles (name, permissions, description, is_system)
select 'Cur5 test: customers', '{"can_view_customers": true}'::jsonb, 'CUR-5 test', false
where not exists (select 1 from public.roles where name = 'Cur5 test: customers');
insert into public.roles (name, permissions, description, is_system)
select 'Cur5 test: none', '{}'::jsonb, 'CUR-5 test', false
where not exists (select 1 from public.roles where name = 'Cur5 test: none');
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c05-00000000000a';
update public.profiles set role_id = (select id from public.roles where name = 'Cur5 test: customers' limit 1), is_active = true
where id = '00000000-0000-0000-0c05-00000000000b';
update public.profiles set role_id = (select id from public.roles where name = 'Cur5 test: none' limit 1), is_active = true
where id = '00000000-0000-0000-0c05-00000000000c';

insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0c05-0000000000e1', 'CUR5-W', 'CUR5 anbar', false, now()) on conflict (id) do nothing;
insert into public.customers (id, full_name, entity_type) values
  ('00000000-0000-0000-0c05-0000000000c1', 'CUR5 müştəri', 'physical') on conflict (id) do nothing;
insert into public.suppliers (id, full_name, entity_type) values
  ('00000000-0000-0000-0c05-0000000000d1', 'CUR5 təchizatçı', 'legal') on conflict (id) do nothing;
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0c05-000000000001', 'CUR5-S', 'CUR5 sold', 0, 5, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c05-000000000002', 'CUR5-P', 'CUR5 bought', 0, 0, false, false, 'standard', 4, 'Ədəd')
on conflict (id) do nothing;
select public.adjust_warehouse_stock('00000000-0000-0000-0c05-000000000001', '00000000-0000-0000-0c05-0000000000e1', 1000);
select public.create_inventory_batch('00000000-0000-0000-0c05-000000000001', gen_random_uuid(), 'test_in', 150, 1000);
insert into public.company_settings (company_name, vat_unified_enabled, vat_gl_enabled) values ('CUR5 test', true, true);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c05-00000000000a","role":"authenticated"}', true);
create temp table acc as
select public.create_account_currency('C5U', 'Cur5 USD', 'Bank', 'USD', 10000, 1.7) as usd,
       public.create_account_currency('C5E', 'Cur5 EUR', 'Bank', 'EUR', 10000, 2) as eur,
       public.create_account_atomic('C5A', 'Cur5 Kassa', 'Kassa', 10000) as azn;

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
create or replace function pg_temp.line(p_product text, p_qty numeric, p_price numeric, p_cur text, p_rate numeric) returns jsonb language sql as $$
  select jsonb_build_object('product_id', '00000000-0000-0000-0c05-00000000000' || p_product, 'product_name', 'CUR5', 'quantity', p_qty,
    'unit_price', p_price, 'line_total', round(p_qty * p_price, 2), 'total', round(p_qty * p_price, 2), 'discount_percent', 0, 'vat_rate', 18,
    'currency', p_cur, 'exchange_rate', p_rate, 'warehouse_id', '00000000-0000-0000-0c05-0000000000e1')
$$;
-- A posted sale of p_price + 18% VAT, in a currency.
create or replace function pg_temp.sale(p_price numeric, p_cur text, p_rate numeric) returns uuid language plpgsql as $$
declare v uuid;
begin
  v := (public.save_sales_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('customer_id', '00000000-0000-0000-0c05-0000000000c1', 'doc_date', public.document_today()::text,
      'subtotal', 1, 'vat_total', 1, 'total_amount', 1, 'paid_amount', 0, 'remaining_balance', 1, 'vat_rate', 18, 'prices_include_vat', false,
      'currency', p_cur, 'exchange_rate', p_rate),
    'items', jsonb_build_array(pg_temp.line('1', 1, p_price, p_cur, p_rate)), 'payments', '[]'::jsonb)) ->> 'sale_id')::uuid;
  perform public.post_sales_invoice_draft(v);
  return v;
end $$;
create or replace function pg_temp.purchase(p_no text, p_price numeric, p_cur text, p_rate numeric) returns uuid language plpgsql as $$
declare v uuid;
begin
  v := (public.save_purchase_invoice_draft(jsonb_build_object(
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0c05-0000000000d1', 'doc_date', public.document_today()::text,
      'warehouse_id', '00000000-0000-0000-0c05-0000000000e1', 'invoice_number', p_no, 'total_amount', 999, 'paid_amount', 0,
      'debt_amount', 999, 'vat_rate', 18, 'prices_include_vat', false, 'currency', p_cur, 'exchange_rate', p_rate),
    'items', jsonb_build_array(pg_temp.line('2', 1, p_price, p_cur, p_rate)), 'payments', '[]'::jsonb)) ->> 'purchase_id')::uuid;
  perform public.post_purchase_invoice_draft(v);
  return v;
end $$;
create or replace function pg_temp.fc(p_account uuid, p_fc numeric, p_rate numeric) returns jsonb language sql as $$
  select jsonb_build_object('account_id', p_account, 'amount_fc', p_fc, 'rate', p_rate, 'method', 'transfer')
$$;
create or replace function pg_temp.azn(p_account uuid, p_amount numeric) returns jsonb language sql as $$
  select jsonb_build_object('account_id', p_account, 'amount', p_amount, 'method', 'cash')
$$;
-- Pays a document; answers "paid / left / exchange difference".
create or replace function pg_temp.pay(p_type text, p_doc uuid, p_lines jsonb) returns text language plpgsql as $$
declare r jsonb;
begin
  r := public.process_invoice_payment_event(jsonb_build_object('document_type', p_type, 'document_id', p_doc, 'lines', p_lines));
  if exists (select 1 from public.journal_entry_lines where journal_entry_id = (r->>'journal_entry_id')::uuid having sum(debit) <> sum(credit) or count(*) < 2) then
    raise exception 'FAIL unbalanced payment';
  end if;
  return trim_scale((r->>'paid_amount')::numeric) || ' / ' || trim_scale(coalesce(r->>'remaining_balance', r->>'debt_amount')::numeric) || ' / ' || trim_scale((r->>'fx_difference')::numeric);
end $$;
-- The ledger: debit - credit of a role.
create or replace function pg_temp.gl(p_role text) returns numeric language sql as $$
  select coalesce(sum(l.debit - l.credit), 0) from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id
   where c.code = public.gl_account_code_for_role(p_role)
$$;
create temp table g0 as select pg_temp.gl('fx_gain') as gain, pg_temp.gl('fx_loss') as loss;
create or replace function pg_temp.fx() returns text language sql as $$
  select trim_scale(g0.gain - pg_temp.gl('fx_gain')) || ' / ' || trim_scale(pg_temp.gl('fx_loss') - g0.loss) from g0
$$;
-- The partner's balances per currency: "cur receivable (fc) payable (fc)".
create or replace function pg_temp.cur(p_partner uuid) returns text language sql as $$
  select coalesce(string_agg(currency_code || ' ' || coalesce(trim_scale(receivable)::text, '-') || ' (' || coalesce(trim_scale(receivable_fc)::text, '-') || ') '
    || coalesce(trim_scale(payable)::text, '-') || ' (' || coalesce(trim_scale(payable_fc)::text, '-') || ')', ', ' order by currency_code), 'none')
  from public.party_currency_balances(p_partner)
$$;
-- Ledger = stored balance = general ledger, for every partner.
create or replace function pg_temp.whole() returns void language plpgsql as $$
declare r record;
begin
  select * into r from public.check_partner_ledger_integrity() x
   where x.partner_name like 'CUR5%' and (x.delta_stored <> 0 or x.delta_gl <> 0) limit 1;
  if found then raise exception 'FAIL ledger: %', r; end if;
end $$;
create temp table p as
select public._partner_ledger_partner('00000000-0000-0000-0c05-0000000000c1', null) as customer,
       public._partner_ledger_partner(null, '00000000-0000-0000-0c05-0000000000d1') as supplier;

do $$
begin
  perform pg_temp.expect('the partners', (select string_agg(x.name, ', ' order by x.name) from public.partners x, p where x.id in (p.customer, p.supplier)), 'CUR5 müştəri, CUR5 təchizatçı');
end $$;

-- 1. A sale of 118 USD at 1.70 = 200.60 AZN.
do $$
declare v uuid; a record; c uuid; st jsonb;
begin
  select * into a from acc;
  select customer into c from p;
  v := pg_temp.sale(100, 'USD', 1.7);
  perform pg_temp.expect('owed', pg_temp.cur(c), 'USD 200.6 (118) 0 (0)');
  -- More than is owed, in dollars: refused although the AZN would fit.
  perform pg_temp.expect('overpaid', split_part(pg_temp.err(format('select pg_temp.pay(''sale'', %L, jsonb_build_array(pg_temp.fc(%L, 120, 1.6)))', v, a.usd)), ':', 1), 'overpayment');
  -- 50 USD at 1.80: 90 AZN in, 85 off the invoice, a gain of 5.
  perform pg_temp.expect('part at a higher rate', pg_temp.pay('sale', v, jsonb_build_array(pg_temp.fc(a.usd, 50, 1.8))), '85 / 115.6 / 5');
  perform pg_temp.expect('gain', pg_temp.fx(), '5 / 0');
  perform pg_temp.expect('row', (select trim_scale(amount) || ' ' || trim_scale(settled_amount) from public.transactions where source_id = v), '90 85');
  perform pg_temp.expect('left', pg_temp.cur(c), 'USD 115.6 (68) 0 (0)');
  perform pg_temp.whole();
  -- The other 68 USD at 1.60: 108.80 in, 115.60 off, a loss of 6.80. The invoice is closed.
  perform pg_temp.expect('rest at a lower rate', pg_temp.pay('sale', v, jsonb_build_array(pg_temp.fc(a.usd, 68, 1.6))), '200.6 / 0 / -6.8');
  perform pg_temp.expect('loss', pg_temp.fx(), '5 / 6.8');
  perform pg_temp.expect('closed', pg_temp.cur(c), 'none');
  perform pg_temp.expect('invoice list', (select string_agg(trim_scale((x->>'amount')::numeric) || ' ' || (x->>'amount_fc'), ', ') from public.sales s, jsonb_array_elements(s.payments) x where s.id = v), '85 50.00, 115.6 68.00');
  perform pg_temp.expect('stored', (select trim_scale(balance)::text from public.customers where id = '00000000-0000-0000-0c05-0000000000c1'), '0');
  perform pg_temp.whole();
  st := public.get_partner_statement(c, public.document_today(), public.document_today());
  perform pg_temp.expect('statement', st->>'closing_balance', '0.00');
  perform pg_temp.expect('statement currency', (st->'currencies'->0->>'currency_code') || ' ' || (st->'currencies'->0->>'net_fc') || ' ' || (st->'currencies'->0->>'closing_fc'), 'USD 0.00 0.00');
  st := public.get_partner_statement(c, public.document_today() + 1, public.document_today() + 1);
  perform pg_temp.expect('nothing carried', jsonb_array_length(st->'currencies')::text, '0');
  -- Cancelled: the money goes back, the gain and loss with it.
  perform public.cancel_sales_invoice_atomic(v, 'test');
  perform pg_temp.expect('reversed', pg_temp.fx(), '0 / 0');
  perform pg_temp.expect('nothing open', pg_temp.cur(c), 'none');
  perform pg_temp.whole();
  perform pg_temp.expect('account as before', (select trim_scale(balance_fc) || ' ' || trim_scale(balance) from public.accounts where id = a.usd), '10000 17000');
end $$;

-- 2. Dollars and manats together, and manats alone.
do $$
declare v uuid; a record; c uuid; st jsonb;
begin
  select * into a from acc;
  select customer into c from p;
  v := pg_temp.sale(100, 'USD', 1.7);
  -- 100 USD at 1.75 (170 off, 175 in) and 30.60 AZN.
  perform pg_temp.expect('two accounts', pg_temp.pay('sale', v, jsonb_build_array(pg_temp.fc(a.usd, 100, 1.75), pg_temp.azn(a.azn, 30.6))), '200.6 / 0 / 5');
  perform pg_temp.expect('closed', pg_temp.cur(c), 'none');
  v := pg_temp.sale(100, 'USD', 1.7);
  perform pg_temp.expect('manats', pg_temp.pay('sale', v, jsonb_build_array(pg_temp.azn(a.azn, 100.3))), '100.3 / 100.3 / 0');
  perform pg_temp.expect('half left in dollars', pg_temp.cur(c), 'USD 100.3 (59) 0 (0)');
  st := public.get_partner_statement(c, public.document_today() + 1, public.document_today() + 1);
  perform pg_temp.expect('carried', (st->'currencies'->0->>'opening') || ' ' || (st->'currencies'->0->>'opening_fc') || ' ' || (st->'currencies'->0->>'closing_fc'), '100.30 59.00 59.00');
  -- Euros for a dollar invoice: their AZN, no difference.
  perform pg_temp.expect('another currency', pg_temp.pay('sale', v, jsonb_build_array(pg_temp.fc(a.eur, 10, 2.03))), '120.6 / 80 / 0');
  -- 47.06 USD × 1.70 = 80.002: closes the 80.00.
  perform pg_temp.expect('to the cent', pg_temp.pay('sale', v, jsonb_build_array(pg_temp.fc(a.usd, 47.06, 1.7))), '200.6 / 0 / 0');
  -- Dollars for a manat invoice: as before.
  v := pg_temp.sale(100, 'AZN', 1);
  perform pg_temp.expect('azn invoice', pg_temp.pay('sale', v, jsonb_build_array(pg_temp.fc(a.usd, 50, 1.8))), '90 / 28 / 0');
  perform pg_temp.expect('azn invoice row', (select settled_amount::text from public.transactions where source_id = v), null);
  perform pg_temp.whole();
  -- A payment sent the old way.
  perform public.process_invoice_payment_event(jsonb_build_object('document_type', 'sale', 'document_id', v, 'amount', 28, 'account_id', a.azn));
  perform pg_temp.expect('old way', pg_temp.cur(c), 'none');
  perform pg_temp.whole();
end $$;

-- 3. A purchase of 118 EUR at 1.97 = 232.46 AZN, paid at 2.05 and 1.90.
do $$
declare v uuid; a record; s uuid;
begin
  select * into a from acc;
  select supplier into s from p;
  v := pg_temp.purchase('CUR5-P1', 100, 'EUR', 1.97);
  perform pg_temp.expect('we owe', pg_temp.cur(s), 'EUR 0 (0) 232.46 (118)');
  perform pg_temp.expect('dearer', pg_temp.pay('purchase', v, jsonb_build_array(pg_temp.fc(a.eur, 100, 2.05))), '197 / 35.46 / -8');
  perform pg_temp.expect('a loss', pg_temp.fx(), '5 / 8');
  perform pg_temp.expect('we still owe', pg_temp.cur(s), 'EUR 0 (0) 35.46 (18)');
  perform pg_temp.expect('cheaper', pg_temp.pay('purchase', v, jsonb_build_array(pg_temp.fc(a.eur, 18, 1.9))), '232.46 / 0 / 1.26');
  perform pg_temp.expect('a gain', pg_temp.fx(), '6.26 / 8');
  perform pg_temp.expect('paid off', pg_temp.cur(s), 'none');
  perform pg_temp.expect('supplier', (select trim_scale(balance)::text from public.suppliers where id = '00000000-0000-0000-0c05-0000000000d1'), '0');
  perform pg_temp.whole();
  perform public.cancel_purchase_invoice_atomic(v, 'test');
  perform pg_temp.expect('reversed', pg_temp.fx(), '5 / 0');
  perform pg_temp.expect('nothing open', pg_temp.cur(s), 'none');
  perform pg_temp.whole();
  -- A debt in roubles and one in manats are kept apart; the debtor report knows the currency.
  v := pg_temp.purchase('CUR5-P2', 1000, 'RUB', 0.0215);
  v := pg_temp.purchase('CUR5-P3', 100, 'AZN', 1);
  perform pg_temp.expect('two currencies', pg_temp.cur(s), 'AZN 0 (0) 118 (118), RUB 0 (0) 25.37 (1180)');
  perform pg_temp.expect('open items', (select string_agg(currency_code || ' ' || coalesce(trim_scale(remaining_fc)::text, '-'), ', ' order by currency_code) from public._partner_open_items(public.document_today(), s)), 'AZN -, RUB 1180');
end $$;

-- 4. Who may see it.
do $$
declare c uuid; s uuid; v uuid;
begin
  select customer, supplier into c, s from p;
  v := pg_temp.sale(100, 'USD', 1.7);
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c05-00000000000b","role":"authenticated"}', true);
  perform pg_temp.expect('customers only', pg_temp.cur(c) || '; ' || pg_temp.cur(s), 'USD 200.6 (118) - (-); none');
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c05-00000000000c","role":"authenticated"}', true);
  perform pg_temp.expect('nobody', pg_temp.err('select * from public.party_currency_balances()'), 'forbidden: İcazəniz yoxdur');
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c05-00000000000a","role":"authenticated"}', true);
  perform public.cancel_sales_invoice_atomic(v, 'test');
  if has_function_privilege('anon', 'public.party_currency_balances(uuid,date)', 'execute')
     or has_function_privilege('anon', 'public._document_booking_rate(text,numeric,numeric,numeric)', 'execute')
     or has_function_privilege('authenticated', 'public._settle_payment_lines(jsonb,text,numeric,numeric)', 'execute')
     or has_function_privilege('authenticated', 'public._post_payment_lines(text,jsonb,text,text,text,uuid,text)', 'execute') then
    raise exception 'FAIL functions are open';
  end if;
end $$;

-- 5. Reports: 1 × 100 USD at 1.70 (its cost is 150 AZN) sold above its cost.
do $$
declare v uuid; w jsonb;
begin
  v := pg_temp.sale(100, 'USD', 1.7);
  perform pg_temp.expect('not below cost', (select count(*)::text from public.guard_check_b6('{}', null) where entity_id = v and fingerprint like '%below_cost%'), '0');
  v := pg_temp.sale(80, 'USD', 1.7);
  perform pg_temp.expect('below cost', (select trim_scale(amount)::text from public.guard_check_b6('{}', null) where entity_id = v and fingerprint like '%below_cost%'), '14');
  -- Sold so far: 100 + 100 + 100 + 80 USD and 100 AZN (the cancelled ones do not count).
  perform pg_temp.expect('top revenue', (select trim_scale((x->>'amount')::numeric)::text from jsonb_array_elements(public.home_top_revenue('products', public.document_today(), public.document_today(), 50)) x
    where x->>'key' = '00000000-0000-0000-0c05-000000000001'), '746');
  w := public.assistant_watch_context('purchase', '00000000-0000-0000-0c05-0000000000d1', array['00000000-0000-0000-0c05-000000000002'::uuid]);
  perform pg_temp.expect('usual price', w->'products'->'00000000-0000-0000-0c05-000000000002'->>'usual_price', '60.75');
end $$;

-- 6. The immediate purchase: 2 × 100 EUR at 1.97 + VAT.
do $$
declare v uuid; r jsonb;
begin
  r := public.process_purchase_receipt_event(jsonb_build_object('invoice_number', 'CUR5-I1',
    'header', jsonb_build_object('supplier_id', '00000000-0000-0000-0c05-0000000000d1', 'warehouse_id', '00000000-0000-0000-0c05-0000000000e1',
      'total_amount', 464.92, 'paid_amount', 0, 'vat_amount', 70.92, 'vat_mode', 'exclusive', 'currency', 'EUR', 'exchange_rate', 1.97, 'total_fc', 236),
    'items', jsonb_build_array(pg_temp.line('2', 2, 100, 'EUR', 1.97))));
  v := (r->>'purchase_id')::uuid;
  perform pg_temp.expect('header', (select trim_scale(total_amount) || ' ' || currency || ' ' || trim_scale(exchange_rate) || ' ' || trim_scale(total_fc) from public.purchases where id = v), '464.92 EUR 1.97 236');
  perform pg_temp.expect('line', (select trim_scale(unit_price) || ' ' || currency || ' ' || trim_scale(exchange_rate) from public.purchase_items where purchase_id = v), '100 EUR 1.97');
  perform pg_temp.expect('layer', (select string_agg(trim_scale(unit_cost)::text, ',') from public.inventory_batches where document_id = v), '197');
  perform pg_temp.expect('buy price', (select trim_scale(buy_price)::text from public.products where id = '00000000-0000-0000-0c05-000000000002'), '197');
  perform pg_temp.whole();
  perform pg_temp.expect('no rate', split_part(pg_temp.err($q$select public.process_purchase_receipt_event(jsonb_build_object('header',
    '{"supplier_id": "00000000-0000-0000-0c05-0000000000d1", "total_amount": 10, "currency": "EUR"}'::jsonb, 'items', jsonb_build_array(pg_temp.line('2', 1, 10, 'EUR', 2))))$q$), ':', 1), 'fc_rate_required');
  -- A form that knows nothing about currencies.
  r := public.process_purchase_receipt_event(jsonb_build_object('invoice_number', 'CUR5-I2',
    'header', '{"supplier_id": "00000000-0000-0000-0c05-0000000000d1", "warehouse_id": "00000000-0000-0000-0c05-0000000000e1", "total_amount": 20, "paid_amount": 0}'::jsonb,
    'items', jsonb_build_array(pg_temp.line('2', 2, 10, 'AZN', 1) - 'currency' - 'exchange_rate')));
  v := (r->>'purchase_id')::uuid;
  perform pg_temp.expect('azn header', (select currency || ' ' || trim_scale(exchange_rate) || ' ' || coalesce(total_fc::text, '-') from public.purchases where id = v), 'AZN 1 -');
  perform pg_temp.expect('azn layer', (select string_agg(trim_scale(unit_cost)::text, ',') from public.inventory_batches where document_id = v), '10');
end $$;

select 'ALL CHECKS PASSED';
rollback;
