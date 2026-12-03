-- Checks supabase/migrations/20261212100000_founder_1c_model.sql (COA-5) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- The old path (no model in the payload) posts the four old kinds exactly as before (OWN-1 / COA-2, untagged
-- lines). With model = '1c': every kind posts its lines on the national codes, founder lines carry the
-- founder; capital pays 302 first, then 301; a drawing takes what the company owes first (504), the rest 217;
-- a product withdrawal moves stock, lots and FIFO cost like a sale and its cancel restores them; settlement
-- and offset limits; founder_balances() equals the ledger; a missing role raises gl_role_missing:<role>.

begin;

-- Other tests re-apply COA-2 (20261210100000), which redefines post_owner_transaction without the founder
-- branch: apply this migration again first (this also checks it runs twice).
set local client_min_messages = warning;
\ir ../migrations/20261212100000_founder_1c_model.sql
reset client_min_messages;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c05-00000000000a', 'coa5-a@example.test', '{"full_name": "Aysel Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0c05-00000000000b', 'coa5-v@example.test', '{"full_name": "Vüqar Baxış", "role_name": "Manager"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0c05-0000000000f1', 'COA5 viewer', '{"can_view_finance": true}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true where id = '00000000-0000-0000-0c05-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0c05-0000000000f1', is_active = true where id = '00000000-0000-0000-0c05-00000000000b';

insert into public.accounts (id, code, name, type, balance) values
  ('00000000-0000-0000-0c05-0000000000a1', 'COA5-K', 'COA5 Kassa', 'Kassa', 0)
on conflict (id) do nothing;
insert into public.partners (id, name, full_name, entity_type, is_customer, is_supplier, created_at, credit_limit, is_deleted) values
  ('00000000-0000-0000-0c05-0000000000c1', 'Founder One', 'Founder One', 'physical', false, false, now(), 0, false),
  ('00000000-0000-0000-0c05-0000000000c2', 'Founder Two', 'Founder Two', 'physical', false, false, now(), 0, false),
  ('00000000-0000-0000-0c05-0000000000c3', 'Founder Old', 'Founder Old', 'physical', false, false, now(), 0, false)
on conflict (id) do nothing;
insert into public.warehouses (id, code, name, is_default, created_at) values
  ('00000000-0000-0000-0c05-0000000000e1', 'COA5-W', 'COA5 anbar', false, now())
on conflict (id) do nothing;
-- G goods (FIFO layers 4 @ 10 then 6 @ 12), L lot-tracked goods, S a service, Q Polywood.
insert into public.products (id, code, name, stock, buy_price, is_service, is_composite, inventory_mode, full_sheet_length_m, unit) values
  ('00000000-0000-0000-0c05-000000000001', 'COA5-G', 'COA5 goods', 0, 11, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c05-000000000002', 'COA5-L', 'COA5 lot goods', 0, 7, false, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c05-000000000003', 'COA5-S', 'COA5 service', 0, 0, true, false, 'standard', 4, 'Ədəd'),
  ('00000000-0000-0000-0c05-000000000004', 'COA5-Q', 'COA5 plywood', 0, 5, false, false, 'polywood', 4, 'Vərəq')
on conflict (id) do nothing;

do $$
declare
  g uuid := '00000000-0000-0000-0c05-000000000001';
  l uuid := '00000000-0000-0000-0c05-000000000002';
  w uuid := '00000000-0000-0000-0c05-0000000000e1';
begin
  perform public.adjust_warehouse_stock(g, w, 10);
  perform public.create_inventory_batch(g, gen_random_uuid(), 'test_in', 10, 4);
  update public.inventory_batches set created_at = now() - interval '2 days' where product_id = g and unit_cost = 10;
  perform public.create_inventory_batch(g, gen_random_uuid(), 'test_in', 12, 6);
  perform public.lot_ctx_begin(jsonb_build_object('doc_type', 'test_in', 'doc_id', gen_random_uuid(), 'product_id', l,
    'new_lot', jsonb_build_object('lot_no', 'COA5-L-1', 'exp_date', (public.document_today() + 30)::text)));
  perform public.adjust_warehouse_stock(l, w, 5);
  perform public.lot_ctx_end();
  perform public.lot_ctx_begin(jsonb_build_object('doc_type', 'test_in', 'doc_id', gen_random_uuid(), 'product_id', l,
    'new_lot', jsonb_build_object('lot_no', 'COA5-L-2', 'exp_date', (public.document_today() + 60)::text)));
  perform public.adjust_warehouse_stock(l, w, 5);
  perform public.lot_ctx_end();
  perform public.create_inventory_batch(l, gen_random_uuid(), 'test_in', 7, 10);
end $$;

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.bal(p uuid) returns numeric language sql as $$ select balance from public.accounts where id = p $$;
create or replace function pg_temp.stock(p uuid) returns numeric language sql as $$
  select coalesce(sum(current_stock), 0) from public.warehouse_stocks where product_id = p and warehouse_id = '00000000-0000-0000-0c05-0000000000e1'
$$;
create or replace function pg_temp.lot_qty(p text) returns numeric language sql as $$
  select coalesce((select sum(qty) from public.stock_lot_balances where lot_id = (select id from public.stock_lots where lot_no = p)), 0)
$$;
create or replace function pg_temp.op(p_kind text, p_amount numeric, p_owner text default '00000000-0000-0000-0c05-0000000000c1', p_extra jsonb default '{}') returns jsonb language sql as $$
  select public.post_owner_transaction(jsonb_build_object('model', '1c', 'kind', p_kind, 'owner_id', p_owner,
    'account_id', '00000000-0000-0000-0c05-0000000000a1', 'amount', p_amount) || p_extra)
$$;
create or replace function pg_temp.old(p_kind text, p_amount numeric) returns jsonb language sql as $$
  select public.post_owner_transaction(jsonb_build_object('kind', p_kind, 'owner_id', '00000000-0000-0000-0c05-0000000000c3',
    'account_id', '00000000-0000-0000-0c05-0000000000a1', 'amount', p_amount))
$$;
-- The journal of an operation: 'code:debit/credit[*]' (* = carries the founder), cash shown as CASH.
create or replace function pg_temp.lines_of(p jsonb) returns text language sql as $$
  select string_agg(case when c.code ~ '^22[13][.]' then 'CASH' else c.code end || ':' || trim_scale(l.debit) || '/' || trim_scale(l.credit)
                    || case when l.partner_id = o.owner_id then '*' else '' end, ',' order by l.debit desc, c.code)
  from public.owner_transactions o join public.journal_entry_lines l on l.journal_entry_id = o.journal_entry_id
  join public.chart_of_accounts c on c.id = l.coa_id where o.id = (p ->> 'id')::uuid
$$;
create or replace function pg_temp.fb(p_owner text default '00000000-0000-0000-0c05-0000000000c1') returns jsonb language sql as $$
  select to_jsonb(b) - 'owner_name' - 'last_date' - 'owner_id' from public.founder_balances() b where b.owner_id = p_owner::uuid
$$;
create or replace function pg_temp.expect(p_what text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL %: got %, want %', p_what, p_got, p_want; end if;
end $$;

set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0c05-00000000000a');

-- 1. The old path: no model, the four old kinds post as on main (OWN-1 lines, no founder tag).
do $$
begin
  perform pg_temp.expect('old capital', pg_temp.lines_of(pg_temp.old('capital_in', 1000)), 'CASH:1000/0,301.01:0/1000');
  perform pg_temp.expect('old loan', pg_temp.lines_of(pg_temp.old('loan_in', 300)), 'CASH:300/0,504.01:0/300');
  perform pg_temp.expect('old repay', pg_temp.lines_of(pg_temp.old('loan_repay', 100)), '504.01:100/0,CASH:0/100');
  perform pg_temp.expect('old drawing', pg_temp.lines_of(pg_temp.old('drawing', 50)), '217.01:50/0,CASH:0/50');
  if exists (select 1 from public.owner_transactions where owner_id = '00000000-0000-0000-0c05-0000000000c3' and model <> 'own1') then
    raise exception 'FAIL old path marked 1c';
  end if;
  begin perform pg_temp.old('loan_out', 10); raise exception 'FAIL old path took a new kind';
  exception when sqlstate '22023' then null; end;
  -- Its untagged lines still count for the founder (entry -> operation -> founder).
  perform pg_temp.expect('old founder balances', pg_temp.fb('00000000-0000-0000-0c05-0000000000c3')::text,
    jsonb_build_object('capital_registered', 1000.00, 'capital_unpaid', 0.00, 'loan_payable', 200.00, 'dividends_payable', 0.00,
      'drawings', 50.00, 'loan_receivable', 0.00, 'goods_receivable', 0.00, 'company_owes', 200.00, 'founder_owes', 50.00, 'net', 150.00)::text);
end $$;

-- 2. Every kind the 1C way.
do $$
declare r jsonb; v_reg jsonb; v_dd jsonb; v_rows bigint;
begin
  -- Capital: registered 1000 (302 / 301), paid 600 then 700: 302 first, the excess to 301.
  v_reg := pg_temp.op('capital_register', 1000, p_extra => '{"account_id": null}');
  perform pg_temp.expect('capital_register', pg_temp.lines_of(v_reg), '302.01:1000/0*,301.01:0/1000*');
  if (select account_id from public.owner_transactions where id = (v_reg ->> 'id')::uuid) is not null then raise exception 'FAIL register has an account'; end if;
  perform pg_temp.expect('capital_in 1', pg_temp.lines_of(pg_temp.op('capital_in', 600)), 'CASH:600/0,302.01:0/600*');
  r := pg_temp.op('capital_in', 700);
  perform pg_temp.expect('capital_in 2', pg_temp.lines_of(r), 'CASH:700/0,301.01:0/300*,302.01:0/400*');
  perform pg_temp.expect('capital settled', (r ->> 'settled'), '400.00');
  -- Loans both ways.
  perform pg_temp.expect('loan_in', pg_temp.lines_of(pg_temp.op('loan_in', 500)), 'CASH:500/0,504.01:0/500*');
  perform pg_temp.expect('loan_repay', pg_temp.lines_of(pg_temp.op('loan_repay', 100)), '504.01:100/0*,CASH:0/100');
  perform pg_temp.expect('loan_out', pg_temp.lines_of(pg_temp.op('loan_out', 250)), '233.01:250/0*,CASH:0/250');
  perform pg_temp.expect('loan_out_return', pg_temp.lines_of(pg_temp.op('loan_out_return', 50)), 'CASH:50/0,233.01:0/50*');
  -- Dividends: declared from 343.01, paid from 534.01.
  v_dd := pg_temp.op('dividend_declare', 400, p_extra => '{"account_id": null}');
  perform pg_temp.expect('dividend_declare', pg_temp.lines_of(v_dd), '343.01:400/0,534.01:0/400*');
  perform pg_temp.expect('dividend_pay', pg_temp.lines_of(pg_temp.op('dividend_pay', 150)), '534.01:150/0*,CASH:0/150');
  -- Drawing 500 with 400 owed on the loan: 400 against 504, 100 to 217.
  r := pg_temp.op('drawing', 500);
  perform pg_temp.expect('drawing split', pg_temp.lines_of(r), '504.01:400/0*,217.01:100/0*,CASH:0/500');
  -- Nothing owed now: the whole drawing is 217.
  perform pg_temp.expect('drawing all 217', pg_temp.lines_of(pg_temp.op('drawing', 20)), '217.01:20/0*,CASH:0/20');
  -- Offset: 534 (250 left) against 217 (120).
  perform pg_temp.expect('offset', pg_temp.lines_of(pg_temp.op('offset', 120, p_extra => '{"offset_from": "owner_drawings", "offset_to": "dividends_payable"}')),
    '534.01:120/0*,217.01:0/120*');

  -- Balances = ledger: capital 1300 registered + paid, nothing unpaid; loan 0; dividends 130; drawings 0; lent 200.
  perform pg_temp.expect('balances', pg_temp.fb()::text,
    jsonb_build_object('capital_registered', 1300.00, 'capital_unpaid', 0.00, 'loan_payable', 0.00, 'dividends_payable', 130.00,
      'drawings', 0.00, 'loan_receivable', 200.00, 'goods_receivable', 0.00, 'company_owes', 130.00, 'founder_owes', 200.00, 'net', -70.00)::text);
  -- Each block equals the ledger by code.
  if (select capital_unpaid from public.founder_balances() where owner_id = '00000000-0000-0000-0c05-0000000000c1')
     <> (select sum(l.debit - l.credit) from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id
         where c.code = '302.01' and l.partner_id = '00000000-0000-0000-0c05-0000000000c1') then raise exception 'FAIL 302 vs ledger'; end if;
  if (select loan_receivable from public.founder_balances() where owner_id = '00000000-0000-0000-0c05-0000000000c1')
     <> (select sum(l.debit - l.credit) from public.journal_entry_lines l join public.chart_of_accounts c on c.id = l.coa_id
         where c.code = '233.01' and l.partner_id = '00000000-0000-0000-0c05-0000000000c1') then raise exception 'FAIL 233 vs ledger'; end if;

  -- Limits (nothing written on a refusal).
  select count(*) into v_rows from public.owner_transactions;
  begin perform pg_temp.op('loan_repay', 1); raise exception 'FAIL repay with no loan';
  exception when sqlstate '22023' then if sqlerrm not like '%daha çox qaytarmaq olmaz%' then raise; end if; end;
  begin perform pg_temp.op('loan_out_return', 201); raise exception 'FAIL return above the loan given';
  exception when sqlstate '22023' then null; end;
  begin perform pg_temp.op('dividend_pay', 131); raise exception 'FAIL dividend above unpaid';
  exception when sqlstate '22023' then null; end;
  begin perform pg_temp.op('offset', 10, p_extra => '{"offset_from": "owner_drawings", "offset_to": "dividends_payable"}'); raise exception 'FAIL offset above 217';
  exception when sqlstate '22023' then if sqlerrm not like 'Əvəzləşdirmə%' then raise; end if; end;
  begin perform pg_temp.op('offset', 131, p_extra => '{"offset_from": "loan_to_owner", "offset_to": "dividends_payable"}'); raise exception 'FAIL offset above 534';
  exception when sqlstate '22023' then null; end;
  begin perform pg_temp.op('offset', 10, p_extra => '{"offset_from": "owner_capital", "offset_to": "dividends_payable"}'); raise exception 'FAIL offset bad side';
  exception when sqlstate '22023' then null; end;
  begin perform pg_temp.op('drawing', 1000000); raise exception 'FAIL drawing above the cash';
  exception when sqlstate '22023' then if sqlerrm <> 'Kassa/bank balansı kifayət etmir' then raise; end if; end;
  begin perform pg_temp.op('loan_in', 10, p_extra => '{"account_id": null}'); raise exception 'FAIL cash kind without account';
  exception when sqlstate '22023' then null; end;
  begin perform pg_temp.op('loan_in', 10, p_extra => jsonb_build_object('doc_date', (public.document_today() + 1)::text)); raise exception 'FAIL future';
  exception when sqlstate '22023' then null; end;
  begin perform pg_temp.op('gift', 10); raise exception 'FAIL kind';
  exception when sqlstate '22023' then null; end;
  if (select count(*) from public.owner_transactions) <> v_rows then raise exception 'FAIL a refusal wrote rows'; end if;

  -- Idempotency.
  r := pg_temp.op('loan_in', 40, p_extra => '{"idempotency_key": "coa5-1"}');
  if (pg_temp.op('loan_in', 40, p_extra => '{"idempotency_key": "coa5-1"}') ->> 'id') <> (r ->> 'id') then raise exception 'FAIL idempotency'; end if;

  -- Cancel: a declared dividend that was partly paid cannot go first.
  begin perform public.cancel_owner_transaction((v_dd ->> 'id')::uuid, 'mistake'); raise exception 'FAIL dividend cancelled before its payment';
  exception when sqlstate '22023' then if sqlerrm not like '%əvvəlcə onları ləğv edin%' then raise; end if; end;
  -- Cancel the registration: unpaid capital would go below zero.
  begin perform public.cancel_owner_transaction((v_reg ->> 'id')::uuid, 'mistake'); raise exception 'FAIL registration cancelled after payment';
  exception when sqlstate '22023' then null; end;
  -- The last loan can be cancelled: balance and ledger back.
  perform public.cancel_owner_transaction((r ->> 'id')::uuid, 'wrong amount');
  if (select status from public.owner_transactions where id = (r ->> 'id')::uuid) <> 'cancelled' then raise exception 'FAIL cancel status'; end if;
  if (select loan_payable from public.founder_balances() where owner_id = '00000000-0000-0000-0c05-0000000000c1') <> 0 then raise exception 'FAIL cancel loan balance'; end if;
  if (select count(*) from public.transactions where source_type = 'owner_transaction' and source_id = (r ->> 'id')::uuid) <> 2 then raise exception 'FAIL storno row'; end if;
end $$;

-- 3. Product withdrawal: sale mode, settled against the loan; stock, lots and FIFO like a sale; cancel restores.
do $$
declare
  g uuid := '00000000-0000-0000-0c05-000000000001';
  l uuid := '00000000-0000-0000-0c05-000000000002';
  w uuid := '00000000-0000-0000-0c05-0000000000e1';
  f2 text := '00000000-0000-0000-0c05-0000000000c2';
  r jsonb; v_cash numeric; v_layers numeric; v_lot2 uuid := (select id from public.stock_lots where lot_no = 'COA5-L-2');
begin
  perform pg_temp.op('loan_in', 100, f2);
  v_cash := pg_temp.bal('00000000-0000-0000-0c05-0000000000a1');
  v_layers := (select sum(remaining_qty) from public.inventory_batches where product_id = g);
  -- 6 of G at 20 (FIFO: 4 @ 10 + 2 @ 12 = 64) and 2 of L from lot L-2 at 15 (2 @ 7 = 14). Net 150, VAT 27.
  r := public.post_owner_transaction(jsonb_build_object('model', '1c', 'kind', 'product_withdrawal', 'owner_id', f2, 'mode', 'sale', 'settle', 'loan',
    'lines', jsonb_build_array(
      jsonb_build_object('product_id', g, 'warehouse_id', w, 'quantity', 6, 'price', 20),
      jsonb_build_object('product_id', l, 'warehouse_id', w, 'quantity', 2, 'price', 15,
                         'lots', jsonb_build_array(jsonb_build_object('lot_id', v_lot2, 'qty', 2))))));
  perform pg_temp.expect('withdrawal sale', pg_temp.lines_of(r),
    '211.02:177/0*,504.01:100/0*,701.01:78/0,205.01:0/78,211.02:0/100*,521.01:0/27,601.01:0/150');
  perform pg_temp.expect('withdrawal amount', r ->> 'amount', '177.00');
  if pg_temp.bal('00000000-0000-0000-0c05-0000000000a1') <> v_cash then raise exception 'FAIL withdrawal moved cash'; end if;
  if pg_temp.stock(g) <> 4 or pg_temp.stock(l) <> 8 then raise exception 'FAIL stock % %', pg_temp.stock(g), pg_temp.stock(l); end if;
  if pg_temp.lot_qty('COA5-L-2') <> 3 or pg_temp.lot_qty('COA5-L-1') <> 5 then raise exception 'FAIL chosen lot'; end if;
  if (select sum(cogs_amount) from public.inventory_batch_consumptions where source_type = 'owner_transaction' and source_id = (r ->> 'id')::uuid) <> 78 then
    raise exception 'FAIL fifo cost';
  end if;
  if (select string_agg(cost_amount::text, ',' order by line_no) from public.owner_transaction_lines where owner_transaction_id = (r ->> 'id')::uuid) <> '64.00,14.00' then
    raise exception 'FAIL line cost';
  end if;
  perform pg_temp.expect('after withdrawal', (pg_temp.fb(f2) ->> 'goods_receivable') || '/' || (pg_temp.fb(f2) ->> 'loan_payable'), '77.00/0.00');

  -- Cancel: stock, lot, FIFO layers and the ledger come back.
  perform public.cancel_owner_transaction((r ->> 'id')::uuid, 'not taken');
  if pg_temp.stock(g) <> 10 or pg_temp.stock(l) <> 10 then raise exception 'FAIL cancel stock % %', pg_temp.stock(g), pg_temp.stock(l); end if;
  if pg_temp.lot_qty('COA5-L-2') <> 5 then raise exception 'FAIL cancel lot'; end if;
  if (select sum(remaining_qty) from public.inventory_batches where product_id = g) <> v_layers then raise exception 'FAIL cancel layers'; end if;
  if exists (select 1 from public.inventory_batch_consumptions where source_type = 'owner_transaction' and source_id = (r ->> 'id')::uuid) then raise exception 'FAIL consumptions left'; end if;
  perform pg_temp.expect('after cancel', (pg_temp.fb(f2) ->> 'goods_receivable') || '/' || (pg_temp.fb(f2) ->> 'loan_payable'), '0.00/100.00');

  -- Sale mode, settled by dividend with nothing declared: the founder simply owes.
  r := public.post_owner_transaction(jsonb_build_object('model', '1c', 'kind', 'product_withdrawal', 'owner_id', f2, 'mode', 'sale', 'settle', 'dividend',
    'lines', jsonb_build_array(jsonb_build_object('product_id', g, 'warehouse_id', w, 'quantity', 1, 'price', 10))));
  perform pg_temp.expect('withdrawal no dividend', pg_temp.lines_of(r), '211.02:11.8/0*,701.01:10/0,205.01:0/10,521.01:0/1.8,601.01:0/10');
  perform pg_temp.expect('settled none', r ->> 'settled', '0.00');
  -- Offset closes it against the loan.
  perform pg_temp.expect('offset goods', pg_temp.lines_of(pg_temp.op('offset', 11.8, f2, '{"offset_from": "owner_receivable", "offset_to": "owner_loan"}')),
    '504.01:11.8/0*,211.02:0/11.8*');

  -- Free mode: expense at cost (FIFO, the 10 layer), VAT on the market price; no receivable.
  r := public.post_owner_transaction(jsonb_build_object('model', '1c', 'kind', 'product_withdrawal', 'owner_id', f2, 'mode', 'free',
    'lines', jsonb_build_array(jsonb_build_object('product_id', g, 'warehouse_id', w, 'quantity', 1, 'price', 30))));
  perform pg_temp.expect('withdrawal free', pg_temp.lines_of(r), '731.01:10/0,731.01:5.4/0,205.01:0/10,521.01:0/5.4');

  -- Refused lines.
  begin
    perform public.post_owner_transaction(jsonb_build_object('model', '1c', 'kind', 'product_withdrawal', 'owner_id', f2,
      'lines', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c05-000000000003', 'warehouse_id', w, 'quantity', 1, 'price', 1))));
    raise exception 'FAIL service withdrawn';
  exception when sqlstate '22023' then null; end;
  begin
    perform public.post_owner_transaction(jsonb_build_object('model', '1c', 'kind', 'product_withdrawal', 'owner_id', f2,
      'lines', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c05-000000000004', 'warehouse_id', w, 'quantity', 1, 'price', 1))));
    raise exception 'FAIL polywood withdrawn';
  exception when sqlstate '22023' then null; end;
  begin
    perform public.post_owner_transaction(jsonb_build_object('model', '1c', 'kind', 'product_withdrawal', 'owner_id', f2,
      'lines', jsonb_build_array(jsonb_build_object('product_id', g, 'warehouse_id', w, 'quantity', 1000, 'price', 1))));
    raise exception 'FAIL withdrew more than the stock';
  exception when others then if sqlstate = 'P0001' and sqlerrm like 'FAIL%' then raise; end if; end;
  begin
    perform public.post_owner_transaction(jsonb_build_object('model', '1c', 'kind', 'product_withdrawal', 'owner_id', f2, 'lines', '[]'::jsonb));
    raise exception 'FAIL no lines';
  exception when sqlstate '22023' then null; end;
end $$;

-- 4. A viewer cannot post, but reads balances and codes.
select pg_temp.as_user('00000000-0000-0000-0c05-00000000000b');
do $$
begin
  begin perform pg_temp.op('loan_in', 10); raise exception 'FAIL viewer posted';
  exception when insufficient_privilege then null; end;
  if not exists (select 1 from public.founder_balances()) then raise exception 'FAIL viewer balances'; end if;
  if not exists (select 1 from public.owner_transaction_codes() where debit_codes is not null and credit_codes is not null) then raise exception 'FAIL codes'; end if;
  if exists (select 1 from public.owner_transaction_codes() c join public.owner_transactions o on o.id = c.id where o.kind = 'capital_register' and (c.debit_codes <> '302.01' or c.credit_codes <> '301.01')) then
    raise exception 'FAIL register codes';
  end if;
end $$;
reset role;

-- 5. The 1C function is not callable directly; a missing role raises gl_role_missing:<role>.
do $$
begin
  if exists (select 1 from pg_proc where proname = '_post_owner_transaction_1c' and has_function_privilege('authenticated', oid, 'execute')) then
    raise exception 'FAIL 1c function callable directly';
  end if;
  delete from public.gl_account_roles where role_key = 'owner_receivable';
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0c05-00000000000a","role":"authenticated"}', true);
  begin
    perform public.post_owner_transaction(jsonb_build_object('model', '1c', 'kind', 'product_withdrawal', 'owner_id', '00000000-0000-0000-0c05-0000000000c2',
      'lines', jsonb_build_array(jsonb_build_object('product_id', '00000000-0000-0000-0c05-000000000001', 'warehouse_id', '00000000-0000-0000-0c05-0000000000e1', 'quantity', 1, 'price', 1))));
    raise exception 'FAIL posted without the role';
  exception when sqlstate 'P0002' then if sqlerrm <> 'gl_role_missing:owner_receivable' then raise; end if; end;
end $$;

select 'ALL CHECKS PASSED';
rollback;
