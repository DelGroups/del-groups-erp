-- COA-3: move the live chart of accounts to the Azerbaijan national chart (AZ-NAS).
--
-- Data only, no journal re-posting. Plan: docs/generalization/COA-standard-chart-proposal-2026-12-03.md
-- (sections 4, 6, 9) and docs/prompts/cleanup-2026-12-03/COA-3-recode-to-national-chart.md.
-- Del decided on 2026-12-03: no separate accountant review; the 1C-aligned mapping below, stored in
-- coa_migration_map so any line of it can be changed later (coa_remap_account).
--
--   1. coa_migration_map (old code -> national code) and the run, log, line-move, undo and snapshot tables.
--   2. _coa_national_apply(), run once at the end of this file, in one statement (all or nothing):
--      a. a snapshot of every journal line (month, old code, the national code it must end on);
--      b. accounts that map one-to-one are recoded in place (same id, so their history moves with
--         them; legacy_code keeps the old code); accounts the table does not know get the nearest
--         national account by type and a map row with reason 'auto (COA-3) ...';
--      c. the AZ-NAS groups and parents from coa_template_accounts are added as group accounts, plus
--         the national posting sub-accounts (XXX.NN), the new empty ones included;
--      d. merges (two old codes, one national account) move the lines to the surviving row and switch
--         the empty row off (never deleted); cash split: every cash / bank account (public.accounts)
--         gets its own sub-account under 221 (Kassa) or 223 (Bank) and its journal lines move there;
--         cash lines with no account stay on 221.00;
--      e. roles follow their accounts; 14 new roles for later work; account_type income -> revenue;
--      f. the trial balance per month and national account is compared with the snapshot: any
--         difference above 0.005, or any line not on the account it was planned for, raises an
--         exception and nothing is kept.
--      Lines in closed periods move too. The period lock (trg_journal_entries_period_guard) guards
--      journal_entries only and this move never touches a journal_entries row, so nothing is bypassed
--      silently; the session flag erp.coa_migration = 'on' is set for the move only and the count of
--      closed-period lines moved is logged (coa_migration_log step 'period_lock').
--   3. coa_remap_account(from, to, reason): admin only, audited, refuses lines in a closed period.
--   4. Cash routing after the move: a new cash / bank account gets its own sub-account, and a cash line
--      posted to 221.00 for an account that has its own sub-account lands on that sub-account.
--   5. Reports: trial balance, P&L and balance sheet read the national structure (section = first
--      digit, group = first two digits) and return legacy_code.
-- Idempotent: a second run does nothing. Rollback: supabase/scripts/coa3_rollback.sql.
-- Test: supabase/tests/coa_national.sql.

-- 1. Tables -------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.coa_migration_map (
  old_code text PRIMARY KEY,
  new_code text NOT NULL,
  new_name_az text,
  reason text,
  applied_at timestamptz,
  applied_by uuid
);
COMMENT ON TABLE public.coa_migration_map IS 'COA-3: which national account each old account code moved to. Change a line later with coa_remap_account.';

CREATE TABLE IF NOT EXISTS public.coa_migration_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at timestamptz NOT NULL DEFAULT now(),
  applied_by uuid,
  completed_at timestamptz,
  reverted_at timestamptz,
  reverted_by uuid
);
COMMENT ON TABLE public.coa_migration_runs IS 'COA-3: one row per run of _coa_national_apply (and its rollback).';

CREATE TABLE IF NOT EXISTS public.coa_migration_log (
  id bigserial PRIMARY KEY,
  run_id uuid REFERENCES public.coa_migration_runs(id),
  step text NOT NULL,
  from_coa_id uuid,
  to_coa_id uuid,
  from_code text,
  to_code text,
  line_count int NOT NULL DEFAULT 0,
  closed_period_lines int NOT NULL DEFAULT 0,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid
);
COMMENT ON TABLE public.coa_migration_log IS 'COA-3: what the move did (recodes, merges, cash split, created accounts, roles) and every later coa_remap_account.';

CREATE TABLE IF NOT EXISTS public.coa_migration_line_moves (
  id bigserial PRIMARY KEY,
  run_id uuid REFERENCES public.coa_migration_runs(id),
  log_id bigint REFERENCES public.coa_migration_log(id),
  line_id uuid NOT NULL,
  from_coa_id uuid NOT NULL,
  to_coa_id uuid NOT NULL,
  step text NOT NULL
);
CREATE INDEX IF NOT EXISTS coa_migration_line_moves_run_idx ON public.coa_migration_line_moves (run_id);
COMMENT ON TABLE public.coa_migration_line_moves IS 'COA-3: every journal line that changed account (journal_entry_lines.coa_id from -> to); the rollback reads it.';

CREATE TABLE IF NOT EXISTS public.coa_migration_undo (
  run_id uuid NOT NULL REFERENCES public.coa_migration_runs(id),
  kind text NOT NULL CHECK (kind IN ('coa', 'account', 'role', 'guard_rule')),
  key text NOT NULL,
  before jsonb NOT NULL,
  PRIMARY KEY (run_id, kind, key)
);
COMMENT ON TABLE public.coa_migration_undo IS 'COA-3: chart rows, cash account links, roles and guard rule params as they were before the run (rollback).';

CREATE TABLE IF NOT EXISTS public.coa_migration_balances_before (
  run_id uuid NOT NULL REFERENCES public.coa_migration_runs(id),
  month date NOT NULL,
  code text NOT NULL,
  debit numeric NOT NULL DEFAULT 0,
  credit numeric NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, month, code)
);
COMMENT ON TABLE public.coa_migration_balances_before IS 'COA-3: trial balance per month and OLD account code before the move (the rollback must give it back).';

CREATE TABLE IF NOT EXISTS public.coa_migration_snapshot (
  run_id uuid NOT NULL REFERENCES public.coa_migration_runs(id),
  month date NOT NULL,
  new_code text NOT NULL,
  old_codes text[] NOT NULL DEFAULT '{}',
  debit_before numeric NOT NULL DEFAULT 0,
  credit_before numeric NOT NULL DEFAULT 0,
  debit_after numeric NOT NULL DEFAULT 0,
  credit_after numeric NOT NULL DEFAULT 0,
  diff numeric GENERATED ALWAYS AS (abs(debit_after - debit_before) + abs(credit_after - credit_before)) STORED,
  PRIMARY KEY (run_id, month, new_code)
);
COMMENT ON TABLE public.coa_migration_snapshot IS 'COA-3: trial balance per month and national account: the old lines mapped through coa_migration_map and the cash split (before) against the lines after the move (after). diff must be 0.';

-- RLS is switched on statically (tests/rlsCoverage.test.mjs reads these lines); the policies and grants below.
ALTER TABLE public.coa_migration_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coa_migration_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coa_migration_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coa_migration_line_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coa_migration_undo ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coa_migration_balances_before ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coa_migration_snapshot ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['coa_migration_map', 'coa_migration_runs', 'coa_migration_log', 'coa_migration_line_moves',
                           'coa_migration_undo', 'coa_migration_balances_before', 'coa_migration_snapshot'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.user_is_admin() OR public.require_permission(''can_manage_finance''))', t || '_select', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

-- 2. The mapping (Del, 2026-12-03; 1C equivalents in the reason) ---------------------------------

