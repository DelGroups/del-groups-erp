-- Checks supabase/migrations/20261201100000_cash_transfers.sql (TR-1) on a database built with
-- scripts/db/build-fresh.sh --plain-postgres. One transaction, rolled back; the last line prints ALL CHECKS PASSED.
--
-- Kassa -> Bank moves both balances; one balanced journal with account_id on both lines; the fee row and
-- its expense journal; shortage, same account, future date, closed period and account scope are refused
-- with nothing written; idempotency returns the same transfer; cancel restores both balances with storno
-- rows _is_storno_pair sees and a reversing journal; cancel is refused when the money was spent; the legs
-- cannot be edited or deleted; _cash_events sees each leg.

begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0c71-00000000000a', 'tr1-a@example.test', '{"full_name": "Aysel Admin", "role_name": "Admin"}'),
  ('00000000-0000-0000-0c71-00000000000f', 'tr1-f@example.test', '{"full_name": "Fərid Maliyyə", "role_name": "Manager"}'),
  ('00000000-0000-0000-0c71-00000000000b', 'tr1-v@example.test', '{"full_name": "Vüqar Baxış", "role_name": "Manager"}')
on conflict (id) do nothing;
insert into public.roles (id, name, permissions, scopes) values
  ('00000000-0000-0000-0c71-0000000000f0', 'TR1 finance (scoped)', '{"can_manage_finance": true, "can_view_finance": true}',
   '{"allowed_financial_accounts": ["00000000-0000-0000-0c71-0000000000a1"]}'),
  ('00000000-0000-0000-0c71-0000000000f1', 'TR1 viewer', '{"can_view_finance": true}', '{}')
on conflict (id) do nothing;
update public.profiles set role_id = (select id from public.roles where name = 'Admin' order by is_system desc limit 1), is_active = true
where id = '00000000-0000-0000-0c71-00000000000a';
update public.profiles set role_id = '00000000-0000-0000-0c71-0000000000f0', is_active = true where id = '00000000-0000-0000-0c71-00000000000f';
update public.profiles set role_id = '00000000-0000-0000-0c71-0000000000f1', is_active = true where id = '00000000-0000-0000-0c71-00000000000b';

insert into public.accounts (id, code, name, type, balance) values
  ('00000000-0000-0000-0c71-0000000000a1', 'TR1-K', 'TR1 Kassa', 'Kassa', 0),
  ('00000000-0000-0000-0c71-0000000000a2', 'TR1-B', 'TR1 Bank', 'Bank', 0),
  ('00000000-0000-0000-0c71-0000000000a3', 'TR1-B2', 'TR1 Bank 2', 'Bank', 0)
on conflict (id) do nothing;
select public.post_cash_transaction('00000000-0000-0000-0c71-0000000000a1', 'Mədaxil', 1000, 'Digər mədaxil', 'TR1 opening');

create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated"}', p), true);
$$;
create or replace function pg_temp.bal(p uuid) returns numeric language sql as $$ select balance from public.accounts where id = p $$;
create or replace function pg_temp.rows_of(p uuid) returns bigint language sql as $$ select count(*) from public.transactions where source_type = 'cash_transfer' and source_id = p $$;

