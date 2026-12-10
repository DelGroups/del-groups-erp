-- CUR-3 (MULTI_CURRENCY): revaluation of foreign-currency cash and bank accounts.
--   * On a chosen day each foreign account's AZN value becomes its balance x the rate of that day
--     (exchange_rates, as _currency_rate reads them). One journal entry per run takes the differences to the
--     fx_gain / fx_loss roles and accounts.balance follows. The balance in the account's currency, and
--     transactions, do not change: a revaluation moves no money.
--   * revaluation_preview shows it first, post_revaluation posts it, cancel_revaluation reverses it (admins).
--     revaluation_scheduled posts it for the server (the monthly workflow). An account is revalued once per
--     day; a day before its last revaluation and a closed period are refused.
--   * guard_check_c1 / c2, _cash_events, _cash_timeline_violations and reconcile_account_balance_atomic are
--     the current bodies that now know revaluations; AZN accounts work as before.
-- Safe to run twice.

create table if not exists public.currency_revaluations (
  id uuid primary key default gen_random_uuid(),
  reval_date date not null,
  status text not null default 'posted' check (status in ('posted', 'cancelled')),
  total_gain numeric(18,2) not null default 0,
  total_loss numeric(18,2) not null default 0,
  journal_entry_id uuid references public.journal_entries (id),
  cancel_journal_entry_id uuid references public.journal_entries (id),
  created_by uuid,
  created_at timestamptz not null default now(),
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancel_reason text
);
create table if not exists public.currency_revaluation_lines (
  id uuid primary key default gen_random_uuid(),
  revaluation_id uuid not null references public.currency_revaluations (id),
  account_id uuid not null references public.accounts (id),
  reval_date date not null,
  currency_code text not null references public.currencies (code),
  balance_fc numeric(18,2) not null,
  rate numeric(24,12),
  azn_before numeric(18,2) not null,
  azn_after numeric(18,2) not null,
  difference numeric(18,2) not null,
  cancelled boolean not null default false
);
-- Once per account and day.
create unique index if not exists currency_revaluation_lines_once
  on public.currency_revaluation_lines (account_id, reval_date) where not cancelled;
create index if not exists currency_revaluation_lines_run on public.currency_revaluation_lines (revaluation_id);

comment on table public.currency_revaluations is 'Revaluations of foreign-currency accounts (CUR-3), one row per run. Written only by the functions.';

-- Read and written only through the functions and the server.
alter table public.currency_revaluations enable row level security;
alter table public.currency_revaluation_lines enable row level security;
revoke all on public.currency_revaluations, public.currency_revaluation_lines from public, anon, authenticated;

-- ─── What a revaluation of a day would do ────────────────────────────────────

-- One row per foreign account with money or an AZN value on that day. state: ok (a difference to post),
-- same (no difference), done (already revalued on that day), later (revalued on a later day), no_rate.
create or replace function public._revaluation_rows(p_date date)
returns table (account_id uuid, account_name text, currency_code text, balance_fc numeric, rate numeric, rate_date date,
               azn_before numeric, azn_after numeric, difference numeric, state text)
