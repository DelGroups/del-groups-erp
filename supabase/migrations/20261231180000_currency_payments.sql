-- CUR-2 (MULTI_CURRENCY): foreign-currency cash and bank accounts become usable for opening balances,
-- customer receipts, supplier payments and transfers.
--   * The ledger, accounts.balance and transactions.amount stay in AZN. Next to them: accounts.balance_fc
--     (the balance in the account's currency, kept by a trigger) and amount_fc, rate, currency_code on
--     transactions and payments. AZN rows keep null there.
--   * A row on a foreign-currency account needs its amount and rate in that currency; without them it is
--     refused (foreign_account_blocked), so every other flow (expenses, salaries, ...) stays closed.
--   * post_cash_transfer_fc: a transfer with at least one foreign-currency account. The foreign side is valued
--     at the rate of the day (exchange_rates), the difference goes to the fx_gain / fx_loss roles (the same
--     ones as imports).
--   * set_account_opening_balance_fc, create_account_currency with an opening balance.
--   * create_partner_payment, _payment_lines, _post_payment_lines, cancel_cash_transfer and
--     reverse_document_cash_transactions are the current bodies with the currency parts added;
--     for AZN accounts they work as before.
-- Safe to run twice.

alter table public.accounts add column if not exists balance_fc numeric(18,2) not null default 0;
comment on column public.accounts.balance_fc is 'Balance in the account''s own currency (CUR-2), kept by a trigger on transactions. 0 for AZN accounts: use balance.';

alter table public.transactions
  add column if not exists currency_code text references public.currencies (code),
  add column if not exists amount_fc numeric(18,2),
  add column if not exists rate numeric(24,12);
comment on column public.transactions.amount_fc is 'Amount in the account''s currency (CUR-2); null for an AZN account. amount is always AZN.';

alter table public.payments
  add column if not exists currency_code text references public.currencies (code),
  add column if not exists amount_fc numeric(18,2),
  add column if not exists rate numeric(24,12);
comment on column public.payments.amount_fc is 'Amount in the account''s currency (CUR-2); null for an AZN account. amount is always AZN.';

alter table public.cash_transfers
  add column if not exists from_currency text references public.currencies (code),
  add column if not exists to_currency text references public.currencies (code),
  add column if not exists amount_from numeric(18,2),
  add column if not exists amount_to numeric(18,2),
  add column if not exists fee_from numeric(18,2),
  add column if not exists azn_in numeric(14,2);
comment on column public.cash_transfers.amount_from is 'Money out in the source account''s currency (CUR-2); null for a transfer between two AZN accounts. amount and fee_amount are always AZN, azn_in is the AZN value of the money in.';

-- ─── Helpers ─────────────────────────────────────────────────────────────────

-- AZN per one unit on a day: the latest rate on or before it, a manual rate wins on the same day.
create or replace function public._currency_rate(p_currency text, p_date date)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select case when p_currency = 'AZN' then 1::numeric else (
    select r.rate_to_azn from public.exchange_rates r
     where r.currency_code = p_currency and r.rate_date <= p_date and r.rate_to_azn > 0
     order by r.rate_date desc, (r.source = 'manual') desc
     limit 1) end;
$$;

-- Not enough money: an AZN account by its AZN balance, a foreign one by its own currency.
create or replace function public._cash_short(p_account uuid, p_azn numeric, p_fc numeric)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case when a.currency_code = 'AZN' then coalesce(a.balance, 0) + 0.0001 < p_azn
              else a.balance_fc + 0.0001 < coalesce(p_fc, 0) end
    from public.accounts a where a.id = p_account;
$$;

-- The currency a row on this account carries (null for an AZN account). Refuses a row on a foreign account
-- without its own amount and rate, and an AZN amount that is not amount x rate (within the rounding of
-- the foreign amount, so a payment can close an AZN debt to the cent).
create or replace function public._fc_check(p_account uuid, p_azn numeric, p_fc numeric, p_rate numeric)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_currency text;
begin
  select a.currency_code into v_currency from public.accounts a where a.id = p_account;
  if coalesce(v_currency, 'AZN') = 'AZN' then
    if p_fc is not null then
      raise exception using errcode = '23514',
        message = 'foreign_account_blocked: Valyuta əməliyyatı AZN hesabına yazıla bilməz';
    end if;
    return null;
  end if;
  if p_fc is null or p_rate is null or p_fc <= 0 or p_rate <= 0 then
    raise exception using errcode = '23514',
      message = 'foreign_account_blocked: Bu əməliyyat valyuta hesabı ilə hələ aparılmır. AZN hesabı seçin';
  end if;
  if abs(p_azn - p_fc * p_rate) > 0.01 + 0.005 * p_rate then
    raise exception using errcode = '22023',
      message = format('fc_amount_mismatch: AZN məbləği (%s) valyuta məbləği və məzənnəyə uyğun deyil', p_azn);
  end if;
  return v_currency;
end;
$$;

revoke all on function public._currency_rate(text, date) from public, anon, authenticated;
revoke all on function public._cash_short(uuid, numeric, numeric) from public, anon, authenticated;
revoke all on function public._fc_check(uuid, numeric, numeric, numeric) from public, anon, authenticated;

-- ─── Rows on foreign-currency accounts ───────────────────────────────────────

create or replace function public._transaction_currency()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- A storno row takes the currency amount of the row it reverses.
  if tg_op = 'INSERT' and new.reference_type = 'storno' and new.amount_fc is null then
    select t.amount_fc, t.rate into new.amount_fc, new.rate
      from public.transactions t
     where t.id = new.reference_id and t.account_id = new.account_id and t.amount = new.amount;
  end if;
  new.currency_code := public._fc_check(new.account_id, new.amount, new.amount_fc, new.rate);
  return new;
end;
$$;

create or replace function public._payment_currency()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.currency_code := public._fc_check(new.cash_account_id, new.amount, new.amount_fc, new.rate);
  return new;
end;
$$;

-- Plain transfers (post_cash_transfer) stay AZN only; post_cash_transfer_fc fills the currency columns.
create or replace function public._transfer_currency()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.amount_from is null and exists (
    select 1 from public.accounts a where a.id in (new.from_account_id, new.to_account_id) and a.currency_code <> 'AZN') then
    raise exception using errcode = '23514',
      message = 'foreign_account_blocked: Bu əməliyyat valyuta hesabı ilə hələ aparılmır. AZN hesabı seçin';
  end if;
  return new;
end;
$$;

-- accounts.balance_fc follows every transaction row.
create or replace function public._account_balance_fc()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op <> 'INSERT' then
    if old.amount_fc is not null then
      update public.accounts set balance_fc = balance_fc - case when old.type = 'Mədaxil' then old.amount_fc else -old.amount_fc end
       where id = old.account_id;
    end if;
  end if;
  if tg_op <> 'DELETE' then
    if new.amount_fc is not null then
      update public.accounts set balance_fc = balance_fc + case when new.type = 'Mədaxil' then new.amount_fc else -new.amount_fc end
       where id = new.account_id;
    end if;
  end if;
  return null;
end;
$$;

revoke all on function public._transaction_currency() from public, anon, authenticated;
revoke all on function public._payment_currency() from public, anon, authenticated;
revoke all on function public._transfer_currency() from public, anon, authenticated;
revoke all on function public._account_balance_fc() from public, anon, authenticated;

-- The CUR-1 guards of these tables keep their names and get the new rules; the others stay as they are.
drop trigger if exists trg_foreign_account_account_id on public.transactions;
create trigger trg_foreign_account_account_id before insert or update of account_id, amount, amount_fc, rate on public.transactions
  for each row execute function public._transaction_currency();
drop trigger if exists trg_account_balance_fc on public.transactions;
create trigger trg_account_balance_fc after insert or delete or update of account_id, type, amount_fc on public.transactions
  for each row execute function public._account_balance_fc();
drop trigger if exists trg_foreign_account_cash_account_id on public.payments;
create trigger trg_foreign_account_cash_account_id before insert or update of cash_account_id, amount, amount_fc, rate on public.payments
  for each row execute function public._payment_currency();
drop trigger if exists trg_foreign_account_from_account_id on public.cash_transfers;
create trigger trg_foreign_account_from_account_id before insert or update of from_account_id on public.cash_transfers
  for each row execute function public._transfer_currency();
drop trigger if exists trg_foreign_account_to_account_id on public.cash_transfers;
create trigger trg_foreign_account_to_account_id before insert or update of to_account_id on public.cash_transfers
  for each row execute function public._transfer_currency();
-- Ledger lines are always AZN and name the foreign account of the rows above.
drop trigger if exists trg_foreign_account_account_id on public.journal_entry_lines;

-- ─── One cash movement on a foreign-currency account with its entry ──────────

create or replace function public._post_cash_fc(p_account_id uuid, p_type text, p_fc numeric, p_rate numeric,
  p_category text, p_notes text, p_source_type text default null, p_source_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_azn numeric := round(p_fc * p_rate, 2);
  v_tx uuid;
  v_in boolean := p_type = 'Mədaxil';
  v_counter text;
  v_cash jsonb;
  v_other jsonb;
  v_journal uuid;
begin
  if coalesce(v_azn, 0) <= 0 then
    raise exception using errcode = '22023', message = 'invalid_amount: Məbləğ sıfırdan böyük olmalıdır';
  end if;
  perform 1 from public.accounts where id = p_account_id for update;
  if not v_in and public._cash_short(p_account_id, v_azn, p_fc) then
    raise exception using errcode = '22023', message = 'insufficient_balance: Kassa/bank balansı kifayət etmir';
  end if;
  insert into public.transactions (account_id, type, amount, amount_fc, rate, category, notes, source_type, source_id)
  values (p_account_id, p_type, v_azn, p_fc, p_rate, p_category, p_notes, p_source_type, p_source_id)
  returning id into v_tx;
  update public.accounts set balance = coalesce(balance, 0) + case when v_in then v_azn else -v_azn end where id = p_account_id;
  v_counter := case when v_in then public.coa_credit_for_cash_in(p_category) else public.coa_debit_for_cash_out(p_category) end;
  v_cash := jsonb_build_object('coa_code', public.gl_account_code_for_role('cash'), 'account_id', p_account_id, 'line_memo', coalesce(p_notes, p_category),
    'debit', case when v_in then v_azn else 0 end, 'credit', case when v_in then 0 else v_azn end);
  v_other := jsonb_build_object('coa_code', v_counter, 'line_memo', p_category,
    'debit', case when v_in then 0 else v_azn end, 'credit', case when v_in then v_azn else 0 end);
  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'cash_transaction', 'source_id', v_tx, 'idempotency_key', 'cash_tx:' || v_tx::text,
    'memo', coalesce(p_notes, p_category),
    'lines', case when v_in then jsonb_build_array(v_cash, v_other) else jsonb_build_array(v_other, v_cash) end));
  update public.transactions set journal_entry_id = v_journal where id = v_tx;
  return v_tx;