-- ═══ 1. A transfer with a fee, as an admin ═══
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0c71-00000000000a');
do $$
declare r jsonb; t public.cash_transfers%rowtype; d numeric; c numeric; n int;
begin
  r := public.post_cash_transfer(jsonb_build_object(
    'from_account_id', '00000000-0000-0000-0c71-0000000000a1', 'to_account_id', '00000000-0000-0000-0c71-0000000000a2',
    'amount', 300, 'fee_amount', 2.5, 'transfer_date', public.document_today(), 'notes', 'to the bank', 'idempotency_key', 'tr1-key-1'));
  if (r ->> 'success')::boolean is not true or r ->> 'transfer_no' !~ '^KT-\d{4}-\d{6}$' then raise exception 'FAIL post %', r; end if;
  select * into t from public.cash_transfers where id = (r ->> 'transfer_id')::uuid;
  if t.status <> 'posted' or t.amount <> 300 or t.fee_amount <> 2.5 or t.created_by <> '00000000-0000-0000-0c71-00000000000a' then raise exception 'FAIL header %', to_jsonb(t); end if;
  if pg_temp.bal('00000000-0000-0000-0c71-0000000000a1') <> 697.5 or pg_temp.bal('00000000-0000-0000-0c71-0000000000a2') <> 300 then
    raise exception 'FAIL balances % %', pg_temp.bal('00000000-0000-0000-0c71-0000000000a1'), pg_temp.bal('00000000-0000-0000-0c71-0000000000a2');
  end if;
  -- Two legs + the fee row, all linked to the transfer.
  if pg_temp.rows_of(t.id) <> 3 then raise exception 'FAIL rows %', pg_temp.rows_of(t.id); end if;
  if (select type || '/' || unified_type || '/' || category from public.transactions where id = t.out_tx_id) <> 'Məxaric/TRANSFER/Hesablararası köçürmə' then raise exception 'FAIL out leg'; end if;
  if (select type || '/' || unified_type from public.transactions where id = t.in_tx_id) <> 'Mədaxil/TRANSFER' then raise exception 'FAIL in leg'; end if;
  if (select unified_type from public.transactions where id = t.fee_tx_id) <> 'EXPENSE' then raise exception 'FAIL fee row'; end if;
  -- One balanced journal, account_id on both lines, both legs pointing at it.
  select sum(debit), sum(credit), count(*) into d, c, n from public.journal_entry_lines where journal_entry_id = t.journal_entry_id;
  if d <> 300 or c <> 300 or n <> 2 then raise exception 'FAIL journal % % %', d, c, n; end if;
  if exists (select 1 from public.journal_entry_lines where journal_entry_id = t.journal_entry_id and account_id is null) then raise exception 'FAIL account_id on lines'; end if;
  if (select count(*) from public.transactions where id in (t.out_tx_id, t.in_tx_id) and journal_entry_id = t.journal_entry_id) <> 2 then raise exception 'FAIL legs journal'; end if;
  -- The fee's own journal debits an expense account.
  if not exists (select 1 from public.journal_entry_lines l join public.chart_of_accounts a on a.id = l.coa_id
                 join public.transactions x on x.journal_entry_id = l.journal_entry_id
                 where x.id = t.fee_tx_id and l.debit = 2.5 and a.account_type = 'expense') then raise exception 'FAIL fee journal'; end if;
  -- Idempotency: the same key gives the same transfer and writes nothing.
  r := public.post_cash_transfer(jsonb_build_object('from_account_id', '00000000-0000-0000-0c71-0000000000a1', 'to_account_id', '00000000-0000-0000-0c71-0000000000a2', 'amount', 300, 'idempotency_key', 'tr1-key-1'));
  if (r ->> 'transfer_id')::uuid <> t.id or (r ->> 'replayed')::boolean is not true then raise exception 'FAIL idempotency %', r; end if;
  if pg_temp.bal('00000000-0000-0000-0c71-0000000000a1') <> 697.5 then raise exception 'FAIL replay moved money'; end if;
end $$;

