-- CUR-1 (MULTI_CURRENCY): the currency of a cash or bank account.
--   * currencies gets IRR; exchange_rates.rate_to_azn keeps 12 decimals (one rial is about 0.000001 AZN).
--   * accounts.currency_code, 'AZN' for every existing account. It can change only while the account has no movements.
--   * Until the later phases nothing may post to a foreign-currency account: every table that names a cash
--     account refuses one (foreign_account_blocked). With only AZN accounts nothing changes.
--   * create_account_currency: create_account_atomic plus the currency, opening balance 0.
-- Safe to run twice.

insert into public.currencies (code, name, symbol) values ('IRR', 'İran rialı', '﷼')
on conflict (code) do nothing;

alter table public.exchange_rates alter column rate_to_azn type numeric(24,12);

alter table public.accounts
  add column if not exists currency_code text not null default 'AZN' references public.currencies (code);

comment on column public.accounts.currency_code is
  'Currency of the account (CUR-1). Locked once the account has movements; only AZN accounts can be posted to for now.';

-- ─── The currency is locked once the account has movements ───────────────────

create or replace function public._account_currency_lock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.currency_code is distinct from old.currency_code and (
       abs(coalesce(old.balance, 0)) > 0
    or exists (select 1 from public.transactions x where x.account_id = old.id)
    or exists (select 1 from public.payments x where x.cash_account_id = old.id)
    or exists (select 1 from public.journal_entry_lines x where x.account_id = old.id)
  ) then
    raise exception using errcode = '23514',
      message = 'account_currency_locked: Hesabda əməliyyat var, valyutası dəyişdirilə bilməz';
  end if;
  return new;
end;
$$;

revoke all on function public._account_currency_lock() from public, anon, authenticated;

drop trigger if exists trg_account_currency_lock on public.accounts;
create trigger trg_account_currency_lock before update of currency_code on public.accounts
  for each row execute function public._account_currency_lock();

-- ─── No postings to a foreign-currency account yet ───────────────────────────

-- TG_ARGV[0]: the column that names the account. Checked when a row gets or changes its account.
create or replace function public._foreign_account_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account uuid := (to_jsonb(new) ->> tg_argv[0])::uuid;
begin
  if v_account is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and (to_jsonb(old) ->> tg_argv[0])::uuid is not distinct from v_account then
    return new;
  end if;
  if exists (select 1 from public.accounts a where a.id = v_account and a.currency_code <> 'AZN') then
    raise exception using errcode = '23514',
      message = 'foreign_account_blocked: Valyuta hesabı ilə hələ ödəniş və köçürmə etmək olmur. AZN hesabı seçin';
  end if;
  return new;
end;
$$;

revoke all on function public._foreign_account_guard() from public, anon, authenticated;

do $$
declare
  r record;
begin
  -- Every column of every table that points to accounts.
  for r in
    select c.conrelid::regclass as tbl, a.attname as col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = 'public.accounts'::regclass and c.conparentid = 0
  loop
    execute format('drop trigger if exists %I on %s', 'trg_foreign_account_' || r.col, r.tbl);
    execute format('create trigger %I before insert or update of %I on %s for each row execute function public._foreign_account_guard(%L)',
                   'trg_foreign_account_' || r.col, r.col, r.tbl, r.col);
  end loop;
end;
$$;

-- ─── A new account with its currency ─────────────────────────────────────────

create or replace function public.create_account_currency(p_code text, p_name text, p_type text, p_currency text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  -- The same permission as create_account_atomic, checked before anything else.
  if not (public.require_permission('can_manage_finance') or public.require_permission('can_manage_settings')) then
    raise exception using errcode = '42501', message = 'forbidden: Hesab yaratmaq üçün icazəniz yoxdur';
  end if;
  if not exists (select 1 from public.currencies c where c.code = p_currency and c.is_active) then
    raise exception using errcode = '22023', message = 'invalid_currency: Valyuta tapılmadı';
  end if;
  v_id := public.create_account_atomic(p_code, p_name, p_type, 0);
  update public.accounts set currency_code = p_currency where id = v_id;
  return v_id;
end;
$$;

revoke all on function public.create_account_currency(text, text, text, text) from public, anon;
grant execute on function public.create_account_currency(text, text, text, text) to authenticated, service_role;