end;
$$;

revoke all on function public._post_cash_fc(uuid, text, numeric, numeric, text, text, text, uuid) from public, anon, authenticated;

-- ─── Opening balance ─────────────────────────────────────────────────────────

-- Sets the balance of a foreign-currency account, like set_account_opening_balance_atomic for AZN ones:
-- the earlier opening rows go (their entries are reversed) and the difference to the target is booked
-- against the opening_balance role.
create or replace function public.set_account_opening_balance_fc(p_account_id uuid, p_target numeric, p_rate numeric)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_acc public.accounts%rowtype;
  v_row record;
  v_delta numeric;
begin
  if not (public.require_permission('can_manage_settings') or public.require_permission('can_manage_finance')) then
    raise exception using errcode = '42501', message = 'forbidden: İlkin qalıq yeniləmək üçün icazəniz yoxdur';
  end if;
  select * into v_acc from public.accounts where id = p_account_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'account_not_found: Hesab tapılmadı';
  end if;
  if v_acc.currency_code = 'AZN' then
    raise exception using errcode = '22023', message = 'invalid_currency: Hesab AZN hesabıdır';
  end if;
  if p_target is null or p_target < 0 then
    raise exception using errcode = '22023', message = 'invalid_amount: Qalıq mənfi ola bilməz';
  end if;
  if p_rate is null or p_rate <= 0 then
    raise exception using errcode = '22023', message = 'fc_rate_required: Məzənnəni yazın';
  end if;

  for v_row in select id, journal_entry_id from public.transactions where account_id = p_account_id and category = 'İlkin Qalıq' loop
    if v_row.journal_entry_id is not null then
      perform public.reverse_journal_entry(v_row.journal_entry_id, 'İlkin qalıq dəyişdirildi');
    end if;
    delete from public.transactions where id = v_row.id;
  end loop;

  select round(p_target, 2) - balance_fc into v_delta from public.accounts where id = p_account_id;
  -- The AZN balance without the old opening rows, before the new one is added.
  perform public.reconcile_account_balance_atomic(p_account_id);
  if v_delta <> 0 then
    perform public._post_cash_fc(p_account_id, case when v_delta > 0 then 'Mədaxil' else 'Məxaric' end, abs(v_delta), p_rate,
      'İlkin Qalıq', format('İlkin qalıq — %s (%s)', v_acc.name, v_acc.code));
  end if;
  return (select jsonb_build_object('account_id', id, 'balance_fc', balance_fc, 'balance', balance) from public.accounts where id = p_account_id);