-- ═══ 2. Refusals write nothing ═══
do $$
declare before_rows bigint := (select count(*) from public.transactions); before_t bigint := (select count(*) from public.cash_transfers);
begin
  begin perform public.post_cash_transfer('{"from_account_id": "00000000-0000-0000-0c71-0000000000a1", "to_account_id": "00000000-0000-0000-0c71-0000000000a2", "amount": 5000}'); raise exception 'FAIL shortage';
  exception when sqlstate '22023' then if sqlerrm <> 'Kassa/bank balansı kifayət etmir' then raise; end if; end;
  begin perform public.post_cash_transfer('{"from_account_id": "00000000-0000-0000-0c71-0000000000a1", "to_account_id": "00000000-0000-0000-0c71-0000000000a1", "amount": 5}'); raise exception 'FAIL same';
  exception when sqlstate '22023' then null; end;
  begin perform public.post_cash_transfer(jsonb_build_object('from_account_id', '00000000-0000-0000-0c71-0000000000a1', 'to_account_id', '00000000-0000-0000-0c71-0000000000a2', 'amount', 5, 'transfer_date', public.document_today() + 1)); raise exception 'FAIL future';
  exception when sqlstate '22023' then null; end;
  begin perform public.post_cash_transfer('{"from_account_id": "00000000-0000-0000-0c71-0000000000a1", "to_account_id": "00000000-0000-0000-0c71-0000000000a2", "amount": 0}'); raise exception 'FAIL zero';
  exception when sqlstate '22023' then null; end;
  begin perform public.post_cash_transfer('{"from_account_id": "00000000-0000-0000-0c71-0000000000a1", "to_account_id": "00000000-0000-0000-0c71-0000000000a2", "amount": 5, "fee_amount": -1}'); raise exception 'FAIL fee';
  exception when sqlstate '22023' then null; end;
  begin perform public.post_cash_transfer('{"from_account_id": "x", "to_account_id": "y", "amount": 5}'); raise exception 'FAIL bad ids';
  exception when sqlstate '22023' then null; end;
  if (select count(*) from public.transactions) <> before_rows or (select count(*) from public.cash_transfers) <> before_t then raise exception 'FAIL a refusal wrote rows'; end if;
end $$;
reset role;

-- A closed period is refused.
insert into public.accounting_periods (period_year, period_month, status, closed_at)
values (extract(year from public.document_today() - 400)::int, extract(month from public.document_today() - 400)::int, 'closed', now())
on conflict do nothing;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0c71-00000000000a');
do $$
begin
  begin perform public.post_cash_transfer(jsonb_build_object('from_account_id', '00000000-0000-0000-0c71-0000000000a1', 'to_account_id', '00000000-0000-0000-0c71-0000000000a2', 'amount', 5, 'transfer_date', public.document_today() - 400)); raise exception 'FAIL closed period';
  exception when sqlstate '22023' then if sqlerrm not like '%bağlı maliyyə dövrünə%' then raise; end if; end;
end $$;

-- ═══ 3. Permission and account scope ═══
select pg_temp.as_user('00000000-0000-0000-0c71-00000000000b');
do $$
begin
  begin perform public.post_cash_transfer('{"from_account_id": "00000000-0000-0000-0c71-0000000000a1", "to_account_id": "00000000-0000-0000-0c71-0000000000a2", "amount": 1}'); raise exception 'FAIL viewer posted';
  exception when insufficient_privilege then null; end;
  if (select count(*) from public.cash_transfers) < 1 then raise exception 'FAIL viewer cannot read'; end if;
  begin insert into public.cash_transfers (transfer_no, transfer_date, from_account_id, to_account_id, amount) values ('X', current_date, '00000000-0000-0000-0c71-0000000000a1', '00000000-0000-0000-0c71-0000000000a2', 1); raise exception 'FAIL direct insert';
  exception when insufficient_privilege then null; end;
end $$;
select pg_temp.as_user('00000000-0000-0000-0c71-00000000000f');
do $$
begin
  -- Scoped to the Kassa only: a transfer to the bank touches an account outside the scope.
  begin perform public.post_cash_transfer('{"from_account_id": "00000000-0000-0000-0c71-0000000000a1", "to_account_id": "00000000-0000-0000-0c71-0000000000a2", "amount": 1}'); raise exception 'FAIL scope';
  exception when insufficient_privilege then null; end;
end $$;

