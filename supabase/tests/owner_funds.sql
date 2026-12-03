-- Checks supabase/migrations/20261201120000_owner_funds.sql (OWN-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Capital, owner loan, repayment and drawing: each moves the account, writes one cash row (TRANSFER, not
-- income or expense) and a balanced journal against 3000 / 2500 / 3100; a repayment above what is owed, money
-- out above the balance, a future date, a viewer and an out-of-scope account are refused with nothing written;
-- idempotency; balances per owner; cancel writes a storno and reverses the journal; a loan that was partly
-- repaid cannot be cancelled first; the rows cannot be edited or deleted.

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0a71-00000000000a', 'own1-a@example.test', '{"full_name": "Aysel Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0a71-00000000000b', 'own1-v@example.test', '{"full_name": "Vüqar Baxış", "role_name": "Manager"}'),
  ('00000000-0000-0000-0a71-00000000000c', 'own1-s@example.test', '{"full_name": "Səbinə Maliyyə", "role_name": "Manager"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0a71-0000000000f1', 'OWN1 viewer', '{"can_view_finance": true}', '{}'),
  ('00000000-0000-0000-0a71-0000000000f2', 'OWN1 scoped', '{"can_view_finance": true, "can_manage_finance": true}', '{"allowed_financial_accounts": ["00000000-0000-0000-0a71-0000000000a2"]}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true where id = '00000000-0000-0000-0a71-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0a71-0000000000f1', is_active = true where id = '00000000-0000-0000-0a71-00000000000b';
update public.profiles set role_id = '00000000-0000-0000-0a71-0000000000f2', is_active = true where id = '00000000-0000-0000-0a71-00000000000c';

insert into public.accounts (id, code, name, type, balance) values
  ('00000000-0000-0000-0a71-0000000000a1', 'OWN1-K', 'OWN1 Kassa', 'Kassa', 0),
  ('00000000-0000-0000-0a71-0000000000a2', 'OWN1-B', 'OWN1 Bank', 'Bank', 0)
on conflict (id) do nothing;
insert into public.partners (id, name, full_name, entity_type, is_customer, is_supplier, created_at, credit_limit, is_deleted) values
  ('00000000-0000-0000-0a71-0000000000c1', 'Del Founder', 'Del Founder', 'physical', true, false, now(), 0, false),
  ('00000000-0000-0000-0a71-0000000000c2', 'Second Owner', 'Second Owner', 'physical', true, false, now(), 0, false)
on conflict (id) do nothing;

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.bal(p uuid) returns numeric language sql as $$ select balance from public.accounts where id = p $$;
create or replace function pg_temp.op(p_kind text, p_amount numeric, p_owner text default '00000000-0000-0000-0a71-0000000000c1', p_extra jsonb default '{}') returns jsonb language sql as $$
  select public.post_owner_transaction(jsonb_build_object('kind', p_kind, 'owner_id', p_owner, 'account_id', '00000000-0000-0000-0a71-0000000000a1', 'amount', p_amount) || p_extra)
$$;
create or replace function pg_temp.lines_of(p uuid) returns text language sql as $$
  -- COA-3: accounts are shown by their old code (legacy_code); a cash box's own 221/223 sub-account as CASH.
  select string_agg(case when c.code ~ '^22[13][.]' then 'CASH' else coalesce(c.legacy_code, c.code) end
                    || ':' || l.debit || '/' || l.credit, ',' order by l.debit desc)
  from public.owner_transactions o join public.journal_entry_lines l on l.journal_entry_id = o.journal_entry_id
  join public.chart_of_accounts c on c.id = l.coa_id where o.id = p
$$;

set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0a71-00000000000a');
do $$
declare r jsonb; v_cap uuid; v_loan uuid; v_rep uuid; v_draw uuid; v_rows bigint;
begin
  -- 1. The four operations, with their journals. Since COA-3 the test Kassa gets its own 221.xx
  --    sub-account when it is created, and its ledger side is that sub-account (CASH below).
  r := pg_temp.op('capital_in', 1000, p_extra => '{"idempotency_key": "own-1"}'); v_cap := (r ->> 'id')::uuid;
  if r ->> 'doc_no' !~ '^TS-\d{4}-\d{6}$' then raise exception 'FAIL number %', r; end if;
  if pg_temp.lines_of(v_cap) not like 'CASH:1000%,3000:0%' then raise exception 'FAIL capital journal %', pg_temp.lines_of(v_cap); end if;
  r := pg_temp.op('loan_in', 500); v_loan := (r ->> 'id')::uuid;
  if pg_temp.lines_of(v_loan) not like '%CASH:500%2500:0%' then raise exception 'FAIL loan journal %', pg_temp.lines_of(v_loan); end if;
  r := pg_temp.op('loan_repay', 200); v_rep := (r ->> 'id')::uuid;
  if pg_temp.lines_of(v_rep) not like '%2500:200%CASH:0%' then raise exception 'FAIL repay journal %', pg_temp.lines_of(v_rep); end if;
  r := pg_temp.op('drawing', 100); v_draw := (r ->> 'id')::uuid;
  if pg_temp.lines_of(v_draw) not like '%3100:100%CASH:0%' then raise exception 'FAIL drawing journal %', pg_temp.lines_of(v_draw); end if;
  if pg_temp.bal('00000000-0000-0000-0a71-0000000000a1') <> 1200 then raise exception 'FAIL balance %', pg_temp.bal('00000000-0000-0000-0a71-0000000000a1'); end if;
  -- One cash row each, never income or expense; the row points at its journal.
  if exists (select 1 from public.transactions where source_type = 'owner_transaction' and unified_type <> 'TRANSFER') then raise exception 'FAIL row type'; end if;
  if (select count(*) from public.transactions where source_type = 'owner_transaction' and journal_entry_id is not null) <> 4 then raise exception 'FAIL rows'; end if;
  -- Idempotency.
  r := pg_temp.op('capital_in', 1000, p_extra => '{"idempotency_key": "own-1"}');
  if (r ->> 'id')::uuid <> v_cap or (r ->> 'replayed')::boolean is not true or pg_temp.bal('00000000-0000-0000-0a71-0000000000a1') <> 1200 then raise exception 'FAIL idempotency %', r; end if;

  -- 2. Balances per owner.
  select count(*) into v_rows from public.owner_fund_balances() b
  where b.owner_id = '00000000-0000-0000-0a71-0000000000c1' and b.capital = 1000 and b.loans_in = 500 and b.loans_repaid = 200 and b.loan_outstanding = 300 and b.drawings = 100;
  if v_rows <> 1 then raise exception 'FAIL balances %', (select jsonb_agg(to_jsonb(b)) from public.owner_fund_balances() b); end if;

  -- 3. Refusals write nothing.
  select count(*) into v_rows from public.transactions;
  begin perform pg_temp.op('loan_repay', 301); raise exception 'FAIL repay above the loan';
  exception when sqlstate '22023' then if sqlerrm not like '%daha çox qaytarmaq olmaz%' then raise; end if; end;
  begin perform pg_temp.op('loan_repay', 10, '00000000-0000-0000-0a71-0000000000c2'); raise exception 'FAIL repay to an owner who lent nothing';
  exception when sqlstate '22023' then null; end;
  begin perform pg_temp.op('drawing', 5000); raise exception 'FAIL drawing above balance';
  exception when sqlstate '22023' then if sqlerrm <> 'Kassa/bank balansı kifayət etmir' then raise; end if; end;
  begin perform pg_temp.op('capital_in', 10, p_extra => jsonb_build_object('doc_date', (public.document_today() + 1)::text)); raise exception 'FAIL future';
  exception when sqlstate '22023' then null; end;
  begin perform pg_temp.op('gift', 10); raise exception 'FAIL kind';
  exception when sqlstate '22023' then null; end;
  begin perform pg_temp.op('capital_in', 0); raise exception 'FAIL zero';
  exception when sqlstate '22023' then null; end;
  if (select count(*) from public.transactions) <> v_rows then raise exception 'FAIL a refusal wrote rows'; end if;

  -- 4. Cancel: a loan partly repaid cannot go first; the repayment can; then the loan.
  begin perform public.cancel_owner_transaction(v_loan, 'mistake'); raise exception 'FAIL loan cancelled before its repayment';
  exception when sqlstate '22023' then null; end;
  perform public.cancel_owner_transaction(v_rep, 'wrong amount');
  if pg_temp.bal('00000000-0000-0000-0a71-0000000000a1') <> 1400 then raise exception 'FAIL cancel repay balance'; end if;
  perform public.cancel_owner_transaction(v_loan, 'mistake');
  if pg_temp.bal('00000000-0000-0000-0a71-0000000000a1') <> 900 then raise exception 'FAIL cancel loan balance'; end if;
  if (select status from public.owner_transactions where id = v_loan) <> 'cancelled' then raise exception 'FAIL status'; end if;
  if (select reversed_by from public.journal_entries where id = (select journal_entry_id from public.owner_transactions where id = v_loan)) is null then raise exception 'FAIL journal not reversed'; end if;
  if (select count(*) from public.transactions where source_type = 'owner_transaction' and source_id = v_loan) <> 2 then raise exception 'FAIL storno row'; end if;
  begin perform public.cancel_owner_transaction(v_loan, 'again'); raise exception 'FAIL double cancel';
  exception when sqlstate '22023' then null; end;
  begin perform public.cancel_owner_transaction(v_cap, ''); raise exception 'FAIL no reason';
  exception when sqlstate '22023' then null; end;
end $$;

-- 5. A viewer and an out-of-scope account are refused; direct writes are refused.
select pg_temp.as_user('00000000-0000-0000-0a71-00000000000b');
do $$
begin
  begin perform pg_temp.op('capital_in', 10); raise exception 'FAIL viewer posted';
  exception when insufficient_privilege then null; end;
  if not exists (select 1 from public.owner_transactions) then raise exception 'FAIL viewer cannot read'; end if;
  begin insert into public.owner_transactions (doc_no, kind, owner_id, account_id, amount, doc_date) values ('X', 'drawing', '00000000-0000-0000-0a71-0000000000c1', '00000000-0000-0000-0a71-0000000000a1', 1, current_date);
    raise exception 'FAIL direct insert';
  exception when insufficient_privilege then null; end;
end $$;
select pg_temp.as_user('00000000-0000-0000-0a71-00000000000c');
do $$
begin
  begin perform pg_temp.op('capital_in', 10); raise exception 'FAIL out-of-scope account';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- 6. The rows cannot be edited or deleted outside the functions.
do $$
declare v uuid := (select tx_id from public.owner_transactions where kind = 'drawing' limit 1);
begin
  begin update public.transactions set amount = 1 where id = v; raise exception 'FAIL row edited';
  exception when insufficient_privilege then null; end;
  begin delete from public.transactions where id = v; raise exception 'FAIL row deleted';
  exception when insufficient_privilege then null; end;
  -- COA-3: national codes, old code in legacy_code; drawings (217) are an asset in the national chart.
  if not exists (select 1 from public.chart_of_accounts where legacy_code = '3000' and account_type = 'equity')
     or not exists (select 1 from public.chart_of_accounts where legacy_code = '2500' and account_type = 'liability')
     or not exists (select 1 from public.chart_of_accounts where legacy_code = '3100' and account_type = 'asset') then
    raise exception 'FAIL ledger accounts';
  end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