end;
$$;

revoke all on function public.set_account_opening_balance_fc(uuid, numeric, numeric) from public, anon;
grant execute on function public.set_account_opening_balance_fc(uuid, numeric, numeric) to authenticated, service_role;

-- The same as the four-argument version, with an opening balance in the account's currency and its rate.
create or replace function public.create_account_currency(p_code text, p_name text, p_type text, p_currency text, p_opening numeric, p_rate numeric)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if not (public.require_permission('can_manage_finance') or public.require_permission('can_manage_settings')) then
    raise exception using errcode = '42501', message = 'forbidden: Hesab yaratmaq üçün icazəniz yoxdur';
  end if;
  v_id := public.create_account_currency(p_code, p_name, p_type, p_currency);
  if coalesce(p_opening, 0) > 0 then
    perform public.set_account_opening_balance_fc(v_id, p_opening, p_rate);
  end if;
  return v_id;
end;
$$;

revoke all on function public.create_account_currency(text, text, text, text, numeric, numeric) from public, anon;
grant execute on function public.create_account_currency(text, text, text, text, numeric, numeric) to authenticated, service_role;

-- ─── Transfers with a foreign-currency account ───────────────────────────────

-- p_payload: from_account_id, to_account_id, amount and fee_amount in the source account's currency,
-- amount_to in the target account's currency, transfer_date, notes, idempotency_key.
create or replace function public.post_cash_transfer_fc(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := nullif(btrim(p_payload ->> 'idempotency_key'), '');
  v_notes text := nullif(btrim(p_payload ->> 'notes'), '');
  v_from uuid;
  v_to uuid;
  v_amount numeric(18,2);
  v_amount_to numeric(18,2);
  v_fee numeric(18,2);
  v_date date;
  v_existing public.cash_transfers%rowtype;
  v_allowed jsonb;
  v_from_acc public.accounts%rowtype;
  v_to_acc public.accounts%rowtype;
  v_rate_from numeric;
  v_rate_to numeric;
  v_azn_out numeric;
  v_azn_in numeric;
  v_azn_fee numeric;
  v_diff numeric;
  v_id uuid := gen_random_uuid();
  v_no text;
  v_desc text;
  v_out uuid;
  v_in uuid;
  v_fee_tx uuid;
  v_lines jsonb;
  v_journal uuid;
begin
  if not public.require_permission('can_manage_finance') then
    raise exception using errcode = '42501', message = 'Pul köçürməsi üçün icazəniz yoxdur';
  end if;
  if v_key is not null then
    select * into v_existing from public.cash_transfers where idempotency_key = v_key;
    if found then
      return jsonb_build_object('success', true, 'transfer_id', v_existing.id, 'transfer_no', v_existing.transfer_no, 'replayed', true);
    end if;
  end if;
  begin
    v_from := nullif(p_payload ->> 'from_account_id', '')::uuid;
    v_to := nullif(p_payload ->> 'to_account_id', '')::uuid;
    v_amount := round(coalesce(nullif(p_payload ->> 'amount', '')::numeric, 0), 2);
    v_amount_to := round(coalesce(nullif(p_payload ->> 'amount_to', '')::numeric, 0), 2);
    v_fee := round(coalesce(nullif(p_payload ->> 'fee_amount', '')::numeric, 0), 2);
    v_date := coalesce(nullif(p_payload ->> 'transfer_date', '')::date, public.document_today());
  exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
    raise exception using errcode = '22023', message = 'Köçürmə məlumatları düzgün deyil';
  end;
  if v_from is null or v_to is null then
    raise exception using errcode = '22023', message = 'Hansı hesabdan və hansı hesaba köçürüləcəyini seçin';
  end if;
  if v_from = v_to then
    raise exception using errcode = '22023', message = 'Eyni hesaba köçürmə etmək olmaz';
  end if;
  if v_amount <= 0 or v_amount_to <= 0 then
    raise exception using errcode = '22023', message = 'Məbləğ sıfırdan böyük olmalıdır';
  end if;
  if v_fee < 0 then
    raise exception using errcode = '22023', message = 'Komissiya mənfi ola bilməz';
  end if;
  if v_date > public.document_today() then
    raise exception using errcode = '22023', message = 'Gələcək tarixlə köçürmə etmək olmaz';
  end if;
  v_allowed := public._cash_transfer_allowed_accounts();
  if jsonb_array_length(v_allowed) > 0 and (not v_allowed ? v_from::text or not v_allowed ? v_to::text) then
    raise exception using errcode = '42501', message = 'Bu hesablarla işləmək icazəniz yoxdur';
  end if;
  -- Closed period refused here; the dated rows and journals follow this date.
  perform public.use_document_date(v_date);
  perform 1 from public.accounts where id in (v_from, v_to) order by id for update;
  select * into v_from_acc from public.accounts where id = v_from;
  if not found then raise exception using errcode = 'P0002', message = 'Kassa/bank hesabı tapılmadı'; end if;
  select * into v_to_acc from public.accounts where id = v_to;
  if not found then raise exception using errcode = 'P0002', message = 'Kassa/bank hesabı tapılmadı'; end if;
  if v_from_acc.currency_code = 'AZN' and v_to_acc.currency_code = 'AZN' then
    raise exception using errcode = '22023', message = 'invalid_currency: Hər iki hesab AZN hesabıdır';
  end if;
  if v_from_acc.currency_code = v_to_acc.currency_code and v_amount <> v_amount_to then
    raise exception using errcode = '22023', message = 'fc_same_currency: Eyni valyutada çıxan və daxil olan məbləğ bərabər olmalıdır';
  end if;
  if public._cash_short(v_from, v_amount + v_fee, v_amount + v_fee) then
    raise exception using errcode = '22023', message = 'insufficient_balance: Kassa/bank balansı kifayət etmir';
  end if;

  -- The AZN side is worth itself; a foreign side is worth the rate of the day. With no rate yet and AZN on
  -- the other side, the transfer gives the rate.
  v_rate_from := public._currency_rate(v_from_acc.currency_code, v_date);
  v_rate_to := public._currency_rate(v_to_acc.currency_code, v_date);
  if v_rate_from is null and v_to_acc.currency_code = 'AZN' then v_rate_from := v_amount_to / v_amount; end if;
  if v_rate_to is null and v_from_acc.currency_code = 'AZN' then v_rate_to := v_amount / v_amount_to; end if;
  if v_rate_from is null or v_rate_to is null then
    raise exception using errcode = '22023', message = 'fc_rate_required: Bu tarix üçün valyuta məzənnəsi yoxdur';
  end if;
  v_azn_out := round(v_amount * v_rate_from, 2);
  v_azn_in := round(v_amount_to * v_rate_to, 2);
  v_azn_fee := round(v_fee * v_rate_from, 2);
  if v_azn_out <= 0 or v_azn_in <= 0 or (v_fee > 0 and v_azn_fee <= 0) then
    raise exception using errcode = '22023', message = 'Məbləğ sıfırdan böyük olmalıdır';
  end if;
  v_diff := v_azn_in - v_azn_out;

  v_no := 'KT-' || to_char(v_date, 'YYYY') || '-' || lpad(nextval('public.cash_transfer_no_seq')::text, 6, '0');
  v_desc := v_no || ': ' || coalesce(v_from_acc.name, '?') || ' → ' || coalesce(v_to_acc.name, '?');
  perform set_config('app.cash_transfer_write', 'on', true);
  insert into public.cash_transfers (id, transfer_no, transfer_date, from_account_id, to_account_id, amount, fee_amount, notes, idempotency_key, created_by,
    from_currency, to_currency, amount_from, amount_to, fee_from, azn_in)
  values (v_id, v_no, v_date, v_from, v_to, v_azn_out, v_azn_fee, v_notes, v_key, auth.uid(),
    v_from_acc.currency_code, v_to_acc.currency_code, v_amount, v_amount_to, v_fee, v_azn_in);
  insert into public.transactions (account_id, type, amount, amount_fc, rate, category, notes, description, unified_type, reference_type, reference_id, source_type, source_id, created_by)
  values (v_from, 'Məxaric', v_azn_out,
    case when v_from_acc.currency_code <> 'AZN' then v_amount end, case when v_from_acc.currency_code <> 'AZN' then v_rate_from end,
    'Hesablararası köçürmə', v_notes, v_desc, 'TRANSFER', 'cash_transfer', v_id, 'cash_transfer', v_id, auth.uid())
  returning id into v_out;
  insert into public.transactions (account_id, type, amount, amount_fc, rate, category, notes, description, unified_type, reference_type, reference_id, source_type, source_id, created_by)
  values (v_to, 'Mədaxil', v_azn_in,
    case when v_to_acc.currency_code <> 'AZN' then v_amount_to end, case when v_to_acc.currency_code <> 'AZN' then v_rate_to end,
    'Hesablararası köçürmə', v_notes, v_desc, 'TRANSFER', 'cash_transfer', v_id, 'cash_transfer', v_id, auth.uid())
  returning id into v_in;
  update public.accounts set balance = coalesce(balance, 0) - v_azn_out where id = v_from;
  update public.accounts set balance = coalesce(balance, 0) + v_azn_in where id = v_to;

  v_lines := jsonb_build_array(
    jsonb_build_object('coa_code', coalesce(public.gl_coa_for_cash_account(v_to, null), public.gl_account_code_for_role('cash')), 'debit', v_azn_in, 'credit', 0, 'account_id', v_to, 'line_memo', v_desc),
    jsonb_build_object('coa_code', coalesce(public.gl_coa_for_cash_account(v_from, null), public.gl_account_code_for_role('cash')), 'debit', 0, 'credit', v_azn_out, 'account_id', v_from, 'line_memo', v_desc));
  if v_diff > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('coa_code', public.gl_account_code_for_role('fx_gain'), 'debit', 0, 'credit', v_diff, 'line_memo', v_no || ': məzənnə fərqi'));
  elsif v_diff < 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('coa_code', public.gl_account_code_for_role('fx_loss'), 'debit', -v_diff, 'credit', 0, 'line_memo', v_no || ': məzənnə fərqi'));
  end if;
  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'cash_transfer', 'source_id', v_id, 'idempotency_key', 'cash_transfer:' || v_id::text, 'memo', v_desc, 'lines', v_lines));
  update public.transactions set journal_entry_id = v_journal where id in (v_out, v_in);

  if v_fee > 0 then
    if v_from_acc.currency_code = 'AZN' then
      v_fee_tx := public.post_cash_transaction(v_from, 'Məxaric', v_fee, 'Bank xərcləri', v_no || ': bank komissiyası', null, 'cash_transfer', v_id);
    else
      v_fee_tx := public._post_cash_fc(v_from, 'Məxaric', v_fee, v_rate_from, 'Bank xərcləri', v_no || ': bank komissiyası', 'cash_transfer', v_id);
    end if;
    update public.transactions set unified_type = 'EXPENSE', reference_type = 'cash_transfer', reference_id = v_id, description = v_no || ': bank komissiyası', created_by = auth.uid()
     where id = v_fee_tx;
  end if;
  update public.cash_transfers set out_tx_id = v_out, in_tx_id = v_in, fee_tx_id = v_fee_tx, journal_entry_id = v_journal where id = v_id;
  perform set_config('app.cash_transfer_write', '', true);
  return jsonb_build_object('success', true, 'transfer_id', v_id, 'transfer_no', v_no, 'out_tx_id', v_out, 'in_tx_id', v_in,
    'journal_entry_id', v_journal, 'fee_tx_id', v_fee_tx, 'fx_difference', v_diff);