language sql
stable
security definer
set search_path = public
as $$
  with b as (
    select a.id, a.name, a.currency_code,
           coalesce((select sum(case when t.type = 'Mədaxil' then t.amount_fc else -t.amount_fc end) from public.transactions t
                      where t.account_id = a.id and public._baku_day(coalesce(t.transaction_date, t.created_at)) <= p_date), 0) as fc,
           coalesce((select sum(case when t.type = 'Mədaxil' then t.amount else -t.amount end) from public.transactions t
                      where t.account_id = a.id and public._baku_day(coalesce(t.transaction_date, t.created_at)) <= p_date), 0)
             + coalesce((select sum(l.difference) from public.currency_revaluation_lines l
                          where l.account_id = a.id and not l.cancelled and l.reval_date <= p_date), 0) as azn,
           public._currency_rate(a.currency_code, p_date) as rate,
           (select max(r.rate_date) from public.exchange_rates r
             where r.currency_code = a.currency_code and r.rate_date <= p_date and r.rate_to_azn > 0) as rate_date,
           (select max(l.reval_date) from public.currency_revaluation_lines l where l.account_id = a.id and not l.cancelled) as last_day
      from public.accounts a
     where a.currency_code <> 'AZN'
  ), v as (
    -- An empty account is worth nothing, whatever the rate.
    select b.*, case when b.fc = 0 then 0::numeric else round(b.fc * b.rate, 2) end as after
      from b
     where b.fc <> 0 or b.azn <> 0 or b.last_day = p_date
  )
  select v.id, v.name, v.currency_code, round(v.fc, 2), v.rate, v.rate_date, round(v.azn, 2), v.after, round(v.after - v.azn, 2),
         case when v.last_day = p_date then 'done'
              when v.last_day > p_date then 'later'
              when v.after is null then 'no_rate'
              when round(v.after - v.azn, 2) = 0 then 'same'
              else 'ok' end
    from v
   order by v.name;
$$;

create or replace function public._assert_revaluation_date(p_date date)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_date is null then
    raise exception using errcode = '22023', message = 'revaluation_date: Tarixi seçin';
  end if;
  if p_date > public.document_today() then
    raise exception using errcode = '22023', message = 'revaluation_future: Gələcək tarixə yenidən qiymətləndirmə olmaz';
  end if;
  perform public.assert_accounting_period_open(p_date);
end;
$$;

create or replace function public._revaluation_admin()
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not (public.is_active_user() and public.user_is_admin()) then
    raise exception using errcode = '42501', message = 'forbidden: Yenidən qiymətləndirmə üçün icazəniz yoxdur';
  end if;
end;
$$;

-- ─── Post ────────────────────────────────────────────────────────────────────

-- p_expected: the net difference the user saw; refused when it is no longer that. Null: not checked.
create or replace function public._post_revaluation(p_date date, p_expected numeric)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := gen_random_uuid();
  v_row record;
  v_lines jsonb := '[]'::jsonb;
  v_gain numeric := 0;
  v_loss numeric := 0;
  v_count int := 0;
  v_memo text := 'Məzənnə fərqi (yenidən qiymətləndirmə) ' || to_char(p_date, 'DD.MM.YYYY');
  v_journal uuid;
begin
  perform public._assert_revaluation_date(p_date);
  perform pg_advisory_xact_lock(hashtext('currency_revaluation'));
  perform 1 from public.accounts where currency_code <> 'AZN' order by id for update;

  for v_row in select * from public._revaluation_rows(p_date) r where r.state = 'ok' loop
    v_count := v_count + 1;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'coa_code', coalesce(public.gl_coa_for_cash_account(v_row.account_id, null), public.gl_account_code_for_role('cash')),
      'account_id', v_row.account_id,
      'debit', greatest(v_row.difference, 0), 'credit', greatest(-v_row.difference, 0),
      'line_memo', v_memo || ': ' || v_row.account_name));
    v_gain := v_gain + greatest(v_row.difference, 0);
    v_loss := v_loss + greatest(-v_row.difference, 0);
  end loop;
  if p_expected is not null and v_gain - v_loss <> round(p_expected, 2) then
    raise exception using errcode = '22023', message = 'revaluation_changed: Məlumat dəyişib, yenidən baxın';
  end if;
  if v_count = 0 then
    return jsonb_build_object('success', true, 'accounts', 0);
  end if;

  if v_gain > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('coa_code', public.gl_account_code_for_role('fx_gain'), 'debit', 0, 'credit', v_gain, 'line_memo', v_memo));
  end if;
  if v_loss > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('coa_code', public.gl_account_code_for_role('fx_loss'), 'debit', v_loss, 'credit', 0, 'line_memo', v_memo));
  end if;

  insert into public.currency_revaluations (id, reval_date, total_gain, total_loss, created_by)
  values (v_id, p_date, v_gain, v_loss, auth.uid());
  insert into public.currency_revaluation_lines (revaluation_id, account_id, reval_date, currency_code, balance_fc, rate, azn_before, azn_after, difference)
  select v_id, r.account_id, p_date, r.currency_code, r.balance_fc, r.rate, r.azn_before, r.azn_after, r.difference
    from public._revaluation_rows(p_date) r where r.state = 'ok';
  update public.accounts a set balance = coalesce(a.balance, 0) + l.difference
    from public.currency_revaluation_lines l where l.revaluation_id = v_id and l.account_id = a.id;

  -- The entry is dated that day (the trigger on journal_entries follows this setting).
  perform public.use_document_date(p_date);
  v_journal := public.post_journal_entry(jsonb_build_object(
    'source_type', 'currency_revaluation', 'source_id', v_id, 'idempotency_key', 'currency_revaluation:' || v_id::text,
    'entry_date', p_date, 'memo', v_memo, 'lines', v_lines));
  perform set_config('app.document_date', '', true);
  update public.currency_revaluations set journal_entry_id = v_journal where id = v_id;
  return jsonb_build_object('success', true, 'revaluation_id', v_id, 'journal_entry_id', v_journal, 'accounts', v_count, 'gain', v_gain, 'loss', v_loss);