INSERT INTO public.coa_migration_map (old_code, new_code, new_name_az, reason) VALUES
  ('1000', '221.00', 'Kassa (bölüşdürülməmiş)', 'Merged with 1100; lines with a cash account go to that account''s 221/223 sub-account (1C: 50/51)'),
  ('1100', '221.00', 'Kassa (bölüşdürülməmiş)', 'Lines with a cash account go to that account''s 221/223 sub-account; lines without one stay here (1C: 50/51)'),
  ('1200', '211.01', 'Alıcılar və sifarişçilərin qısamüddətli debitor borcları', '1C: 62'),
  ('1300', '205.01', 'Mallar', '1C: 41'),
  ('1350', '202.01', 'İstehsalat məsrəfləri', '1C: 20'),
  ('1360', '205.02', 'Yolda olan mallar', '1C: 41 (in transit)'),
  ('1410', '241.01', 'Əvəzləşdirilən ƏDV', '1C: 19'),
  ('2100', '531.01', 'Malsatan və podratçılara qısamüddətli kreditor borcları', '1C: 60'),
  ('2150', '538.01', 'Alınmış, fakturası gözlənilən mallar', '1C: 60 (uninvoiced receipts)'),
  ('2400', '244.01', 'Təhtəlhesab şəxslərlə hesablaşmalar', '1C: 71'),
  ('2500', '504.01', 'Təsisçidən alınmış borclar', '1C: 66.03'),
  ('3000', '301.01', 'Nominal (nizamnamə) kapital', '1C: 80'),
  ('3100', '217.01', 'Təsisçinin borcu (götürmələr)', '1C: 76/73; an LLC has no drawings: it is the founder''s debt to the company'),
  ('3900', '343.01', 'Keçmiş illər üzrə bölüşdürülməmiş mənfəət (ilkin qalıqlar)', '1C: 000 -> 84'),
  ('4000', '601.01', 'Satış', 'Merged with 4100 (1C: 90.01)'),
  ('4100', '601.01', 'Satış', 'Merged into 4000 (1C: 90.01)'),
  ('4950', '611.01', 'Sair əməliyyat gəlirləri', 'Merged with 4990 (1C: 91.01)'),
  ('4960', '611.02', 'Məzənnə fərqi gəliri', '1C: 91.01'),
  ('4990', '611.01', 'Sair əməliyyat gəlirləri', 'Merged into 4950 (1C: 91.01)'),
  ('5000', '701.01', 'Satışın maya dəyəri', 'Merged with 5100 (1C: 90.02)'),
  ('5100', '701.01', 'Satışın maya dəyəri', 'Merged into 5000 (1C: 90.02)'),
  ('6000', '721.01', 'İnzibati xərclər', 'Merged into 6100 (1C: 26)'),
  ('6100', '721.01', 'İnzibati xərclər', 'Merged with 6000 (1C: 26)'),
  ('6190', '731.01', 'Sair əməliyyat xərcləri', '1C: 91.02'),
  ('6250', '731.02', 'İnventarizasiya çatışmazlığı', '1C: 94'),
  ('6260', '731.03', 'Məzənnə fərqi xərci', '1C: 91.02')
ON CONFLICT (old_code) DO NOTHING;

-- 3. The move -----------------------------------------------------------------------------------

-- Next free sub-account code under a 3-digit national account (221 -> 221.01, 221.02, ...).
CREATE OR REPLACE FUNCTION public._coa_next_subaccount_code(p_parent text)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_parent || '.' || lpad((COALESCE(max(substring(s.code FROM '\.([0-9]+)$')::int), 0) + 1)::text, 2, '0')
    FROM (SELECT code FROM public.chart_of_accounts
          UNION ALL SELECT new_code FROM public.coa_migration_map) s
   WHERE s.code LIKE p_parent || '.%';
$$;
REVOKE ALL ON FUNCTION public._coa_next_subaccount_code(text) FROM PUBLIC, anon, authenticated;

-- True once COA-3 is applied (and not rolled back).
CREATE OR REPLACE FUNCTION public.coa_national_active()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.coa_migration_runs WHERE completed_at IS NOT NULL AND reverted_at IS NULL);
$$;
REVOKE ALL ON FUNCTION public.coa_national_active() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coa_national_active() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public._coa_national_apply()
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  v_run uuid;
  v_n int;
  v_bad text;
  v_parent text;
  v_code text;
  r record;