end;
$$;

revoke all on function public.post_cash_transfer_fc(jsonb) from public, anon;
grant execute on function public.post_cash_transfer_fc(jsonb) to authenticated, service_role;

-- ─── Existing functions with the currency parts ──────────────────────────────

CREATE OR REPLACE FUNCTION public._payment_lines(p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_line   JSONB;
  v_out    JSONB := '[]'::jsonb;
  v_amount NUMERIC;
  v_acc    UUID;
  v_seen   UUID[] := '{}';
  v_cur    TEXT;
  v_fc     NUMERIC;
  v_rate   NUMERIC;
BEGIN
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RETURN NULL;
  END IF;
  IF jsonb_array_length(p_lines) > 20 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'payment_lines_too_many: Bir ödənişdə ən çox 20 hesab ola bilər';
  END IF;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_amount := round(COALESCE(NULLIF(v_line->>'amount', '')::numeric, 0), 2);
    v_acc := NULLIF(v_line->>'account_id', '')::uuid;
    IF v_acc IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank hesabı seçilməlidir';
    END IF;
    -- CUR-2: on a foreign-currency account the amount in AZN follows from its own amount and rate.
    SELECT currency_code INTO v_cur FROM public.accounts WHERE id = v_acc;
    v_fc := NULL;
    v_rate := NULL;
    IF COALESCE(v_cur, 'AZN') <> 'AZN' THEN
      v_fc := round(NULLIF(v_line->>'amount_fc', '')::numeric, 2);
      v_rate := round(NULLIF(v_line->>'rate', '')::numeric, 12);
      IF v_amount = 0 AND v_fc IS NOT NULL AND v_rate IS NOT NULL THEN
        v_amount := round(v_fc * v_rate, 2);
      END IF;
      PERFORM public._fc_check(v_acc, v_amount, v_fc, v_rate);
    END IF;
    IF v_amount <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır';
    END IF;
    IF v_acc = ANY (v_seen) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'payment_lines_duplicate_account: Bir hesab ödənişdə yalnız bir dəfə ola bilər';
    END IF;
    PERFORM 1 FROM public.accounts WHERE id = v_acc;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Seçilmiş kassa/bank hesabı tapılmadı';
    END IF;
    v_seen := v_seen || v_acc;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'account_id', v_acc,
      'amount', v_amount,
      'amount_fc', v_fc,
      'rate', v_rate,
      'method', COALESCE(NULLIF(btrim(v_line->>'method'), ''), 'Ödəniş'),
      'note', NULLIF(btrim(v_line->>'note'), '')
    ));
  END LOOP;
  RETURN v_out;