end;
$$;

revoke all on function public._revaluation_rows(date) from public, anon, authenticated;
revoke all on function public._assert_revaluation_date(date) from public, anon, authenticated;
revoke all on function public._revaluation_admin() from public, anon, authenticated;
revoke all on function public._post_revaluation(date, numeric) from public, anon, authenticated;

create or replace function public.revaluation_preview(p_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public._revaluation_admin();
  perform public._assert_revaluation_date(p_date);
  return coalesce((select jsonb_agg(to_jsonb(r) order by r.account_name) from public._revaluation_rows(p_date) r), '[]'::jsonb);
end;
$$;

create or replace function public.post_revaluation(p_date date, p_expected numeric)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not (public.is_active_user() and public.user_is_admin()) then
    raise exception using errcode = '42501', message = 'forbidden: Yenidən qiymətləndirmə üçün icazəniz yoxdur';
  end if;
  return public._post_revaluation(p_date, p_expected);
end;
$$;

-- For the server only (the monthly workflow).
create or replace function public.revaluation_scheduled(p_date date)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public._post_revaluation(p_date, null);
$$;

-- ─── Reverse ─────────────────────────────────────────────────────────────────

create or replace function public.cancel_revaluation(p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reason text := nullif(btrim(p_reason), '');
  v_run public.currency_revaluations%rowtype;
  v_journal uuid;
begin
  if not (public.is_active_user() and public.user_is_admin()) then
    raise exception using errcode = '42501', message = 'forbidden: Yenidən qiymətləndirmə üçün icazəniz yoxdur';
  end if;
  if v_reason is null or char_length(v_reason) < 3 then
    raise exception using errcode = '22023', message = 'revaluation_reason: Ləğv etmə səbəbini yazın';
  end if;
  perform pg_advisory_xact_lock(hashtext('currency_revaluation'));
  select * into v_run from public.currency_revaluations where id = p_id for update;
  if not found or v_run.status <> 'posted' then
    raise exception using errcode = 'P0002', message = 'revaluation_not_found: Yenidən qiymətləndirmə tapılmadı və ya ləğv edilib';
  end if;
  -- The reversal is dated that day, so the day must be open; newer revaluations go first (they were
  -- computed on top of this one).
  perform public.assert_accounting_period_open(v_run.reval_date);
  if exists (select 1 from public.currency_revaluation_lines l
              join public.currency_revaluation_lines n on n.account_id = l.account_id and n.reval_date > l.reval_date and not n.cancelled
             where l.revaluation_id = p_id) then
    raise exception using errcode = '22023', message = 'revaluation_later: Əvvəlcə sonrakı yenidən qiymətləndirməni ləğv edin';
  end if;

  perform 1 from public.accounts where currency_code <> 'AZN' order by id for update;
  update public.accounts a set balance = coalesce(a.balance, 0) - l.difference
    from public.currency_revaluation_lines l where l.revaluation_id = p_id and l.account_id = a.id;
  update public.currency_revaluation_lines set cancelled = true where revaluation_id = p_id;
  perform set_config('app.document_date', '', true);
  v_journal := public.reverse_journal_entry(v_run.journal_entry_id, 'Yenidən qiymətləndirmə ləğv edildi: ' || v_reason, v_run.reval_date);
  update public.currency_revaluations
     set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = v_reason, cancel_journal_entry_id = v_journal
   where id = p_id;
  return jsonb_build_object('success', true, 'cancel_journal_entry_id', v_journal);
end;
$$;

revoke all on function public.revaluation_preview(date) from public, anon;
revoke all on function public.post_revaluation(date, numeric) from public, anon;
revoke all on function public.cancel_revaluation(uuid, text) from public, anon;
revoke all on function public.revaluation_scheduled(date) from public, anon, authenticated;
grant execute on function public.revaluation_preview(date) to authenticated, service_role;
grant execute on function public.post_revaluation(date, numeric) to authenticated, service_role;
grant execute on function public.cancel_revaluation(uuid, text) to authenticated, service_role;
grant execute on function public.revaluation_scheduled(date) to service_role;

-- ─── Checks that read the AZN balance of an account ──────────────────────────

-- The AZN balance of an account = its rows + its revaluations.
CREATE OR REPLACE FUNCTION public.reconcile_account_balance_atomic(p_account_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row RECORD;
  v_ledger NUMERIC;
  v_previous NUMERIC;
  v_fixed INT := 0;
  v_results JSONB := '[]'::jsonb;
BEGIN
  IF NOT (
    public.require_permission('can_manage_finance')
    OR public.require_permission('can_manage_settings')
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
            MESSAGE = 'forbidden: Balans uyğunlaşdırması üçün icazəniz yoxdur';
  END IF;

  FOR v_row IN
    SELECT id, balance, name, code
    FROM accounts
    WHERE p_account_id IS NULL OR id = p_account_id
    ORDER BY name
  LOOP
    SELECT COALESCE(SUM(
      CASE
        WHEN type = 'Mədaxil' THEN amount
        WHEN type = 'Məxaric' THEN -amount
        ELSE 0
      END
    ), 0)
    INTO v_ledger
    FROM transactions
    WHERE account_id = v_row.id;
    -- CUR-3: a foreign-currency account also carries its revaluations.
    v_ledger := v_ledger + COALESCE((SELECT SUM(difference) FROM currency_revaluation_lines
                                      WHERE account_id = v_row.id AND NOT cancelled), 0);

    v_previous := COALESCE(v_row.balance, 0);

    UPDATE accounts
    SET balance = COALESCE(v_ledger, 0)
    WHERE id = v_row.id;

    IF abs(v_previous - COALESCE(v_ledger, 0)) > 0.0001 THEN
      v_fixed := v_fixed + 1;
    END IF;

    v_results := v_results || jsonb_build_array(
      jsonb_build_object(
        'account_id', v_row.id,
        'account_name', v_row.name,
        'account_code', v_row.code,
        'previous_balance', v_previous,
        'ledger_balance', COALESCE(v_ledger, 0),
        'adjusted', abs(v_previous - COALESCE(v_ledger, 0)) > 0.0001
      )
    );
  END LOOP;

  IF p_account_id IS NOT NULL AND v_fixed = 0 AND jsonb_array_length(v_results) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'account_not_found: Hesab tapılmadı';
  END IF;

  RETURN jsonb_build_object(
    'accounts_checked', jsonb_array_length(v_results),
    'accounts_adjusted', v_fixed,
    'results', v_results
  );
END;
$function$;

-- C1, cash below zero. CUR-3: a foreign-currency account runs in its own currency, valued in AZN at the
-- rate of each row, so a changed rate alone never takes it below zero.
CREATE OR REPLACE FUNCTION public.guard_check_c1(p_params jsonb, p_since timestamp with time zone)
 RETURNS TABLE(fingerprint text, severity text, entity_type text, entity_id uuid, doc_no text, doc_date date, partner_type text, partner_id uuid, amount numeric, details jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH t AS (
    SELECT t.account_id, t.id, COALESCE(t.transaction_date, t.created_at) AS at,
           public._guard_tx_signed(t.type, CASE WHEN a.currency_code <> 'AZN' THEN COALESCE(t.amount_fc, 0) ELSE t.amount END) AS signed,
           CASE WHEN a.currency_code <> 'AZN' THEN a.balance_fc ELSE COALESCE(a.balance, 0) END AS now_balance,
           CASE WHEN a.currency_code <> 'AZN' THEN COALESCE(t.rate, 0) ELSE 1 END AS rate
    FROM public.transactions t JOIN public.accounts a ON a.id = t.account_id
  ),
  run AS (
    SELECT t.*,
           sum(t.signed) OVER (PARTITION BY t.account_id ORDER BY t.at, t.id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum,
           sum(t.signed) OVER (PARTITION BY t.account_id) AS all_rows
    FROM t
  ),
  bal AS (
    SELECT r.account_id, r.id, r.at,
           round((r.now_balance - r.all_rows + r.cum) * r.rate, 2) AS running
    FROM run r
  ),
  neg AS (
    SELECT b.account_id, min(b.running) AS lowest, min(b.at) FILTER (WHERE b.running < 0) AS first_at,
           count(*) FILTER (WHERE b.running < 0) AS rows_below
    FROM bal b
    GROUP BY b.account_id
    HAVING min(b.running) < -public._guard_num(p_params, 'tolerance', 0.01)
  )
  SELECT 'C1:' || a.id, NULL::text, 'account', a.id, a.code, (n.first_at AT TIME ZONE 'Asia/Baku')::date, NULL::text, NULL::uuid,
         n.lowest,
         jsonb_build_object('account_name', a.name, 'lowest_balance', n.lowest, 'first_negative_at', n.first_at, 'rows_below_zero', n.rows_below)
  FROM neg n JOIN public.accounts a ON a.id = n.account_id;
$function$;

-- C2, stored balance against the rows. CUR-3: the revaluations count as well.
CREATE OR REPLACE FUNCTION public.guard_check_c2(p_params jsonb, p_since timestamp with time zone)
 RETURNS TABLE(fingerprint text, severity text, entity_type text, entity_id uuid, doc_no text, doc_date date, partner_type text, partner_id uuid, amount numeric, details jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH t AS (
    SELECT x.account_id, round(sum(x.signed), 2) AS total, sum(x.n) AS n
    FROM (
      SELECT t.account_id, public._guard_tx_signed(t.type, t.amount) AS signed, 1 AS n
      FROM public.transactions t WHERE t.account_id IS NOT NULL
      UNION ALL
      SELECT l.account_id, l.difference, 0 FROM public.currency_revaluation_lines l WHERE NOT l.cancelled
    ) x
    GROUP BY x.account_id
  )
  SELECT 'C2:' || a.id, NULL::text, 'account', a.id, a.code, NULL::date, NULL::text, NULL::uuid,
         abs(round(COALESCE(a.balance, 0), 2) - COALESCE(t.total, 0)),
         jsonb_build_object('account_name', a.name, 'balance', round(COALESCE(a.balance, 0), 2),
                            'transactions_total', COALESCE(t.total, 0), 'transactions', COALESCE(t.n, 0))
  FROM public.accounts a
  LEFT JOIN t ON t.account_id = a.id
  WHERE abs(round(COALESCE(a.balance, 0), 2) - COALESCE(t.total, 0)) > public._guard_num(p_params, 'tolerance', 0.01);
$function$;

-- The cash timeline of a date change. CUR-3: a foreign-currency account runs in its own currency; the
-- result is in AZN at the rate of that day.
CREATE OR REPLACE FUNCTION public._cash_events(p_account_id uuid)
 RETURNS TABLE(ev_key text, ts timestamp with time zone, amount numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT 'transactions:' || t.id, COALESCE(t.transaction_date, t.created_at),
         CASE WHEN t.type LIKE 'M%daxil' THEN 1 ELSE -1 END * CASE WHEN a.currency_code <> 'AZN' THEN COALESCE(t.amount_fc, 0) ELSE t.amount END
  FROM public.transactions t JOIN public.accounts a ON a.id = t.account_id
  WHERE t.account_id = p_account_id
    AND NOT public._is_storno_pair(t);
$function$;

CREATE OR REPLACE FUNCTION public._cash_timeline_violations(p_moves jsonb)
 RETURNS TABLE(account_id uuid, at timestamp with time zone, balance numeric, shortfall numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH mv AS (
    -- The moves come in AZN; a row of a foreign-currency account counts with its own amount.
    SELECT (m->>'key') AS k, (m->>'account_id')::uuid AS aid,
           CASE WHEN a.currency_code <> 'AZN'
                THEN sign((m->>'amount')::numeric) * COALESCE((SELECT t.amount_fc FROM public.transactions t WHERE 'transactions:' || t.id = m->>'key'), 0)
                ELSE (m->>'amount')::numeric END AS q,
           (m->>'old_ts')::timestamptz AS o, (m->>'new_ts')::timestamptz AS n
    FROM jsonb_array_elements(COALESCE(p_moves, '[]'::jsonb)) m
    LEFT JOIN public.accounts a ON a.id = (m->>'account_id')::uuid
  ),
  accs AS (SELECT aid, MIN(LEAST(o, n)) AS from_ts FROM mv GROUP BY aid),
  start AS (
    SELECT a.id AS aid, a.currency_code, CASE WHEN a.currency_code <> 'AZN' THEN a.balance_fc ELSE COALESCE(a.balance, 0) END AS bal
    FROM public.accounts a JOIN accs ON accs.aid = a.id
  ),
  other AS (
    SELECT ac.aid, e.ev_key AS k, e.ts, e.amount AS q
    FROM accs ac, LATERAL public._cash_events(ac.aid) e
    WHERE e.ts >= ac.from_ts
      AND NOT EXISTS (SELECT 1 FROM mv WHERE mv.k = e.ev_key)
  ),
  before_set AS (SELECT aid, k, ts, q FROM other UNION ALL SELECT aid, k, o, q FROM mv),
  after_set AS (SELECT aid, k, ts, q FROM other UNION ALL SELECT aid, k, n, q FROM mv),
  after_points AS (
    SELECT a.aid, a.ts, a.k,
           (SELECT s.bal FROM start s WHERE s.aid = a.aid)
             - COALESCE(SUM(a.q) OVER (PARTITION BY a.aid ORDER BY a.ts DESC, a.k DESC
                                       ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS bal
    FROM after_set a
  ),
  bad AS (
    SELECT ap.aid, ap.ts,
           ap.bal * CASE WHEN s.currency_code <> 'AZN' THEN COALESCE(public._currency_rate(s.currency_code, public._baku_day(ap.ts)),
             (SELECT t.rate FROM public.transactions t WHERE t.account_id = ap.aid AND t.rate > 0 ORDER BY COALESCE(t.transaction_date, t.created_at) LIMIT 1), 1) ELSE 1 END AS bal
    FROM after_points ap
    JOIN accs ac ON ac.aid = ap.aid
    JOIN start s ON s.aid = ap.aid
    WHERE ap.ts >= ac.from_ts
      AND ap.bal < -0.005
      AND ap.bal < (
        s.bal
        - COALESCE((SELECT SUM(b.q) FROM before_set b WHERE b.aid = ap.aid AND (b.ts, b.k) > (ap.ts, ap.k)), 0)
      ) - 0.005
  )
  SELECT bad.aid, bad.ts, round(bad.bal, 2), round(-bad.bal, 2)
  FROM bad
  ORDER BY bad.aid, bad.ts;
$function$;

revoke all on function public._cash_events(uuid) from public, anon, authenticated;
revoke all on function public._cash_timeline_violations(jsonb) from public, anon, authenticated;