BEGIN
  IF public.coa_national_active() OR EXISTS (SELECT 1 FROM public.chart_of_accounts WHERE code = '221.00') THEN
    RAISE NOTICE 'COA-3: the national chart is already in place; nothing to do';
    RETURN NULL;
  END IF;

  -- Migration-only marker (see the header): set for this transaction, logged below.
  PERFORM set_config('erp.coa_migration', 'on', true);
  LOCK TABLE public.chart_of_accounts, public.journal_entry_lines, public.accounts, public.gl_account_roles IN SHARE ROW EXCLUSIVE MODE;

  INSERT INTO public.coa_migration_runs (applied_by) VALUES (auth.uid()) RETURNING id INTO v_run;

  -- National posting sub-accounts this move creates or fills (az / en / ru).
  DROP TABLE IF EXISTS pg_temp._coa3_sub;
  CREATE TEMP TABLE _coa3_sub (code text PRIMARY KEY, az text NOT NULL, en text NOT NULL, ru text NOT NULL) ON COMMIT DROP;
  INSERT INTO _coa3_sub VALUES
    ('221.00', 'Kassa (bölüşdürülməmiş)', 'Cash (not allocated to a cash desk)', 'Касса (не распределённая)'),
    ('211.01', 'Alıcılar və sifarişçilərin qısamüddətli debitor borcları', 'Short-term receivables from customers', 'Краткосрочная дебиторская задолженность покупателей и заказчиков'),
    ('205.01', 'Mallar', 'Goods', 'Товары'),
    ('202.01', 'İstehsalat məsrəfləri', 'Production costs (work in progress)', 'Затраты на производство (НЗП)'),
    ('205.02', 'Yolda olan mallar', 'Goods in transit', 'Товары в пути'),
    ('241.01', 'Əvəzləşdirilən ƏDV', 'Recoverable VAT', 'НДС к зачёту'),
    ('531.01', 'Malsatan və podratçılara qısamüddətli kreditor borcları', 'Short-term payables to suppliers and contractors', 'Краткосрочная кредиторская задолженность поставщикам и подрядчикам'),
    ('538.01', 'Alınmış, fakturası gözlənilən mallar', 'Goods received, invoice not received', 'Полученные товары без счёта-фактуры'),
    ('244.01', 'Təhtəlhesab şəxslərlə hesablaşmalar', 'Settlements with accountable persons', 'Расчёты с подотчётными лицами'),
    ('504.01', 'Təsisçidən alınmış borclar', 'Loans received from the founder', 'Займы, полученные от учредителя'),
    ('301.01', 'Nominal (nizamnamə) kapital', 'Charter capital', 'Уставный капитал'),
    ('217.01', 'Təsisçinin borcu (götürmələr)', 'Founder''s debt (withdrawals)', 'Задолженность учредителя (изъятия)'),
    ('343.01', 'Keçmiş illər üzrə bölüşdürülməmiş mənfəət (ilkin qalıqlar)', 'Retained earnings of prior years (opening balances)', 'Нераспределённая прибыль прошлых лет (начальные остатки)'),
    ('601.01', 'Satış', 'Sales', 'Продажи'),
    ('611.01', 'Sair əməliyyat gəlirləri', 'Other operating income', 'Прочие операционные доходы'),
    ('611.02', 'Məzənnə fərqi gəliri', 'Foreign exchange gain', 'Доход от курсовой разницы'),
    ('701.01', 'Satışın maya dəyəri', 'Cost of sales', 'Себестоимость продаж'),
    ('721.01', 'İnzibati xərclər', 'Administrative expenses', 'Административные расходы'),
    ('731.01', 'Sair əməliyyat xərcləri', 'Other operating expenses', 'Прочие операционные расходы'),
    ('731.02', 'İnventarizasiya çatışmazlığı', 'Inventory count shortage', 'Недостача по инвентаризации'),
    ('731.03', 'Məzənnə fərqi xərci', 'Foreign exchange loss', 'Расход от курсовой разницы'),
    -- New, empty until later work uses them.
    ('521.01', 'ƏDV', 'VAT payable', 'НДС к уплате'),
    ('521.02', 'Gəlir vergisi (əməkhaqqı)', 'Personal income tax (payroll)', 'Подоходный налог (зарплата)'),
    ('521.03', 'Mənfəət vergisi', 'Corporate income tax', 'Налог на прибыль'),
    ('522.01', 'DSMF', 'State Social Protection Fund (DSMF)', 'Государственный фонд социальной защиты (DSMF)'),
    ('522.02', 'İşsizlikdən sığorta', 'Unemployment insurance', 'Страхование от безработицы'),
    ('522.03', 'İcbari tibbi sığorta', 'Compulsory medical insurance', 'Обязательное медицинское страхование'),
    ('533.01', 'Əməkhaqqı üzrə borclar', 'Salaries payable', 'Задолженность по заработной плате'),
    ('534.01', 'Dividend borcları', 'Dividends payable', 'Задолженность по дивидендам'),
    ('344.01', 'Elan edilmiş dividendlər', 'Declared dividends', 'Объявленные дивиденды'),
    ('341.01', 'Hesabat dövrünün xalis mənfəəti', 'Net profit of the reporting period', 'Чистая прибыль отчётного периода'),
    ('222.01', 'Yolda olan pul köçürmələri', 'Cash in transit', 'Денежные переводы в пути'),
    ('243.01', 'Verilmiş avanslar', 'Advances given', 'Выданные авансы'),
    ('543.01', 'Alınmış avanslar', 'Advances received', 'Полученные авансы'),
    ('233.01', 'Təsisçiyə verilmiş borclar', 'Loans given to the founder', 'Займы, выданные учредителю'),
    ('302.01', 'Nizamnamə kapitalının ödənilməmiş hissəsi', 'Unpaid charter capital', 'Неоплаченная часть уставного капитала'),
    ('602.01', 'Satışın qaytarılması və güzəştlər', 'Sales returns and allowances', 'Возвраты и скидки с продаж'),
    ('111.01', 'Əsas vəsaitlər', 'Fixed assets', 'Основные средства'),
    ('112.01', 'Əsas vəsaitlərin amortizasiyası', 'Depreciation of fixed assets', 'Амортизация основных средств'),
    ('801.01', 'Ümumi mənfəət', 'Gross profit', 'Валовая прибыль');

  -- Before: every chart row, cash account link and role, for the rollback.
  INSERT INTO public.coa_migration_undo (run_id, kind, key, before)
  SELECT v_run, 'coa', c.id::text, to_jsonb(c) FROM public.chart_of_accounts c;
  INSERT INTO public.coa_migration_undo (run_id, kind, key, before)
  SELECT v_run, 'account', a.id::text, jsonb_build_object('coa_id', a.coa_id) FROM public.accounts a;
  INSERT INTO public.coa_migration_undo (run_id, kind, key, before)
  SELECT v_run, 'role', g.role_key, jsonb_build_object('coa_id', g.coa_id) FROM public.gl_account_roles g;

  -- a. The accounts that move: everything not already a national sub-account that is in the map,
  --    active, or carries journal lines.
  DROP TABLE IF EXISTS pg_temp._coa3_rows;
  CREATE TEMP TABLE _coa3_rows ON COMMIT DROP AS
  SELECT c.id, c.code, c.name, c.account_type, c.normal_side, c.statement
    FROM public.chart_of_accounts c
   WHERE c.code !~ '^[0-9]{3}\.[0-9]+$'
     AND (COALESCE(c.is_active, true)
          OR EXISTS (SELECT 1 FROM public.journal_entry_lines l WHERE l.coa_id = c.id)
          OR EXISTS (SELECT 1 FROM public.coa_migration_map m WHERE m.old_code = c.code));

  -- Accounts the mapping table does not know: nearest national account by type, own sub-account.
  FOR r IN SELECT x.* FROM _coa3_rows x
            WHERE NOT EXISTS (SELECT 1 FROM public.coa_migration_map m WHERE m.old_code = x.code)
            ORDER BY x.code LOOP
    v_parent := CASE
      WHEN r.account_type = 'asset' THEN '245'
      WHEN r.account_type = 'liability' THEN '545'
      WHEN r.account_type = 'equity' THEN '335'
      WHEN r.account_type IN ('revenue', 'income') THEN '611'
      WHEN r.account_type = 'expense' THEN '731'
      WHEN COALESCE(r.statement, 'balance') = 'pnl' THEN CASE WHEN r.normal_side = 'credit' THEN '611' ELSE '731' END
      ELSE CASE WHEN r.normal_side = 'credit' THEN '545' ELSE '245' END
    END;
    -- Skip the numbers the defined sub-accounts use.
    v_code := public._coa_next_subaccount_code(v_parent);
    WHILE EXISTS (SELECT 1 FROM _coa3_sub s WHERE s.code = v_code) LOOP
      v_code := v_parent || '.' || lpad((substring(v_code FROM '\.([0-9]+)$')::int + 1)::text, 2, '0');
    END LOOP;
    INSERT INTO public.coa_migration_map (old_code, new_code, new_name_az, reason)
    VALUES (r.code, v_code, r.name, format('auto (COA-3): not in the mapping table; nearest national account %s by type %s', v_parent, r.account_type));
    INSERT INTO public.coa_migration_log (run_id, step, from_coa_id, from_code, to_code, detail, created_by)
    VALUES (v_run, 'auto_map', r.id, r.code, v_code, jsonb_build_object('name', r.name, 'account_type', r.account_type), auth.uid());
  END LOOP;

  -- The plan per old account: its national code and the row that carries it afterwards (survivor).
  -- Survivor: an existing row with that code, else the row a non-legacy role points to, else the
  -- lowest old code.
  DROP TABLE IF EXISTS pg_temp._coa3_plan;
  CREATE TEMP TABLE _coa3_plan ON COMMIT DROP AS
  SELECT x.id, x.code AS old_code, m.new_code, m.new_name_az,
         COALESCE(
           (SELECT c.id FROM public.chart_of_accounts c WHERE c.code = m.new_code),
           first_value(x.id) OVER (
             PARTITION BY m.new_code
             ORDER BY EXISTS (SELECT 1 FROM public.gl_account_roles g WHERE g.coa_id = x.id AND g.role_key NOT LIKE '%\_legacy') DESC,
                      x.code)
         ) AS survivor_id
    FROM _coa3_rows x
    JOIN public.coa_migration_map m ON m.old_code = x.code;

  -- Cash split plan: one sub-account per cash / bank account, in code order.
  DROP TABLE IF EXISTS pg_temp._coa3_cash;
  CREATE TEMP TABLE _coa3_cash ON COMMIT DROP AS
  -- accounts.type: the app writes 'Kassa' or 'Bank' (any case); anything with "bank" in it is a bank,
  -- everything else (Kassa, cash, empty) a cash desk.
  SELECT a.id AS account_id, a.code AS account_code, a.name,
         CASE WHEN lower(COALESCE(a.type, '')) LIKE '%bank%' THEN '223' ELSE '221' END AS parent,
         NULL::text AS code
    FROM public.accounts a;
  FOR r IN SELECT * FROM _coa3_cash ORDER BY parent, account_code, name, account_id LOOP
    v_code := public._coa_next_subaccount_code(r.parent);
    WHILE EXISTS (SELECT 1 FROM _coa3_cash c WHERE c.code = v_code) OR EXISTS (SELECT 1 FROM _coa3_sub s WHERE s.code = v_code) LOOP
      v_code := r.parent || '.' || lpad((substring(v_code FROM '\.([0-9]+)$')::int + 1)::text, 2, '0');
    END LOOP;
    UPDATE _coa3_cash SET code = v_code WHERE account_id = r.account_id;
  END LOOP;

  -- The snapshot: every journal line, the old code and the national code it must end on.
  DROP TABLE IF EXISTS pg_temp._coa3_lines;
  CREATE TEMP TABLE _coa3_lines ON COMMIT DROP AS
  SELECT l.id AS line_id, l.coa_id, c.code AS old_code,
         date_trunc('month', public.journal_entry_date(je))::date AS month,
         COALESCE(l.debit, 0) AS debit, COALESCE(l.credit, 0) AS credit,
         public.is_accounting_period_closed(public.journal_entry_date(je)) AS closed,
         COALESCE(CASE WHEN m.new_code = '221.00' THEN cs.code END, m.new_code, c.code) AS target_code,
         (m.new_code = '221.00' AND cs.code IS NOT NULL) AS cash_split
    FROM public.journal_entry_lines l
    JOIN public.journal_entries je ON je.id = l.journal_entry_id
    JOIN public.chart_of_accounts c ON c.id = l.coa_id
    LEFT JOIN _coa3_plan p ON p.id = c.id
    LEFT JOIN public.coa_migration_map m ON m.old_code = p.old_code
    LEFT JOIN _coa3_cash cs ON cs.account_id = l.account_id;

  INSERT INTO public.coa_migration_balances_before (run_id, month, code, debit, credit)
  SELECT v_run, month, old_code, sum(debit), sum(credit) FROM _coa3_lines GROUP BY month, old_code;

  INSERT INTO public.coa_migration_snapshot (run_id, month, new_code, old_codes, debit_before, credit_before)
  SELECT v_run, month, target_code, array_agg(DISTINCT old_code ORDER BY old_code), sum(debit), sum(credit)
    FROM _coa3_lines GROUP BY month, target_code;

  -- b. Recode in place (the surviving row of each national code keeps its id and its history).
  FOR r IN SELECT p.*, c.code AS cur_code FROM _coa3_plan p JOIN public.chart_of_accounts c ON c.id = p.id
            WHERE p.id = p.survivor_id ORDER BY p.new_code LOOP
    UPDATE public.chart_of_accounts c
       SET code = r.new_code,
           legacy_code = r.old_code,
           name = COALESCE(s.az, r.new_name_az, c.name),
           name_i18n = CASE WHEN s.code IS NOT NULL THEN jsonb_build_object('az', s.az, 'en', s.en, 'ru', s.ru)
                            ELSE c.name_i18n || jsonb_build_object('az', COALESCE(r.new_name_az, c.name)) END,
           is_group = false,
           is_active = true
      FROM (SELECT NULL::int AS dummy) d
      LEFT JOIN _coa3_sub s ON s.code = r.new_code
     WHERE c.id = r.id;
    INSERT INTO public.coa_migration_log (run_id, step, from_coa_id, to_coa_id, from_code, to_code, created_by)
    VALUES (v_run, 'recode', r.id, r.id, r.old_code, r.new_code, auth.uid());
  END LOOP;

  -- c. The AZ-NAS groups and parents (as group accounts), then their parent links.
  INSERT INTO public.chart_of_accounts (code, name, account_type, is_group, normal_side, statement, name_i18n, is_active)
  SELECT t.code, t.name_i18n ->> 'az', t.account_type, true, t.normal_side, t.statement, t.name_i18n, true
    FROM public.coa_template_accounts t
   WHERE t.template_code = 'AZ-NAS'
  ON CONFLICT (code) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.coa_migration_log (run_id, step, line_count, detail, created_by)
  VALUES (v_run, 'groups', 0, jsonb_build_object('created', v_n), auth.uid());

  UPDATE public.chart_of_accounts c
     SET parent_id = p.id
    FROM public.coa_template_accounts t
    JOIN public.chart_of_accounts p ON p.code = t.parent_code
   WHERE t.template_code = 'AZ-NAS' AND c.code = t.code AND c.parent_id IS DISTINCT FROM p.id;

  -- The defined sub-accounts that no old account became (the new, empty ones).
  INSERT INTO public.chart_of_accounts (code, name, name_i18n, account_type, is_group, is_active)
  SELECT s.code, s.az, jsonb_build_object('az', s.az, 'en', s.en, 'ru', s.ru), t.account_type, false, true
    FROM _coa3_sub s
    JOIN public.coa_template_accounts t ON t.template_code = 'AZ-NAS' AND t.code = left(s.code, 3)
   WHERE NOT EXISTS (SELECT 1 FROM public.chart_of_accounts c WHERE c.code = s.code);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.coa_migration_log (run_id, step, detail, created_by)
  VALUES (v_run, 'new_accounts', jsonb_build_object('created', v_n), auth.uid());

  -- Cash split: the sub-accounts, and each cash / bank account points at its own.
  INSERT INTO public.chart_of_accounts (code, name, name_i18n, account_type, is_group, is_active, is_system)
  SELECT cs.code, cs.name, jsonb_build_object('az', cs.name, 'en', cs.name, 'ru', cs.name), 'asset', false, true, true
    FROM _coa3_cash cs;
  UPDATE public.accounts a
     SET coa_id = c.id
    FROM _coa3_cash cs
    JOIN public.chart_of_accounts c ON c.code = cs.code
   WHERE a.id = cs.account_id;
  INSERT INTO public.coa_migration_log (run_id, step, to_coa_id, to_code, detail, created_by)
  SELECT v_run, 'cash_account', c.id, cs.code, jsonb_build_object('account_id', cs.account_id, 'name', cs.name), auth.uid()
    FROM _coa3_cash cs JOIN public.chart_of_accounts c ON c.code = cs.code;

  -- Every national posting account takes its parent, type, side and statement from its 3-digit group.
  UPDATE public.chart_of_accounts c
     SET parent_id = g.id,
         account_type = g.account_type,
         normal_side = g.normal_side,
         statement = g.statement
    FROM public.chart_of_accounts g
   WHERE c.code ~ '^[0-9]{3}\.[0-9]+$'
     AND g.code = left(c.code, 3)
     AND (c.parent_id IS DISTINCT FROM g.id OR c.account_type IS DISTINCT FROM g.account_type
          OR c.normal_side IS DISTINCT FROM g.normal_side OR c.statement IS DISTINCT FROM g.statement);

  -- d. Merges and the cash split: every line whose planned account is another row moves there.
  DROP TABLE IF EXISTS pg_temp._coa3_moves;
  CREATE TEMP TABLE _coa3_moves ON COMMIT DROP AS
  SELECT l.line_id, l.coa_id AS from_id, c.id AS to_id, l.closed,
         CASE WHEN l.cash_split THEN 'cash_split' ELSE 'merge' END AS step
    FROM _coa3_lines l
    JOIN public.chart_of_accounts c ON c.code = l.target_code
   WHERE c.id <> l.coa_id;

  SELECT string_agg(DISTINCT l.target_code, ', ') INTO v_bad
    FROM _coa3_lines l WHERE NOT EXISTS (SELECT 1 FROM public.chart_of_accounts c WHERE c.code = l.target_code);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COA-3: planned account(s) % do not exist', v_bad;
  END IF;

  INSERT INTO public.coa_migration_log (run_id, step, from_coa_id, to_coa_id, from_code, to_code, line_count, closed_period_lines, created_by)
  SELECT v_run, m.step, m.from_id, m.to_id, f.code, t.code, count(*), count(*) FILTER (WHERE m.closed), auth.uid()
    FROM _coa3_moves m
    JOIN public.chart_of_accounts f ON f.id = m.from_id
    JOIN public.chart_of_accounts t ON t.id = m.to_id
   GROUP BY m.step, m.from_id, m.to_id, f.code, t.code;

  INSERT INTO public.coa_migration_line_moves (run_id, line_id, from_coa_id, to_coa_id, step)
  SELECT v_run, line_id, from_id, to_id, step FROM _coa3_moves;

  UPDATE public.journal_entry_lines l SET coa_id = m.to_id FROM _coa3_moves m WHERE l.id = m.line_id;

  INSERT INTO public.coa_migration_log (run_id, step, line_count, closed_period_lines, detail, created_by)
  SELECT v_run, 'period_lock', count(*), count(*) FILTER (WHERE closed),
         jsonb_build_object('flag', 'erp.coa_migration=on',
                            'note', 'lines in closed periods changed account only (amounts, dates and documents unchanged)'),
         auth.uid()
    FROM _coa3_moves;

  -- Merged rows are empty now: switched off, never deleted. Roles on them follow the survivor.
  UPDATE public.gl_account_roles g
     SET coa_id = p.survivor_id
    FROM _coa3_plan p
   WHERE g.coa_id = p.id AND p.id <> p.survivor_id;

  FOR r IN SELECT p.* FROM _coa3_plan p WHERE p.id <> p.survivor_id ORDER BY p.old_code LOOP
    IF EXISTS (SELECT 1 FROM public.journal_entry_lines l WHERE l.coa_id = r.id) THEN
      RAISE EXCEPTION 'COA-3: account % still has lines after the merge', r.old_code;
    END IF;
    UPDATE public.chart_of_accounts SET is_active = false WHERE id = r.id;
    INSERT INTO public.coa_migration_log (run_id, step, from_coa_id, to_coa_id, from_code, to_code, created_by)
    VALUES (v_run, 'deactivate', r.id, r.survivor_id, r.old_code, r.new_code, auth.uid());
  END LOOP;

  -- e. New roles for later work (payroll, VAT, dividends, advances, year-end close).
  INSERT INTO public.gl_account_roles (role_key, coa_id, description)
  SELECT s.role_key, c.id, s.description
    FROM (VALUES
      ('vat_output',           '521.01', 'Output VAT payable'),
      ('pit_payable',          '521.02', 'Personal income tax withheld from salaries'),
      ('dsmf_payable',         '522.01', 'Social insurance (DSMF) payable'),
      ('unemployment_payable', '522.02', 'Unemployment insurance payable'),
      ('medical_payable',      '522.03', 'Compulsory medical insurance payable'),
      ('payroll_payable',      '533.01', 'Salaries payable to employees'),
      ('dividends_payable',    '534.01', 'Dividends payable to the founder'),
      ('dividends_declared',   '344.01', 'Declared dividends (equity)'),
      ('retained_earnings',    '341.01', 'Net profit of the reporting period (year-end close target)'),
      ('advances_given',       '243.01', 'Advances paid to suppliers'),
      ('advances_received',    '543.01', 'Advances received from customers'),
      ('cash_in_transit',      '222.01', 'Money transfers in transit'),
      ('loan_to_owner',        '233.01', 'Loans given to the founder'),
      ('sales_returns',        '602.01', 'Sales returns and allowances')
    ) AS s(role_key, code, description)
    JOIN public.chart_of_accounts c ON c.code = s.code
  ON CONFLICT (role_key) DO NOTHING;

  UPDATE public.chart_of_accounts c SET is_system = true
   WHERE NOT c.is_system AND EXISTS (SELECT 1 FROM public.gl_account_roles g WHERE g.coa_id = c.id);

  -- Normalise the type: income -> revenue (the CHECK still accepts both for one release).
  UPDATE public.chart_of_accounts SET account_type = 'revenue' WHERE account_type = 'income';

  -- Guard rules A9 / A10 were seeded with old codes in their params (cash_codes, receivable_code,
  -- payable_code), which win over the role defaults. Drop those keys so the checks read the roles.
  IF to_regclass('public.guard_rules') IS NOT NULL THEN
    INSERT INTO public.coa_migration_undo (run_id, kind, key, before)
    SELECT v_run, 'guard_rule', gr.code, jsonb_build_object('params', gr.params)
      FROM public.guard_rules gr
     WHERE gr.params ?| ARRAY['cash_codes', 'receivable_code', 'payable_code'];
    UPDATE public.guard_rules gr
       SET params = gr.params
             - CASE WHEN gr.params -> 'cash_codes' IS NOT NULL
                     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(gr.params -> 'cash_codes') x WHERE x !~ '^[0-9]{4}$')
                    THEN 'cash_codes' ELSE '' END
             - CASE WHEN gr.params ->> 'receivable_code' ~ '^[0-9]{4}$' THEN 'receivable_code' ELSE '' END
             - CASE WHEN gr.params ->> 'payable_code' ~ '^[0-9]{4}$' THEN 'payable_code' ELSE '' END
     WHERE gr.params ?| ARRAY['cash_codes', 'receivable_code', 'payable_code'];
  END IF;

  UPDATE public.coa_migration_map SET applied_at = now(), applied_by = auth.uid() WHERE applied_at IS NULL;

  -- f. After: the same lines by their account now, against the snapshot.
  INSERT INTO public.coa_migration_snapshot (run_id, month, new_code, debit_after, credit_after)
  SELECT v_run, l.month, c.code, sum(COALESCE(j.debit, 0)), sum(COALESCE(j.credit, 0))
    FROM _coa3_lines l
    JOIN public.journal_entry_lines j ON j.id = l.line_id
    JOIN public.chart_of_accounts c ON c.id = j.coa_id
   GROUP BY l.month, c.code
  ON CONFLICT (run_id, month, new_code) DO UPDATE
    SET debit_after = EXCLUDED.debit_after, credit_after = EXCLUDED.credit_after;

  SELECT string_agg(format('%s %s: before %s/%s, after %s/%s', to_char(month, 'YYYY-MM'), new_code,
                           debit_before, credit_before, debit_after, credit_after), '; ')
    INTO v_bad
    FROM public.coa_migration_snapshot WHERE run_id = v_run AND diff > 0.005;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COA-3: the trial balance changed (debit/credit): %', v_bad;
  END IF;

  SELECT count(*) INTO v_n
    FROM _coa3_lines l
    JOIN public.journal_entry_lines j ON j.id = l.line_id
    JOIN public.chart_of_accounts c ON c.id = j.coa_id
   WHERE c.code <> l.target_code OR c.is_group;
  IF v_n > 0 OR (SELECT count(*) FROM _coa3_lines) <> (SELECT count(*) FROM public.journal_entry_lines) THEN
    RAISE EXCEPTION 'COA-3: % journal line(s) are not on their planned account', v_n;
  END IF;

  SELECT string_agg(code, ', ') INTO v_bad
    FROM public.chart_of_accounts WHERE COALESCE(is_active, true) AND NOT is_group AND code ~ '^[0-9]{4}$';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COA-3: active posting accounts still on old codes: %', v_bad;
  END IF;

  SELECT string_agg(g.role_key || '=' || c.code, ', ') INTO v_bad
    FROM public.gl_account_roles g JOIN public.chart_of_accounts c ON c.id = g.coa_id
   WHERE c.code !~ '^[0-9]{3}\.' OR c.is_group OR NOT COALESCE(c.is_active, true);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COA-3: roles not on a national posting account: %', v_bad;
  END IF;

  UPDATE public.coa_migration_runs SET completed_at = now() WHERE id = v_run;
  RETURN v_run;