END;
$function$;

CREATE OR REPLACE FUNCTION public._post_payment_lines(p_direction text, p_lines jsonb, p_category text, p_notes text, p_source_type text, p_source_id uuid, p_idempotency text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_line    JSONB;
  v_amount  NUMERIC;
  v_total   NUMERIC := 0;
  v_balance NUMERIC;
  v_name    TEXT;
  v_tx      UUID;
  v_txs     UUID[] := '{}';
  v_jl      JSONB := '[]'::jsonb;
  v_counter TEXT;
  v_memo    TEXT;
  v_journal UUID;
  v_in      BOOLEAN := p_direction = 'in';
BEGIN
  v_memo := COALESCE(NULLIF(btrim(p_notes), ''), p_category);
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_amount := (v_line->>'amount')::numeric;
    SELECT balance, name INTO v_balance, v_name FROM public.accounts WHERE id = (v_line->>'account_id')::uuid FOR UPDATE;
    IF NOT v_in AND public._cash_short((v_line->>'account_id')::uuid, v_amount, (v_line->>'amount_fc')::numeric) THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('Kassa/bank balansı kifayət etmir: %s (lazım: %s, mövcud: %s)', v_name,
          trim(to_char(COALESCE((v_line->>'amount_fc')::numeric, v_amount), 'FM999999999999990.00')),
          trim(to_char((SELECT CASE WHEN a.currency_code = 'AZN' THEN COALESCE(a.balance, 0) ELSE a.balance_fc END
                          FROM public.accounts a WHERE a.id = (v_line->>'account_id')::uuid), 'FM999999999999990.00')));
    END IF;
    INSERT INTO public.transactions (account_id, type, amount, amount_fc, rate, category, notes, source_type, source_id)
    VALUES ((v_line->>'account_id')::uuid, CASE WHEN v_in THEN 'Mədaxil' ELSE 'Məxaric' END, v_amount,
            (v_line->>'amount_fc')::numeric, (v_line->>'rate')::numeric, p_category,
            COALESCE(v_line->>'note', v_memo) || ' — ' || (v_line->>'method'), p_source_type, p_source_id)
    RETURNING id INTO v_tx;
    v_txs := v_txs || v_tx;
    UPDATE public.accounts SET balance = COALESCE(v_balance, 0) + CASE WHEN v_in THEN v_amount ELSE -v_amount END
    WHERE id = (v_line->>'account_id')::uuid;
    v_jl := v_jl || jsonb_build_array(jsonb_build_object(
      'coa_code', public.gl_account_code_for_role('cash'),
      'debit', CASE WHEN v_in THEN v_amount ELSE 0 END,
      'credit', CASE WHEN v_in THEN 0 ELSE v_amount END,
      'account_id', v_line->>'account_id',
      'line_memo', COALESCE(v_line->>'note', v_memo) || ' — ' || (v_line->>'method')));
    v_total := v_total + v_amount;
  END LOOP;
  v_counter := CASE WHEN v_in THEN public.coa_credit_for_cash_in(p_category) ELSE public.coa_debit_for_cash_out(p_category) END;
  v_jl := jsonb_build_array(jsonb_build_object(
      'coa_code', v_counter,
      'debit', CASE WHEN v_in THEN 0 ELSE v_total END,
      'credit', CASE WHEN v_in THEN v_total ELSE 0 END,
      'line_memo', p_category)
      -- LED-2: the partner of the paid document on a 1200 / 2100 counter line.
      || public._gl_partner_tag(v_counter, CASE WHEN v_counter IN (public.gl_account_code_for_role('ar_customers'), public.gl_account_code_for_role('ap_suppliers')) THEN public._gl_partner_for_source(p_source_type, p_source_id) END)) || v_jl;
  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'payment_lines',
    'source_id', v_txs[1],
    'idempotency_key', COALESCE(p_idempotency, 'payment_lines:' || v_txs[1]::text),
    'memo', v_memo,
    'lines', v_jl));
  UPDATE public.transactions SET journal_entry_id = v_journal WHERE id = ANY (v_txs);
  RETURN jsonb_build_object('journal_entry_id', v_journal, 'transaction_ids', to_jsonb(v_txs));
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_partner_payment(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_idempotency TEXT;
  v_existing public.payments%ROWTYPE;
  v_partner_id UUID;
  v_amount NUMERIC;
  v_payment_type TEXT;
  v_payment_method TEXT;
  v_payment_date TIMESTAMPTZ;
  v_reference_note TEXT;
  v_cash_account_id UUID;
  v_balance NUMERIC;
  v_payment_id UUID;
  v_tx_id UUID;
  v_journal_id UUID;
  v_tx_type TEXT;
  v_category TEXT;
  v_lines JSONB;
  v_line JSONB;
  v_jl JSONB := '[]'::jsonb;
  v_payment_ids UUID[] := '{}';
  v_tx_ids UUID[] := '{}';
  v_name TEXT;
  v_method TEXT;
  v_memo TEXT;
  i INT := 0;
BEGIN
  IF p_payload IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ödəniş payload tələb olunur';
  END IF;
  IF NOT public.require_permission('can_manage_finance') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: Maliyyə əməliyyatı üçün icazəniz yoxdur';
  END IF;
  v_idempotency := NULLIF(trim(p_payload->>'idempotency_key'), '');
  IF v_idempotency IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.payments WHERE idempotency_key = v_idempotency LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', true,
        'payment_id', v_existing.id,
        'journal_entry_id', v_existing.journal_entry_id,
        'transaction_id', v_existing.transaction_id,
        'idempotent', true
      );
    END IF;
  END IF;
  v_partner_id := NULLIF(p_payload->>'partner_id', '')::uuid;
  v_payment_type := lower(trim(COALESCE(p_payload->>'payment_type', '')));
  v_payment_method := lower(trim(COALESCE(p_payload->>'payment_method', 'cash')));
  v_payment_date := COALESCE(NULLIF(p_payload->>'payment_date', '')::timestamptz, NOW());
  v_reference_note := NULLIF(trim(p_payload->>'reference_note'), '');
  v_cash_account_id := NULLIF(p_payload->>'cash_account_id', '')::uuid;
  v_lines := public._payment_lines(p_payload->'lines');
  IF v_lines IS NOT NULL THEN
    SELECT COALESCE(SUM((x->>'amount')::numeric), 0) INTO v_amount FROM jsonb_array_elements(v_lines) x;
  ELSE
    v_amount := COALESCE(NULLIF(p_payload->>'amount', '')::numeric, 0);
  END IF;
  IF v_partner_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Tərəfdaş seçilməlidir';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Məbləğ sıfırdan böyük olmalıdır';
  END IF;
  IF v_payment_type NOT IN ('in', 'out') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'payment_type «in» və ya «out» olmalıdır';
  END IF;
  IF v_lines IS NULL AND v_payment_method NOT IN ('cash', 'bank') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'payment_method «cash» və ya «bank» olmalıdır';
  END IF;
  PERFORM id FROM public.partners WHERE id = v_partner_id AND is_deleted = FALSE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'partner_not_found: Tərəfdaş tapılmadı';
  END IF;
  v_tx_type := CASE WHEN v_payment_type = 'in' THEN 'Mədaxil' ELSE 'Məxaric' END;
  v_category := CASE WHEN v_payment_type = 'in' THEN 'Tərəfdaşdan mədaxil' ELSE 'Tərəfdaşa məxaric' END;
  -- Several accounts: one payments row and one transaction per account, one journal entry.
  IF v_lines IS NOT NULL THEN
    v_memo := COALESCE(v_reference_note, 'Tərəfdaş ödənişi');
    PERFORM public.use_document_date((v_payment_date AT TIME ZONE 'Asia/Baku')::date);
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines) LOOP
      i := i + 1;
      v_amount := (v_line->>'amount')::numeric;
      v_cash_account_id := (v_line->>'account_id')::uuid;
      v_method := CASE WHEN lower(v_line->>'method') IN ('cash', 'nağd', 'nagd') THEN 'cash' ELSE 'bank' END;
      SELECT balance, name INTO v_balance, v_name FROM public.accounts WHERE id = v_cash_account_id FOR UPDATE;
      IF v_payment_type = 'out' AND public._cash_short(v_cash_account_id, v_amount, (v_line->>'amount_fc')::numeric) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'insufficient_balance: ' || format('Hesab balansı kifayət etmir: %s', v_name);
      END IF;
      INSERT INTO public.payments (payment_date, partner_id, amount, amount_fc, rate, payment_type, payment_method, reference_note, cash_account_id, idempotency_key, created_by)
      VALUES (v_payment_date, v_partner_id, v_amount, (v_line->>'amount_fc')::numeric, (v_line->>'rate')::numeric, v_payment_type, v_method, COALESCE(v_line->>'note', v_reference_note), v_cash_account_id,
              CASE WHEN v_idempotency IS NULL THEN NULL WHEN i = 1 THEN v_idempotency ELSE v_idempotency || ':' || i::text END, auth.uid())
      RETURNING id INTO v_payment_id;
      v_payment_ids := v_payment_ids || v_payment_id;
      INSERT INTO public.transactions (account_id, amount, amount_fc, rate, type, unified_type, category, notes, description, transaction_date, created_at,
                                       reference_type, reference_id, source_type, source_id)
      VALUES (v_cash_account_id, v_amount, (v_line->>'amount_fc')::numeric, (v_line->>'rate')::numeric, v_tx_type, CASE WHEN v_payment_type = 'in' THEN 'INCOME' ELSE 'EXPENSE' END, v_category,
              COALESCE(v_line->>'note', v_reference_note, v_category), COALESCE(v_line->>'note', v_reference_note, v_category),
              v_payment_date, NOW(), 'partner_payment', v_payment_id, 'partner_payment', v_payment_id)
      RETURNING id INTO v_tx_id;
      v_tx_ids := v_tx_ids || v_tx_id;
      UPDATE public.payments SET transaction_id = v_tx_id WHERE id = v_payment_id;
      UPDATE public.accounts SET balance = COALESCE(v_balance, 0) + CASE WHEN v_payment_type = 'in' THEN v_amount ELSE -v_amount END
      WHERE id = v_cash_account_id;
      v_jl := v_jl || jsonb_build_array(jsonb_build_object(
        -- GL-1: each line on its account's own ledger (the method only without one).
        'account_code', public.gl_coa_for_cash_account(v_cash_account_id, v_method),
        'debit', CASE WHEN v_payment_type = 'in' THEN v_amount ELSE 0 END,
        'credit', CASE WHEN v_payment_type = 'in' THEN 0 ELSE v_amount END,
        'cash_account_id', v_cash_account_id,
        'line_memo', COALESCE(v_line->>'note', v_memo) || ' — ' || (v_line->>'method')));
    END LOOP;
    SELECT COALESCE(SUM((x->>'amount')::numeric), 0) INTO v_amount FROM jsonb_array_elements(v_lines) x;
    v_jl := jsonb_build_array(jsonb_build_object(
      'account_code', CASE WHEN v_payment_type = 'in' THEN public.gl_account_code_for_role('ar_customers') ELSE public.gl_account_code_for_role('ap_suppliers') END,
      'debit', CASE WHEN v_payment_type = 'in' THEN 0 ELSE v_amount END,
      'credit', CASE WHEN v_payment_type = 'in' THEN v_amount ELSE 0 END,
      'partner_type', 'partner',
      'partner_id', v_partner_id,
      'line_memo', CASE WHEN v_payment_type = 'in' THEN 'Alacaq azaldılması — ' ELSE 'Öhdəlik azaldılması — ' END || v_memo)) || v_jl;
    v_journal_id := public.create_journal_entry(jsonb_build_object(
      'document_type', CASE WHEN v_payment_type = 'in' THEN 'payment_receipt' ELSE 'payment_disbursement' END,
      'document_id', v_payment_ids[1],
      'source_type', CASE WHEN v_payment_type = 'in' THEN 'payment_receipt' ELSE 'payment_disbursement' END,
      'source_id', v_payment_ids[1],
      'idempotency_key', 'partner_payment:' || v_payment_ids[1]::text,
      'description', v_memo,
      'memo', v_memo,
      'lines', v_jl));
    PERFORM public.use_document_date(NULL);
    UPDATE public.payments SET journal_entry_id = v_journal_id WHERE id = ANY (v_payment_ids);
    UPDATE public.transactions SET journal_entry_id = v_journal_id WHERE id = ANY (v_tx_ids);
    PERFORM public.refresh_partner_linked_balances(v_partner_id);
    RETURN jsonb_build_object(
      'success', true,
      'payment_id', v_payment_ids[1],
      'payment_ids', to_jsonb(v_payment_ids),
      'journal_entry_id', v_journal_id,
      'transaction_id', v_tx_ids[1],
      'transaction_ids', to_jsonb(v_tx_ids)
    );
  END IF;
  -- One account: unchanged.
  IF v_cash_account_id IS NULL THEN
    v_cash_account_id := public.resolve_default_cash_account_id(v_payment_method);
  END IF;
  IF v_cash_account_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Kassa/bank hesabı tapılmadı';
  END IF;
  SELECT balance INTO v_balance FROM public.accounts WHERE id = v_cash_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'account_not_found: Kassa/bank hesabı tapılmadı';
  END IF;
  IF v_payment_type = 'out' AND COALESCE(v_balance, 0) + 0.0001 < v_amount THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'insufficient_balance: Hesab balansı kifayət etmir';
  END IF;
  INSERT INTO public.payments (payment_date, partner_id, amount, payment_type, payment_method, reference_note, cash_account_id, idempotency_key, created_by)
  VALUES (v_payment_date, v_partner_id, v_amount, v_payment_type, v_payment_method, v_reference_note, v_cash_account_id, v_idempotency, auth.uid())
  RETURNING id INTO v_payment_id;
  INSERT INTO public.transactions (account_id, amount, type, unified_type, category, notes, description, transaction_date, created_at,
                                   reference_type, reference_id, source_type, source_id)
  VALUES (v_cash_account_id, v_amount, v_tx_type, CASE WHEN v_payment_type = 'in' THEN 'INCOME' ELSE 'EXPENSE' END, v_category,
          COALESCE(v_reference_note, v_category), COALESCE(v_reference_note, v_category), v_payment_date, NOW(),
          'partner_payment', v_payment_id, 'partner_payment', v_payment_id)
  RETURNING id INTO v_tx_id;
  IF v_payment_type = 'in' THEN
    UPDATE public.accounts SET balance = COALESCE(v_balance, 0) + v_amount WHERE id = v_cash_account_id;
  ELSE
    UPDATE public.accounts SET balance = COALESCE(v_balance, 0) - v_amount WHERE id = v_cash_account_id;
  END IF;
  PERFORM public.use_document_date((v_payment_date AT TIME ZONE 'Asia/Baku')::date);
  v_journal_id := public.post_partner_payment_gl_journal(
    v_payment_id, v_partner_id, v_amount, v_payment_type, v_payment_method, v_cash_account_id, v_reference_note);
  PERFORM public.use_document_date(NULL);
  UPDATE public.payments SET journal_entry_id = v_journal_id, transaction_id = v_tx_id WHERE id = v_payment_id;
  UPDATE public.transactions SET journal_entry_id = v_journal_id WHERE id = v_tx_id;
  PERFORM public.refresh_partner_linked_balances(v_partner_id);
  RETURN jsonb_build_object('success', true, 'payment_id', v_payment_id, 'journal_entry_id', v_journal_id, 'transaction_id', v_tx_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_cash_transfer(p_transfer_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_reason  TEXT := NULLIF(btrim(p_reason), '');
  v_t       public.cash_transfers%ROWTYPE;
  v_to_bal  NUMERIC;
  v_today   DATE := public.document_today();
  v_row     public.transactions%ROWTYPE;
  v_journal UUID;
  v_fee_j   UUID;
BEGIN
  IF NOT public.require_permission('can_manage_finance') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Pul köçürməsi üçün icazəniz yoxdur';
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Ləğv etmə səbəbini yazın';
  END IF;
  SELECT * INTO v_t FROM public.cash_transfers WHERE id = p_transfer_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Köçürmə tapılmadı'; END IF;
  IF v_t.status <> 'posted' THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Köçürmə artıq ləğv edilib'; END IF;
  PERFORM public.use_document_date(v_today);
  PERFORM 1 FROM public.accounts WHERE id IN (v_t.from_account_id, v_t.to_account_id) ORDER BY id FOR UPDATE;
  SELECT CASE WHEN currency_code = 'AZN' THEN balance ELSE balance_fc END INTO v_to_bal FROM public.accounts WHERE id = v_t.to_account_id;
  IF public._cash_short(v_t.to_account_id, COALESCE(v_t.azn_in, v_t.amount), v_t.amount_to) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('Köçürülən pul artıq xərclənib: hesabda %s qalıb, %s lazımdır', round(COALESCE(v_to_bal, 0), 2), COALESCE(v_t.amount_to, v_t.amount));
  END IF;
  PERFORM set_config('app.cash_transfer_write', 'on', true);
  -- Storno rows: the opposite type, reference to the cancelled row (_is_storno_pair sees both).
  FOR v_row IN SELECT * FROM public.transactions WHERE id IN (v_t.out_tx_id, v_t.in_tx_id, v_t.fee_tx_id) LOOP
    INSERT INTO public.transactions (account_id, type, amount, category, notes, description, unified_type, reference_type, reference_id, source_type, source_id, created_by)
    VALUES (v_row.account_id, CASE WHEN v_row.type = 'Mədaxil' THEN 'Məxaric' ELSE 'Mədaxil' END, v_row.amount, v_row.category,
            v_reason, 'Ləğv: ' || COALESCE(v_row.description, v_t.transfer_no), v_row.unified_type, 'storno', v_row.id, 'cash_transfer', v_t.id, auth.uid());
  END LOOP;
  UPDATE public.accounts SET balance = COALESCE(balance, 0) + v_t.amount + v_t.fee_amount WHERE id = v_t.from_account_id;
  UPDATE public.accounts SET balance = COALESCE(balance, 0) - COALESCE(v_t.azn_in, v_t.amount) WHERE id = v_t.to_account_id;
  IF v_t.journal_entry_id IS NOT NULL THEN
    v_journal := public.reverse_journal_entry(v_t.journal_entry_id, 'Köçürmə ləğv edildi: ' || v_reason, v_today);
  END IF;
  IF v_t.fee_tx_id IS NOT NULL THEN
    SELECT journal_entry_id INTO v_fee_j FROM public.transactions WHERE id = v_t.fee_tx_id;
    IF v_fee_j IS NOT NULL THEN
      PERFORM public.reverse_journal_entry(v_fee_j, 'Köçürmə ləğv edildi: ' || v_reason, v_today);
    END IF;
  END IF;
  UPDATE public.cash_transfers
  SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = auth.uid(), cancel_reason = v_reason, cancel_journal_entry_id = v_journal
  WHERE id = v_t.id;
  PERFORM set_config('app.cash_transfer_write', '', true);
  RETURN jsonb_build_object('success', true, 'transfer_id', v_t.id, 'cancel_journal_entry_id', v_journal);
END;
$function$;

CREATE OR REPLACE FUNCTION public.reverse_document_cash_transactions(p_source_type text, p_source_id uuid, p_doc_label text, p_reason text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r          RECORD;
  v_balance  NUMERIC;
  v_is_in    BOOLEAN;
  v_journal  UUID;
  v_count    INTEGER := 0;
BEGIN
  FOR r IN
    SELECT t.*
    FROM public.transactions t
    WHERE (
        (t.source_type = p_source_type AND t.source_id = p_source_id)
        -- Rows written before source linkage existed carry the number in notes.
        OR (t.source_type IS NULL AND t.source_id IS NULL
            AND NULLIF(trim(p_doc_label), '') IS NOT NULL
            AND t.notes ILIKE '%' || trim(p_doc_label) || '%')
      )
      AND COALESCE(t.reference_type, '') <> 'storno'
      AND NOT EXISTS (
        SELECT 1 FROM public.transactions s
        WHERE s.reference_type = 'storno' AND s.reference_id = t.id
      )
    ORDER BY t.created_at, t.id
    FOR UPDATE OF t
  LOOP
    IF r.account_id IS NULL OR COALESCE(r.amount, 0) <= 0 THEN
      CONTINUE;
    END IF;
    v_is_in := r.type LIKE 'M%daxil';
    SELECT CASE WHEN currency_code = 'AZN' THEN balance ELSE balance_fc END INTO v_balance
    FROM public.accounts
    WHERE id = r.account_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002',
        MESSAGE = format('%s: ödənişin kassa/bank hesabı tapılmadı', p_doc_label);
    END IF;
    -- Money received is paid back out of the same kassa/bank.
    IF v_is_in AND public._cash_short(r.account_id, r.amount, r.amount_fc) THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format(
          '%s: geri qaytarmaq üçün kassa/bank balansı kifayət etmir (lazım: %s, mövcud: %s)',
          p_doc_label,
          trim(to_char(COALESCE(r.amount_fc, r.amount), 'FM999999999999990.00')),
          trim(to_char(COALESCE(v_balance, 0), 'FM999999999999990.00'))
        );
    END IF;
    UPDATE public.accounts
    SET balance = COALESCE(balance, 0) + CASE WHEN v_is_in THEN -r.amount ELSE r.amount END
    WHERE id = r.account_id;
    v_journal := NULL;
    IF r.journal_entry_id IS NOT NULL THEN
      v_journal := public.reverse_journal_entry(r.journal_entry_id, p_reason);
    END IF;
    INSERT INTO public.transactions (
      account_id, type, amount, category, notes,
      source_type, source_id, reference_type, reference_id, journal_entry_id
    )
    VALUES (
      r.account_id,
      CASE WHEN v_is_in THEN 'Məxaric' ELSE 'Mədaxil' END,
      r.amount,
      COALESCE(r.category, 'Digər') || ' (storno)',
      format('STORNO: %s — %s', COALESCE(r.notes, p_doc_label), p_reason),
      r.source_type,
      r.source_id,
      'storno',
      r.id,
      v_journal
    );
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$function$;