-- ═══ 4. The legs cannot be edited or deleted; _cash_events sees them ═══
select pg_temp.as_user('00000000-0000-0000-0c71-00000000000a');
reset role;
do $$
declare t public.cash_transfers%rowtype;
begin
  select * into t from public.cash_transfers where idempotency_key = 'tr1-key-1';
  begin update public.transactions set amount = 1 where id = t.out_tx_id; raise exception 'FAIL leg edited';
  exception when insufficient_privilege then null; end;
  begin delete from public.transactions where id = t.in_tx_id; raise exception 'FAIL leg deleted';
  exception when insufficient_privilege then null; end;
  -- A harmless edit (a note) is allowed.
  update public.transactions set notes = 'checked' where id = t.out_tx_id;
  if to_regprocedure('public._cash_events(uuid)') is not null then
    if not exists (select 1 from public._cash_events('00000000-0000-0000-0c71-0000000000a2') e where e.amount = 300)
       or not exists (select 1 from public._cash_events('00000000-0000-0000-0c71-0000000000a1') e where e.amount = -300) then
      raise exception 'FAIL _cash_events does not see the in leg';
    end if;
  end if;
end $$;

-- ═══ 5. Cancel ═══
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0c71-00000000000a');
do $$
declare t public.cash_transfers%rowtype; r jsonb; t2 uuid;
begin
  select * into t from public.cash_transfers where idempotency_key = 'tr1-key-1';
  begin perform public.cancel_cash_transfer(t.id, ''); raise exception 'FAIL no reason';
  exception when sqlstate '22023' then null; end;

  r := public.cancel_cash_transfer(t.id, 'wrong bank');
  if pg_temp.bal('00000000-0000-0000-0c71-0000000000a1') <> 1000 or pg_temp.bal('00000000-0000-0000-0c71-0000000000a2') <> 0 then
    raise exception 'FAIL cancel balances % %', pg_temp.bal('00000000-0000-0000-0c71-0000000000a1'), pg_temp.bal('00000000-0000-0000-0c71-0000000000a2');
  end if;
  select * into t from public.cash_transfers where id = t.id;
  if t.status <> 'cancelled' or t.cancel_reason <> 'wrong bank' or t.cancelled_by is null or t.cancel_journal_entry_id is null then raise exception 'FAIL cancel header %', to_jsonb(t); end if;
  -- One storno row per original row, each seen as a storno pair; nothing deleted.
  if pg_temp.rows_of(t.id) <> 6 then raise exception 'FAIL storno rows %', pg_temp.rows_of(t.id); end if;
  if (select reversed_by from public.journal_entries where id = t.journal_entry_id) is null then raise exception 'FAIL journal not reversed'; end if;
  begin perform public.cancel_cash_transfer(t.id, 'again'); raise exception 'FAIL double cancel';
  exception when sqlstate '22023' then null; end;

  -- Money already spent from the destination: cancel refused.
  r := public.post_cash_transfer('{"from_account_id": "00000000-0000-0000-0c71-0000000000a1", "to_account_id": "00000000-0000-0000-0c71-0000000000a3", "amount": 100}');
  t2 := (r ->> 'transfer_id')::uuid;
  -- Spend from the destination as the owner: post_cash_transaction is internal since SEC-2
  -- (20261208100000), logged-in users cannot call it directly.
  execute 'reset role';
  perform public.post_cash_transaction('00000000-0000-0000-0c71-0000000000a3', 'Məxaric', 60, 'Digər', 'spent');
  execute 'set local role authenticated';
  begin perform public.cancel_cash_transfer(t2, 'too late'); raise exception 'FAIL cancel after spending';
  exception when sqlstate '22023' then if sqlerrm not like 'Köçürülən pul artıq xərclənib%' then raise; end if; end;
  if (select status from public.cash_transfers where id = t2) <> 'posted' then raise exception 'FAIL refused cancel changed the transfer'; end if;
end $$;
reset role;

-- _is_storno_pair is an internal helper (not executable by authenticated): checked as the owner.
do $$
begin
  if exists (
    select 1 from public.transactions x
      join public.cash_transfers ct on ct.id = x.source_id
     where x.source_type = 'cash_transfer' and ct.cancel_reason = 'wrong bank'
       and not public._is_storno_pair(x)
  ) then raise exception 'FAIL storno pair'; end if;
end $$;

select 'ALL CHECKS PASSED';
rollback;