END;
$fn$;
REVOKE ALL ON FUNCTION public._coa_national_apply() FROM PUBLIC, anon, authenticated;

-- 4. Remap (how a mapping line is changed later) --------------------------------------------------

CREATE OR REPLACE FUNCTION public.coa_remap_account(p_from uuid, p_to uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from public.chart_of_accounts%ROWTYPE;
  v_to public.chart_of_accounts%ROWTYPE;
  v_closed text;
  v_log bigint;
  v_lines int;
  v_accounts int;
  v_roles int;
BEGIN
  IF NOT public.user_is_admin() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Yalnız administrator hesabı dəyişə bilər.';
  END IF;
  IF NULLIF(trim(COALESCE(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Səbəb yazılmalıdır.';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from = p_to THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'İki fərqli hesab seçin.';
  END IF;

  SELECT * INTO v_from FROM public.chart_of_accounts WHERE id = p_from FOR UPDATE;
  SELECT * INTO v_to FROM public.chart_of_accounts WHERE id = p_to FOR UPDATE;
  IF v_from.id IS NULL OR v_to.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Hesab tapılmadı.';
  END IF;
  IF v_to.is_group OR NOT COALESCE(v_to.is_active, true) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Hədəf hesab aktiv alt hesab olmalıdır (qrup deyil).';
  END IF;

  -- Period lock: a closed month keeps its lines where they are; open the period first.
  SELECT string_agg(DISTINCT to_char(public.journal_entry_date(je), 'YYYY-MM'), ', ')
    INTO v_closed
    FROM public.journal_entry_lines l
    JOIN public.journal_entries je ON je.id = l.journal_entry_id
   WHERE l.coa_id = p_from AND public.is_accounting_period_closed(public.journal_entry_date(je));
  IF v_closed IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('Hesabın bağlı dövrlərdə yazılışları var (%s). Əvvəlcə dövrü açın.', v_closed);
  END IF;

  INSERT INTO public.coa_migration_log (step, from_coa_id, to_coa_id, from_code, to_code, detail, created_by)
  VALUES ('remap', p_from, p_to, v_from.code, v_to.code, jsonb_build_object('reason', p_reason), auth.uid())
  RETURNING id INTO v_log;

  INSERT INTO public.coa_migration_line_moves (log_id, line_id, from_coa_id, to_coa_id, step)
  SELECT v_log, l.id, p_from, p_to, 'remap' FROM public.journal_entry_lines l WHERE l.coa_id = p_from;
  UPDATE public.journal_entry_lines SET coa_id = p_to WHERE coa_id = p_from;
  GET DIAGNOSTICS v_lines = ROW_COUNT;
  UPDATE public.accounts SET coa_id = p_to WHERE coa_id = p_from;
  GET DIAGNOSTICS v_accounts = ROW_COUNT;
  UPDATE public.gl_account_roles SET coa_id = p_to WHERE coa_id = p_from;
  GET DIAGNOSTICS v_roles = ROW_COUNT;
  UPDATE public.coa_migration_map
     SET new_code = v_to.code,
         reason = concat_ws('; ', reason, format('remapped %s -> %s on %s: %s', v_from.code, v_to.code, current_date, p_reason)),
         applied_at = now(), applied_by = auth.uid()
   WHERE new_code = v_from.code;
  UPDATE public.coa_migration_log SET line_count = v_lines, detail = detail || jsonb_build_object('accounts', v_accounts, 'roles', v_roles)
   WHERE id = v_log;

  INSERT INTO public.audit_logs (user_id, action, module, table_name, record_id, old_values_json, new_values_json)
  VALUES (auth.uid(), 'UPDATE', 'FINANCE', 'chart_of_accounts', p_from,
          jsonb_build_object('code', v_from.code, 'name', v_from.name),
          jsonb_build_object('operation', 'coa_remap_account', 'to_id', p_to, 'to_code', v_to.code, 'lines', v_lines, 'accounts', v_accounts, 'roles', v_roles, 'reason', p_reason));

  RETURN jsonb_build_object('lines', v_lines, 'accounts', v_accounts, 'roles', v_roles, 'from', v_from.code, 'to', v_to.code);
END;
$$;
REVOKE ALL ON FUNCTION public.coa_remap_account(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coa_remap_account(uuid, uuid, text) TO authenticated, service_role;

-- 5. Cash routing after the move ------------------------------------------------------------------

-- A new cash / bank account gets its own sub-account under 221 (Kassa) or 223 (Bank).
CREATE OR REPLACE FUNCTION public._accounts_national_subaccount()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_parent text;
  v_code text;
  v_id uuid;
BEGIN
  IF NOT public.coa_national_active() THEN
    RETURN NEW;
  END IF;
  -- An account linked to its own ledger account keeps it; none, or the shared cash account, gets one.
  IF NEW.coa_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.gl_account_roles g WHERE g.coa_id = NEW.coa_id AND g.role_key IN ('cash', 'cash_legacy')) THEN
    RETURN NEW;
  END IF;
  v_parent := CASE WHEN lower(COALESCE(NEW.type, '')) LIKE '%bank%' THEN '223' ELSE '221' END;
  v_code := public._coa_next_subaccount_code(v_parent);
  INSERT INTO public.chart_of_accounts (code, name, name_i18n, account_type, is_group, is_active, is_system, parent_id, normal_side, statement)
  SELECT v_code, NEW.name, jsonb_build_object('az', NEW.name, 'en', NEW.name, 'ru', NEW.name), g.account_type, false, true, true, g.id, g.normal_side, g.statement
    FROM public.chart_of_accounts g WHERE g.code = v_parent
  RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN
    NEW.coa_id := v_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public._accounts_national_subaccount() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_accounts_national_subaccount ON public.accounts;
CREATE TRIGGER trg_accounts_national_subaccount
  BEFORE INSERT ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public._accounts_national_subaccount();

-- A cash line for an account with its own sub-account lands there, whichever path posted it
-- (several posting functions still ask for the shared cash role).
CREATE OR REPLACE FUNCTION public._jel_cash_subaccount()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub uuid;
BEGIN
  IF NEW.account_id IS NULL OR NOT public.coa_national_active() THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.gl_account_roles g WHERE g.coa_id = NEW.coa_id AND g.role_key IN ('cash', 'cash_legacy')) THEN
    RETURN NEW;
  END IF;
  SELECT a.coa_id INTO v_sub
    FROM public.accounts a
    JOIN public.chart_of_accounts c ON c.id = a.coa_id
   WHERE a.id = NEW.account_id AND COALESCE(c.is_active, true) AND NOT c.is_group;
  IF v_sub IS NOT NULL THEN
    NEW.coa_id := v_sub;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public._jel_cash_subaccount() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_jel_cash_subaccount ON public.journal_entry_lines;
CREATE TRIGGER trg_jel_cash_subaccount
  BEFORE INSERT ON public.journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION public._jel_cash_subaccount();

-- 6. Reports: national structure -----------------------------------------------------------------

-- Section (first digit) and group (first two digits) of a national code; NULL for an old code.
CREATE OR REPLACE FUNCTION public.coa_section(p_code text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN p_code ~ '^[0-9]{3}\.' THEN left(p_code, 1) END;
$$;

CREATE OR REPLACE FUNCTION public.coa_group_code(p_code text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN p_code ~ '^[0-9]{3}\.' THEN left(p_code, 2) END;
$$;

-- Where an account sits in the statements. National codes by section (1-2 assets, 3 equity,
-- 4-5 liabilities, 6 revenue, 7 and 9 expenses); an old code by its account_type, as before.
CREATE OR REPLACE FUNCTION public.coa_statement_class(p_code text, p_account_type text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_code ~ '^[0-9]{3}\.' THEN
      CASE left(p_code, 1)
        WHEN '1' THEN 'asset' WHEN '2' THEN 'asset'
        WHEN '3' THEN 'equity'
        WHEN '4' THEN 'liability' WHEN '5' THEN 'liability'
        WHEN '6' THEN 'revenue'
        WHEN '7' THEN 'expense' WHEN '9' THEN 'expense'
      END
    WHEN p_account_type IN ('revenue', 'income') THEN 'revenue'
    WHEN p_account_type IN ('asset', 'liability', 'equity', 'expense') THEN p_account_type
  END;
$$;

REVOKE ALL ON FUNCTION public.coa_section(text), public.coa_group_code(text), public.coa_statement_class(text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.coa_section(text), public.coa_group_code(text), public.coa_statement_class(text, text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_gl_trial_balance(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $function$
  WITH movements AS (
    SELECT
      coa.id AS account_id,
      coa.code,
      coa.name,
      coa.account_type,
      coa.legacy_code,
      COALESCE(SUM(CASE WHEN public.journal_entry_date(je) < p_start_date THEN jel.debit ELSE 0 END), 0) AS open_debit_raw,
      COALESCE(SUM(CASE WHEN public.journal_entry_date(je) < p_start_date THEN jel.credit ELSE 0 END), 0) AS open_credit_raw,
      COALESCE(SUM(CASE WHEN public.journal_entry_date(je) BETWEEN p_start_date AND p_end_date THEN jel.debit ELSE 0 END), 0) AS period_debit,
      COALESCE(SUM(CASE WHEN public.journal_entry_date(je) BETWEEN p_start_date AND p_end_date THEN jel.credit ELSE 0 END), 0) AS period_credit
    FROM public.chart_of_accounts coa
    LEFT JOIN public.journal_entry_lines jel ON jel.coa_id = coa.id
    LEFT JOIN public.journal_entries je ON je.id = jel.journal_entry_id
    WHERE coa.is_active = true AND NOT coa.is_group
    GROUP BY coa.id, coa.code, coa.name, coa.account_type, coa.legacy_code
  ),
  computed AS (
    SELECT
      account_id, code, name, account_type, legacy_code, period_debit, period_credit,
      (open_debit_raw - open_credit_raw) AS open_net,
      (open_debit_raw + period_debit) - (open_credit_raw + period_credit) AS closing_net
    FROM movements
  ),
  final_rows AS (
    SELECT
      account_id, code, name, account_type, legacy_code,
      public.coa_section(code) AS section,
      public.coa_group_code(code) AS group_code,
      ROUND(GREATEST(open_net, 0), 2)      AS initial_debit,
      ROUND(GREATEST(-open_net, 0), 2)     AS initial_credit,
      ROUND(period_debit, 2)               AS period_debit,
      ROUND(period_credit, 2)              AS period_credit,
      ROUND(GREATEST(closing_net, 0), 2)   AS closing_debit,
      ROUND(GREATEST(-closing_net, 0), 2)  AS closing_credit
    FROM computed
  )
  SELECT jsonb_build_object(
    'start_date', p_start_date,
    'end_date', p_end_date,
    'rows', COALESCE((SELECT jsonb_agg(row_to_json(r)::jsonb ORDER BY r.code) FROM final_rows r), '[]'::jsonb),
    -- Names of the national sections and groups the rows fall in (for the subtotal lines).
    'groups', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('code', g.code, 'name', g.name, 'name_i18n', g.name_i18n) ORDER BY g.code)
        FROM public.chart_of_accounts g
       WHERE g.is_group AND g.code ~ '^[0-9]{1,2}$'
         AND EXISTS (SELECT 1 FROM final_rows r WHERE r.section = g.code OR r.group_code = g.code)
    ), '[]'::jsonb),
    'totals', (
      SELECT jsonb_build_object(
        'initial_debit', ROUND(COALESCE(SUM(initial_debit), 0), 2),
        'initial_credit', ROUND(COALESCE(SUM(initial_credit), 0), 2),
        'period_debit', ROUND(COALESCE(SUM(period_debit), 0), 2),
        'period_credit', ROUND(COALESCE(SUM(period_credit), 0), 2),
        'closing_debit', ROUND(COALESCE(SUM(closing_debit), 0), 2),
        'closing_credit', ROUND(COALESCE(SUM(closing_credit), 0), 2)
      )
      FROM final_rows
    )
  );
$function$;

CREATE OR REPLACE FUNCTION public.get_gl_pl_summary(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $function$
  WITH lines AS (
    SELECT
      public.coa_statement_class(coa.code, coa.account_type) AS class,
      (coa.code IN ((SELECT public.gl_account_code_for_role('cogs')), (SELECT public.gl_account_code_for_role('cogs_legacy')))
         OR COALESCE(public.coa_group_code(coa.code) = '70', false)) AS is_cogs,
      jel.debit,
      jel.credit
    FROM public.journal_entry_lines jel
    INNER JOIN public.journal_entries je ON je.id = jel.journal_entry_id
    INNER JOIN public.chart_of_accounts coa ON coa.id = jel.coa_id
    WHERE public.journal_entry_date(je) BETWEEN p_start_date AND p_end_date
  )
  SELECT jsonb_build_object(
    'total_revenue', COALESCE(SUM(CASE WHEN class = 'revenue' THEN credit - debit ELSE 0 END), 0),
    'total_cogs', COALESCE(SUM(CASE WHEN is_cogs THEN debit - credit ELSE 0 END), 0),
    'total_expenses', COALESCE(SUM(CASE WHEN class = 'expense' AND NOT is_cogs THEN debit - credit ELSE 0 END), 0)
  )
  FROM lines;
$function$;

CREATE OR REPLACE FUNCTION public.get_gl_balance_sheet(p_as_of_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $function$
DECLARE
  v_rows JSONB;
  v_assets JSONB;
  v_liabilities JSONB;
  v_equity_accounts JSONB;
  v_total_assets NUMERIC := 0;
  v_total_liabilities NUMERIC := 0;
  v_total_equity_accounts NUMERIC := 0;
  v_net_income NUMERIC := 0;
  v_pl JSONB;
BEGIN
  -- One pass: balance per account with its statement class (assets debit - credit, the rest credit - debit).
  WITH balances AS (
    SELECT coa.code, coa.name, coa.legacy_code,
           public.coa_statement_class(coa.code, coa.account_type) AS class,
           COALESCE(SUM(jel.debit - jel.credit), 0) AS net
      FROM public.journal_entry_lines jel
      INNER JOIN public.journal_entries je ON je.id = jel.journal_entry_id
      INNER JOIN public.chart_of_accounts coa ON coa.id = jel.coa_id
     WHERE public.journal_entry_date(je) <= p_as_of_date
     GROUP BY coa.id, coa.code, coa.name, coa.legacy_code, coa.account_type
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'class', class, 'code', code, 'name', name, 'legacy_code', legacy_code,
           'section', public.coa_section(code), 'group_code', public.coa_group_code(code),
           'balance', ROUND(CASE WHEN class = 'asset' THEN net ELSE -net END, 2)) ORDER BY code), '[]'::jsonb)
    INTO v_rows
    FROM balances
   WHERE class IN ('asset', 'liability', 'equity') AND ABS(net) > 0.0001;

  SELECT COALESCE(jsonb_agg(e - 'class'), '[]'::jsonb) INTO v_assets FROM jsonb_array_elements(v_rows) e WHERE e->>'class' = 'asset';
  SELECT COALESCE(jsonb_agg(e - 'class'), '[]'::jsonb) INTO v_liabilities FROM jsonb_array_elements(v_rows) e WHERE e->>'class' = 'liability';
  SELECT COALESCE(jsonb_agg(e - 'class'), '[]'::jsonb) INTO v_equity_accounts FROM jsonb_array_elements(v_rows) e WHERE e->>'class' = 'equity';

  SELECT COALESCE(SUM((elem->>'balance')::numeric), 0) INTO v_total_assets FROM jsonb_array_elements(v_assets) elem;
  SELECT COALESCE(SUM((elem->>'balance')::numeric), 0) INTO v_total_liabilities FROM jsonb_array_elements(v_liabilities) elem;
  SELECT COALESCE(SUM((elem->>'balance')::numeric), 0) INTO v_total_equity_accounts FROM jsonb_array_elements(v_equity_accounts) elem;

  v_pl := public.get_gl_pl_summary(date_trunc('year', p_as_of_date)::date, p_as_of_date);
  v_net_income :=
    COALESCE((v_pl->>'total_revenue')::numeric, 0)
    - COALESCE((v_pl->>'total_cogs')::numeric, 0)
    - COALESCE((v_pl->>'total_expenses')::numeric, 0);

  RETURN jsonb_build_object(
    'as_of_date', p_as_of_date,
    'assets', v_assets,
    'liabilities', v_liabilities,
    'equity_accounts', v_equity_accounts,
    'total_assets', ROUND(v_total_assets, 2),
    'total_liabilities', ROUND(v_total_liabilities, 2),
    'total_equity_accounts', ROUND(v_total_equity_accounts, 2),
    'net_income_ytd', ROUND(v_net_income, 2),
    'total_equity', ROUND(v_total_equity_accounts + v_net_income, 2)
  );
END;
$function$;

-- 6b. Partner ledger view ---------------------------------------------------------------------
-- COA-2 moved every function off literal account codes, but this view (LED-2, 20261112100000_gl_partner_tags.sql)
-- still picked import journal lines by code ('1200', '2100'). After the recode those codes are gone and import
-- movements would drop out of the partner ledger. Same view, with the codes read from the roles. Its grants and
-- security_invoker option are kept by CREATE OR REPLACE.
CREATE OR REPLACE VIEW public.partner_ledger_movements
WITH (security_invoker = true)
AS
WITH
sale_docs AS (
  SELECT s.*, COALESCE(s.partner_id, public._partner_ledger_partner(s.customer_id, NULL)) AS ledger_partner
  FROM public.sales s
),
purchase_docs AS (
  SELECT p.*, COALESCE(p.partner_id, public._partner_ledger_partner(NULL, p.supplier_id)) AS ledger_partner
  FROM public.purchases p
),
-- Cash rows paid against an invoice or a production order (flows 7, 8, 22). post_cash_transaction
-- and _post_payment_lines link them with source_type / source_id; older rows may carry
-- reference_type / reference_id instead. Extra costs paid with an invoice ("Əlavə Xərc…") go to
-- third parties, not to the partner, and are left out.
invoice_cash_base AS (
  SELECT t.id, t.type, t.amount, COALESCE(t.transaction_date, t.created_at) AS moved_at, t.created_at, t.notes,
         CASE WHEN t.reference_type IN ('sale', 'purchase') THEN t.reference_type ELSE t.source_type END AS doc_kind,
         CASE WHEN t.reference_type IN ('sale', 'purchase') THEN t.reference_id ELSE t.source_id END AS doc_id
  FROM public.transactions t
  WHERE COALESCE(t.reference_type, '') <> 'storno'
    AND ((t.reference_type IN ('sale', 'purchase') AND t.reference_id IS NOT NULL)
      OR (t.source_type IN ('sale', 'purchase', 'production') AND t.source_id IS NOT NULL))
    AND COALESCE(t.category, '') NOT LIKE 'Əlavə Xərc%'
    AND COALESCE(t.amount, 0) > 0
),
-- ... and their storno rows (flow 9): the reversal of a payment, dated its own day.
invoice_cash AS (
  SELECT b.*, 'payment'::text AS kind FROM invoice_cash_base b
  UNION ALL
  SELECT r.id, r.type, r.amount, COALESCE(r.transaction_date, r.created_at), r.created_at, r.notes,
         b.doc_kind, b.doc_id, 'storno'
  FROM public.transactions r
  JOIN invoice_cash_base b ON b.id = r.reference_id
  WHERE r.reference_type = 'storno'
),
-- Import journal lines with a partner (flows 11-16). A reversal belongs to the entry it reverses.
import_lines AS (
  SELECT l.id, l.partner_id, l.debit, l.credit, l.line_memo,
         e.id AS entry_id, COALESCE(e.reversal_of, e.id) AS source_entry, e.entry_date, e.document_type,
         e.document_id, e.created_by, COALESCE(e.posted_at, e.date) AS posted_at, e.reversal_of
  FROM public.journal_entry_lines l
  JOIN public.journal_entries e ON e.id = l.journal_entry_id
  JOIN public.chart_of_accounts a ON a.id = l.coa_id
  WHERE e.document_type LIKE 'import%'
    AND a.code IN ((SELECT public.gl_account_code_for_role('ar_customers')), (SELECT public.gl_account_code_for_role('ap_suppliers')))  -- COA-3: was ('1200', '2100')
    AND l.partner_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.partners pa WHERE pa.id = l.partner_id)
)
-- 1. Customer opening balance. Opening balances are what was owed before the ERP: dated
-- 1900-01-01 so they come before every movement and are in every as-of balance.
SELECT
  public._partner_ledger_partner(c.id, NULL) AS partner_id,
  DATE '1900-01-01' AS entry_date,
  'opening_customer'::text AS source_type,
  c.id AS source_id,
  NULL::text AS doc_no,
  'Müştəri ilkin qalığı'::text AS description,
  round(GREATEST(c.opening_balance, 0), 2) AS debit,
  round(GREATEST(-c.opening_balance, 0), 2) AS credit,
  'AZN'::text AS currency_code,
  round(c.opening_balance, 2) AS amount_fc,
  1::numeric AS rate,
  NULL::date AS due_date,
  NULL::uuid AS created_by,
  c.created_at AS created_at,
  'receivable'::text AS side
FROM public.customers c
WHERE COALESCE(c.opening_balance, 0) <> 0
  AND public._partner_ledger_partner(c.id, NULL) IS NOT NULL

UNION ALL
-- 2. Supplier opening balance (positive = we owe them).
SELECT
  public._partner_ledger_partner(NULL, su.id),
  DATE '1900-01-01',
  'opening_supplier',
  su.id,
  NULL,
  'Təchizatçı ilkin qalığı',
  round(GREATEST(-su.opening_balance, 0), 2),
  round(GREATEST(su.opening_balance, 0), 2),
  'AZN',
  round(-su.opening_balance, 2),
  1,
  NULL,
  NULL,
  su.created_at,
  'payable'
FROM public.suppliers su
WHERE COALESCE(su.opening_balance, 0) <> 0
  AND public._partner_ledger_partner(NULL, su.id) IS NOT NULL

UNION ALL
-- 3. Posted sales invoices (AZN total; the header currency is informational).
SELECT
  s.ledger_partner,
  COALESCE(s.doc_date, public._partner_ledger_day(s.created_at)),
  'sale',
  s.id,
  COALESCE(NULLIF(btrim(s.doc_no), ''), NULLIF(btrim(s.invoice_number), ''), left(s.id::text, 8)),
  'Satış fakturası',
  round(COALESCE(s.total_amount, 0), 2),
  0,
  CASE WHEN upper(COALESCE(NULLIF(btrim(s.currency), ''), 'AZN')) <> 'AZN' AND COALESCE(s.exchange_rate, 0) > 0
       THEN upper(btrim(s.currency)) ELSE 'AZN' END,
  CASE WHEN upper(COALESCE(NULLIF(btrim(s.currency), ''), 'AZN')) <> 'AZN' AND COALESCE(s.exchange_rate, 0) > 0
       THEN round(COALESCE(s.total_amount, 0) / s.exchange_rate, 2) ELSE round(COALESCE(s.total_amount, 0), 2) END,
  CASE WHEN upper(COALESCE(NULLIF(btrim(s.currency), ''), 'AZN')) <> 'AZN' AND COALESCE(s.exchange_rate, 0) > 0
       THEN s.exchange_rate ELSE 1 END,
  s.due_date,
  s.created_by,
  s.created_at,
  'receivable'
FROM sale_docs s
WHERE s.ledger_partner IS NOT NULL
  AND (public._partner_ledger_doc_live(s.status)
       -- LED-2: a production delivery's invoice is booked (revenue, stock, advance) although
       -- process_production_delivery_event saves it with the column default 'draft'.
       OR (s.production_order_id IS NOT NULL AND lower(btrim(COALESCE(s.status, ''))) = 'draft'))
  AND COALESCE(s.total_amount, 0) <> 0

UNION ALL
-- 4. Posted purchase invoices.
SELECT
  p.ledger_partner,
  COALESCE(p.doc_date, public._partner_ledger_day(p.created_at)),
  'purchase',
  p.id,
  COALESCE(NULLIF(btrim(p.invoice_number), ''), left(p.id::text, 8)),
  'Alış fakturası',
  0,
  round(COALESCE(p.total_amount, 0), 2),
  'AZN',
  round(COALESCE(p.total_amount, 0), 2),
  1,
  p.due_date,
  p.created_by,
  p.created_at,
  'payable'
FROM purchase_docs p
WHERE p.ledger_partner IS NOT NULL
  AND public._partner_ledger_doc_live(p.status)
  AND COALESCE(p.total_amount, 0) <> 0

UNION ALL
-- 5-9, 22. Invoice and production-order payments and their reversals. Money in reduces
-- what the partner owes (credit), money out increases it (debit). Cash counts even on a
-- draft or cancelled invoice: the money moved (a refund comes as its storno row).
SELECT
  COALESCE(sd.ledger_partner, pd.ledger_partner, po.partner_id),
  public._partner_ledger_day(ic.moved_at),
  CASE WHEN ic.kind = 'storno' THEN ic.doc_kind || '_payment_reversal' ELSE ic.doc_kind || '_payment' END,
  ic.id,
  COALESCE(NULLIF(btrim(sd.doc_no), ''), NULLIF(btrim(sd.invoice_number), ''), NULLIF(btrim(pd.invoice_number), ''), po.order_no, left(ic.doc_id::text, 8)),
  COALESCE(NULLIF(btrim(ic.notes), ''), CASE WHEN ic.doc_kind = 'purchase' THEN 'Alış ödənişi' ELSE 'Satış ödənişi' END),
  CASE WHEN ic.type LIKE 'M%daxil' THEN 0 ELSE round(ic.amount, 2) END,
  CASE WHEN ic.type LIKE 'M%daxil' THEN round(ic.amount, 2) ELSE 0 END,
  'AZN',
  round(ic.amount, 2),
  1,
  NULL::date,
  NULL::uuid,
  ic.created_at,
  CASE WHEN ic.doc_kind = 'purchase' THEN 'payable' ELSE 'receivable' END
FROM invoice_cash ic
LEFT JOIN sale_docs sd ON ic.doc_kind = 'sale' AND sd.id = ic.doc_id
LEFT JOIN purchase_docs pd ON ic.doc_kind = 'purchase' AND pd.id = ic.doc_id
LEFT JOIN LATERAL public._partner_ledger_production_order(CASE WHEN ic.doc_kind = 'production' THEN ic.doc_id END) po ON TRUE
WHERE COALESCE(sd.ledger_partner, pd.ledger_partner, po.partner_id) IS NOT NULL
  AND COALESCE(ic.amount, 0) > 0

UNION ALL
-- 10. Partner payments not tied to an invoice. The copies written by import payments and
-- advances (their cash row has an import source) come from the import journal lines
-- below, at the settled amount.
SELECT
  pay.partner_id,
  public._partner_ledger_day(pay.payment_date),
  'partner_payment',
  pay.id,
  NULL,
  COALESCE(NULLIF(btrim(pay.reference_note), ''), CASE WHEN pay.payment_type = 'in' THEN 'Ödəniş qəbul edildi' ELSE 'Ödəniş edildi' END),
  CASE WHEN pay.payment_type = 'out' THEN round(pay.amount, 2) ELSE 0 END,
  CASE WHEN pay.payment_type = 'in' THEN round(pay.amount, 2) ELSE 0 END,
  'AZN',
  round(pay.amount, 2),
  1,
  NULL,
  pay.created_by,
  pay.created_at,
  -- A refund stays on the partner's own side; only a partner who is both goes by direction.
  CASE WHEN pr.is_supplier AND NOT pr.is_customer THEN 'payable'
       WHEN pr.is_customer AND NOT pr.is_supplier THEN 'receivable'
       WHEN pay.payment_type = 'in' THEN 'receivable' ELSE 'payable' END
FROM public.payments pay
LEFT JOIN public.partners pr ON pr.id = pay.partner_id
WHERE NOT EXISTS (
    SELECT 1 FROM public.transactions t
    WHERE t.id = pay.transaction_id AND COALESCE(t.source_type, '') LIKE 'import%'
  )

UNION ALL
-- 11-16. Imports, from their journal lines on 1200 / 2100 (settled amounts and FX
-- corrections are only there). Currency details when the entry belongs to exactly
-- one import payment, prepayment or payable of this partner.
SELECT
  il.partner_id,
  il.entry_date,
  CASE WHEN il.reversal_of IS NOT NULL THEN il.document_type || '_reversal' ELSE il.document_type END,
  il.id,
  sh.number,
  COALESCE(NULLIF(btrim(il.line_memo), ''), 'İdxal'),
  round(il.debit, 2),
  round(il.credit, 2),
  COALESCE(fx.currency_code, 'AZN'),
  COALESCE(fx.amount_fc, round(il.debit + il.credit, 2)),
  COALESCE(fx.rate, 1),
  NULL::date,
  il.created_by,
  il.posted_at,
  'payable'
FROM import_lines il
LEFT JOIN public.import_shipments sh ON sh.id = il.document_id
LEFT JOIN LATERAL (
  -- One row only when exactly one import document matches (else AZN, see the spec).
  SELECT min(x.currency_code) AS currency_code, min(x.amount_fc) AS amount_fc, min(x.rate) AS rate
  FROM (
    SELECT ip.currency_code, ip.amount_fc, ip.payment_rate AS rate
    FROM public.import_payments ip WHERE ip.journal_entry_id = il.source_entry
    UNION ALL
    SELECT pp.currency_code, pp.amount_fc, pp.rate
    FROM public.import_prepayments pp WHERE pp.journal_entry_id = il.source_entry
    UNION ALL
    SELECT py.currency_code, py.amount_fc, py.booking_rate
    FROM public.import_payables py
    WHERE py.journal_entry_id = il.source_entry
      AND public._partner_ledger_partner(NULL, py.partner_id) = il.partner_id
  ) x
  HAVING count(*) = 1
) fx ON TRUE;

-- 7. Apply (one statement: the whole move commits or nothing does) ------------------------------

SELECT public._coa_national_apply();
