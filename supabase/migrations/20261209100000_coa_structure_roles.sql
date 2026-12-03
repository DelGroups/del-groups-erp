-- COA-1: chart of accounts structure, account roles and the Azerbaijan national chart template.
--
-- Foundation only: no posting, report or screen changes. Plan and mapping:
-- docs/generalization/COA-standard-chart-proposal-2026-12-03.md.
--   1. chart_of_accounts gets legacy_code, is_group, normal_side, statement, is_system, sort_order,
--      name_i18n (defaults and a backfill from account_type and the code; no code is renamed or merged).
--   2. gl_account_roles: one row per meaning (role_key -> account). The posting functions still use
--      their fixed codes; COA-2 switches them to gl_account_for_role(role). The seed points every role
--      at exactly the code the current functions post to, so COA-2 changes no journal line.
--   3. gl_account_for_role / gl_account_code_for_role.
--   4. coa_templates + coa_template_accounts with AZ-NAS, the official national chart (Hesablar
--      planı, NAS No.1 appendix 2, MoF order İ-38 of 2006-04-18). Stored only, applied to nothing.
-- Idempotent. Test: supabase/tests/coa_roles.sql.

-- 1. Chart of accounts columns ------------------------------------------------------------------

ALTER TABLE public.chart_of_accounts
  ADD COLUMN IF NOT EXISTS legacy_code text,
  ADD COLUMN IF NOT EXISTS is_group boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS normal_side text,
  ADD COLUMN IF NOT EXISTS statement text,
  ADD COLUMN IF NOT EXISTS is_system boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sort_order int,
  ADD COLUMN IF NOT EXISTS name_i18n jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.chart_of_accounts.legacy_code IS 'Code before the move to the national chart (COA-3); shown next to the new code during the transition.';
COMMENT ON COLUMN public.chart_of_accounts.is_group IS 'Group (header) account: journal lines may post only to accounts where this is false.';
COMMENT ON COLUMN public.chart_of_accounts.normal_side IS 'debit or credit: the side that increases the account.';
COMMENT ON COLUMN public.chart_of_accounts.statement IS 'balance (balance sheet) or pnl (profit and loss).';
COMMENT ON COLUMN public.chart_of_accounts.is_system IS 'A database function or the app uses this account (through a role or a fixed code): it cannot be deleted.';
COMMENT ON COLUMN public.chart_of_accounts.name_i18n IS 'Translated names: {"az": ..., "en": ..., "ru": ...}.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chart_of_accounts_normal_side_check') THEN
    ALTER TABLE public.chart_of_accounts
      ADD CONSTRAINT chart_of_accounts_normal_side_check CHECK (normal_side IN ('debit', 'credit'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chart_of_accounts_statement_check') THEN
    ALTER TABLE public.chart_of_accounts
      ADD CONSTRAINT chart_of_accounts_statement_check CHECK (statement IN ('balance', 'pnl'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS chart_of_accounts_legacy_code_key
  ON public.chart_of_accounts (legacy_code) WHERE legacy_code IS NOT NULL;

-- Backfill only where still empty, so a second run (or a later manual fix) is kept.
UPDATE public.chart_of_accounts c
   SET normal_side = CASE
         WHEN c.account_type IN ('asset', 'expense') THEN 'debit'
         WHEN c.account_type IN ('liability', 'equity', 'revenue', 'income') THEN 'credit'
         WHEN c.account_type = 'contra' THEN (
           SELECT CASE WHEN p.account_type IN ('asset', 'expense') THEN 'credit'
                       WHEN p.account_type IN ('liability', 'equity', 'revenue', 'income') THEN 'debit' END
             FROM public.chart_of_accounts p WHERE p.id = c.parent_id)
       END
 WHERE c.normal_side IS NULL;

-- Current 4-digit scheme: 1xxx-3xxx balance sheet, 4xxx-6xxx profit and loss.
UPDATE public.chart_of_accounts
   SET statement = CASE WHEN left(code, 1) IN ('1', '2', '3') THEN 'balance'
                        WHEN left(code, 1) IN ('4', '5', '6') THEN 'pnl' END
 WHERE statement IS NULL AND code ~ '^[0-9]{4}$';

UPDATE public.chart_of_accounts
   SET name_i18n = jsonb_build_object('az', name)
 WHERE name_i18n = '{}'::jsonb;

-- Accounts added later (Chart of Accounts screen, imports) get the same defaults when they leave
-- the new columns empty. It only fills blanks; a value the user or a later migration sets is kept.
CREATE OR REPLACE FUNCTION public._coa_fill_structure_defaults()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_parent_type text;
BEGIN
  IF NEW.normal_side IS NULL THEN
    IF NEW.account_type IN ('asset', 'expense') THEN
      NEW.normal_side := 'debit';
    ELSIF NEW.account_type IN ('liability', 'equity', 'revenue', 'income') THEN
      NEW.normal_side := 'credit';
    ELSIF NEW.account_type = 'contra' AND NEW.parent_id IS NOT NULL THEN
      SELECT p.account_type INTO v_parent_type FROM public.chart_of_accounts p WHERE p.id = NEW.parent_id;
      NEW.normal_side := CASE WHEN v_parent_type IN ('asset', 'expense') THEN 'credit'
                              WHEN v_parent_type IN ('liability', 'equity', 'revenue', 'income') THEN 'debit' END;
    END IF;
  END IF;
  IF NEW.statement IS NULL AND NEW.code ~ '^[0-9]{4}$' THEN
    NEW.statement := CASE WHEN left(NEW.code, 1) IN ('1', '2', '3') THEN 'balance'
                          WHEN left(NEW.code, 1) IN ('4', '5', '6') THEN 'pnl' END;
  END IF;
  IF NEW.name_i18n IS NULL OR NEW.name_i18n = '{}'::jsonb THEN
    NEW.name_i18n := jsonb_build_object('az', NEW.name);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public._coa_fill_structure_defaults() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_coa_fill_structure_defaults ON public.chart_of_accounts;
CREATE TRIGGER trg_coa_fill_structure_defaults
  BEFORE INSERT OR UPDATE ON public.chart_of_accounts
  FOR EACH ROW EXECUTE FUNCTION public._coa_fill_structure_defaults();

-- Every account a database function or app file posts to or reads by its fixed code (the role
-- seed below holds the same list).
UPDATE public.chart_of_accounts
   SET is_system = true
 WHERE code IN ('1000', '1100', '1200', '1300', '1350', '1360', '1410', '2100', '2150', '2400', '2500',
                '3000', '3100', '3900', '4000', '4100', '4950', '4960', '4990', '5000', '5100', '6100',
                '6190', '6250', '6260')
   AND NOT is_system;

-- 2. Account roles ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.gl_account_roles (
  role_key text PRIMARY KEY,
  coa_id uuid NOT NULL REFERENCES public.chart_of_accounts(id),
  description text,
  updated_at timestamptz DEFAULT now(),
  updated_by uuid
);

COMMENT ON TABLE public.gl_account_roles IS 'Which account each posting meaning uses (COA-1). Functions ask gl_account_for_role(role_key) instead of a fixed code.';

ALTER TABLE public.gl_account_roles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS gl_account_roles_select ON public.gl_account_roles;
CREATE POLICY gl_account_roles_select ON public.gl_account_roles
  FOR SELECT TO authenticated USING (public.is_active_user());
DROP POLICY IF EXISTS gl_account_roles_insert ON public.gl_account_roles;
CREATE POLICY gl_account_roles_insert ON public.gl_account_roles
  FOR INSERT TO authenticated
  WITH CHECK (public.user_is_admin() OR public.require_permission('can_manage_finance'));
DROP POLICY IF EXISTS gl_account_roles_update ON public.gl_account_roles;
CREATE POLICY gl_account_roles_update ON public.gl_account_roles
  FOR UPDATE TO authenticated
  USING (public.user_is_admin() OR public.require_permission('can_manage_finance'))
  WITH CHECK (public.user_is_admin() OR public.require_permission('can_manage_finance'));
DROP POLICY IF EXISTS gl_account_roles_delete ON public.gl_account_roles;
CREATE POLICY gl_account_roles_delete ON public.gl_account_roles
  FOR DELETE TO authenticated
  USING (public.user_is_admin() OR public.require_permission('can_manage_finance'));

REVOKE ALL ON public.gl_account_roles FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.gl_account_roles TO authenticated;
GRANT ALL ON public.gl_account_roles TO service_role;

CREATE OR REPLACE FUNCTION public._gl_account_roles_touch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  NEW.updated_by := auth.uid();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public._gl_account_roles_touch() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_gl_account_roles_touch ON public.gl_account_roles;
CREATE TRIGGER trg_gl_account_roles_touch
  BEFORE INSERT OR UPDATE ON public.gl_account_roles
  FOR EACH ROW EXECUTE FUNCTION public._gl_account_roles_touch();

DROP TRIGGER IF EXISTS trg_audit_gl_account_roles ON public.gl_account_roles;
CREATE TRIGGER trg_audit_gl_account_roles
  AFTER INSERT OR UPDATE OR DELETE ON public.gl_account_roles
  FOR EACH ROW EXECUTE FUNCTION public.audit_log_row_change('FINANCE');

-- 3. Lookup functions ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.gl_account_for_role(p_role text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT c.id INTO v_id
    FROM public.gl_account_roles r
    JOIN public.chart_of_accounts c ON c.id = r.coa_id
   WHERE r.role_key = p_role
     AND COALESCE(c.is_active, true);
  IF v_id IS NULL THEN
    -- Stable message: the app maps the gl_role_missing prefix through i18n.
    RAISE EXCEPTION 'gl_role_missing:%', p_role USING ERRCODE = 'P0002';
  END IF;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.gl_account_code_for_role(p_role text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT c.code FROM public.chart_of_accounts c WHERE c.id = public.gl_account_for_role(p_role);
$$;

REVOKE ALL ON FUNCTION public.gl_account_for_role(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.gl_account_code_for_role(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gl_account_for_role(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gl_account_code_for_role(text) TO authenticated, service_role;

-- 4. Role seed ----------------------------------------------------------------------------------
-- Derived from the latest definition of every function with a fixed code and the app files that
-- post by code. Where two codes carry the same meaning today (1000/1100, 4000/4100, 5000/5100),
-- each keeps its own role so COA-2 changes no journal line; COA-3 merges them.

INSERT INTO public.gl_account_roles (role_key, coa_id, description)
SELECT s.role_key, c.id, s.description
  FROM (VALUES
    ('cash',                 '1100', 'Default cash/bank account (no cash account linked, bank payment method)'),
    ('cash_legacy',          '1000', 'Cash payment method without a linked account (gl_coa_for_payment_method); duplicate of cash'),
    ('ar_customers',         '1200', 'Receivables from customers'),
    ('inventory_goods',      '1300', 'Inventory'),
    ('wip',                  '1350', 'Work in progress (production)'),
    ('goods_in_transit',     '1360', 'Goods in transit (imports)'),
    ('vat_input',            '1410', 'Recoverable (input) VAT'),
    ('ap_suppliers',         '2100', 'Payables to suppliers'),
    ('grni',                 '2150', 'Goods received, invoice not received (opening stock counter account)'),
    ('employee_payable',     '2400', 'Payable to employees (expenses they paid)'),
    ('owner_loan',           '2500', 'Payable to the founder (owner loan)'),
    ('owner_capital',        '3000', 'Charter capital paid in by the founder'),
    ('owner_drawings',       '3100', 'Founder withdrawals'),
    ('opening_balance',      '3900', 'Opening balance equity'),
    ('sales_revenue',        '4000', 'Sales revenue (sales invoices)'),
    ('sales_revenue_legacy', '4100', 'Sales revenue (production delivery, cash-in category "Satış gəliri"); duplicate of sales_revenue'),
    ('inventory_surplus',    '4950', 'Inventory count surplus'),
    ('fx_gain',              '4960', 'Foreign exchange gain'),
    ('other_income',         '4990', 'Other income'),
    ('cogs',                 '5000', 'Cost of goods sold (sales invoices, FIFO)'),
    ('cogs_legacy',          '5100', 'Cost of goods sold (production delivery, import true-up); duplicate of cogs'),
    ('general_expense',      '6100', 'Operating expenses (named expense categories)'),
    ('other_expense',        '6190', 'Other expenses'),
    ('inventory_shortage',   '6250', 'Inventory count shortage'),
    ('fx_loss',              '6260', 'Foreign exchange loss')
  ) AS s(role_key, code, description)
  JOIN public.chart_of_accounts c ON c.code = s.code
ON CONFLICT (role_key) DO NOTHING;

-- 5. Country chart templates --------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.coa_templates (
  code text PRIMARY KEY,
  country text NOT NULL,
  name text NOT NULL,
  version text,
  source_url text
);

CREATE TABLE IF NOT EXISTS public.coa_template_accounts (
  template_code text NOT NULL REFERENCES public.coa_templates(code) ON DELETE CASCADE,
  code text NOT NULL,
  parent_code text,
  level int NOT NULL,
  is_group boolean NOT NULL DEFAULT false,
  account_type text NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense', 'contra')),
  normal_side text CHECK (normal_side IN ('debit', 'credit')),
  statement text CHECK (statement IN ('balance', 'pnl')),
  name_i18n jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (template_code, code)
);

COMMENT ON TABLE public.coa_templates IS 'Country chart of accounts templates (COA-1). Stored only; a new company copies one (COA-4).';

ALTER TABLE public.coa_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coa_template_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS coa_templates_select ON public.coa_templates;
CREATE POLICY coa_templates_select ON public.coa_templates FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS coa_template_accounts_select ON public.coa_template_accounts;
CREATE POLICY coa_template_accounts_select ON public.coa_template_accounts FOR SELECT TO authenticated USING (true);

REVOKE ALL ON public.coa_templates, public.coa_template_accounts FROM anon, authenticated;
GRANT SELECT ON public.coa_templates, public.coa_template_accounts TO authenticated;
GRANT ALL ON public.coa_templates, public.coa_template_accounts TO service_role;

INSERT INTO public.coa_templates (code, country, name, version, source_url)
VALUES ('AZ-NAS', 'AZ', 'Hesablar planı (NAS No.1, əlavə 2)', 'MoF İ-38, 2006-04-18',
        'https://www.taxes.gov.az/uploads/muhasibat/1116.pdf')
ON CONFLICT (code) DO UPDATE
  SET country = EXCLUDED.country, name = EXCLUDED.name, version = EXCLUDED.version, source_url = EXCLUDED.source_url;

-- BEGIN AZ-NAS accounts (generated by scripts/db/generate-coa-template.py; do not edit by hand)
-- 198 rows: 54 sections and groups, 144 posting accounts.
INSERT INTO public.coa_template_accounts
  (template_code, code, parent_code, level, is_group, account_type, normal_side, statement, name_i18n)
VALUES
  ('AZ-NAS', '1', NULL, 1, true, 'asset', 'debit', 'balance', '{"az": "Uzunmüddətli aktivlər", "en": "Non-current assets", "ru": "Долгосрочные активы"}'::jsonb),
  ('AZ-NAS', '10', '1', 2, true, 'asset', 'debit', 'balance', '{"az": "Qeyri-maddi aktivlər", "en": "Intangible assets", "ru": "Нематериальные активы"}'::jsonb),
  ('AZ-NAS', '101', '10', 3, false, 'asset', 'debit', 'balance', '{"az": "Qeyri-maddi aktivlər - Dəyər", "en": "Intangible assets - cost", "ru": "Нематериальные активы - стоимость"}'::jsonb),
  ('AZ-NAS', '102', '10', 3, false, 'contra', 'credit', 'balance', '{"az": "Qeyri-maddi aktivlər - Amortizasiya", "en": "Intangible assets - amortisation", "ru": "Нематериальные активы - амортизация"}'::jsonb),
  ('AZ-NAS', '103', '10', 3, false, 'asset', 'debit', 'balance', '{"az": "Qeyri-maddi aktivlərlə bağlı məsrəflərin kapitallaşdırılması", "en": "Capitalised expenditure on intangible assets", "ru": "Капитализация затрат по нематериальным активам"}'::jsonb),
  ('AZ-NAS', '11', '1', 2, true, 'asset', 'debit', 'balance', '{"az": "Torpaq, tikili və avadanlıqlar", "en": "Property, plant and equipment", "ru": "Земля, здания и оборудование"}'::jsonb),
  ('AZ-NAS', '111', '11', 3, false, 'asset', 'debit', 'balance', '{"az": "Torpaq, tikili və avadanlıqlar - Dəyər", "en": "Property, plant and equipment - cost", "ru": "Земля, здания и оборудование - стоимость"}'::jsonb),
  ('AZ-NAS', '112', '11', 3, false, 'contra', 'credit', 'balance', '{"az": "Torpaq, tikili və avadanlıqlar - Amortizasiya", "en": "Property, plant and equipment - depreciation", "ru": "Земля, здания и оборудование - амортизация"}'::jsonb),
  ('AZ-NAS', '113', '11', 3, false, 'asset', 'debit', 'balance', '{"az": "Torpaq, tikili və avadanlıqlarla bağlı məsrəflərin kapitallaşdırılması", "en": "Capitalised expenditure on property, plant and equipment", "ru": "Капитализация затрат по земле, зданиям и оборудованию"}'::jsonb),
  ('AZ-NAS', '12', '1', 2, true, 'asset', 'debit', 'balance', '{"az": "Daşınmaz əmlaka investisiyalar", "en": "Investment property", "ru": "Инвестиции в недвижимость"}'::jsonb),
  ('AZ-NAS', '121', '12', 3, false, 'asset', 'debit', 'balance', '{"az": "Daşınmaz əmlaka investisiyalar - Dəyər", "en": "Investment property - cost", "ru": "Инвестиции в недвижимость - стоимость"}'::jsonb),
  ('AZ-NAS', '122', '12', 3, false, 'contra', 'credit', 'balance', '{"az": "Daşınmaz əmlaka investisiyalar - Amortizasiya", "en": "Investment property - depreciation", "ru": "Инвестиции в недвижимость - амортизация"}'::jsonb),
  ('AZ-NAS', '13', '1', 2, true, 'asset', 'debit', 'balance', '{"az": "Bioloji aktivlər", "en": "Biological assets", "ru": "Биологические активы"}'::jsonb),
  ('AZ-NAS', '131', '13', 3, false, 'asset', 'debit', 'balance', '{"az": "Bioloji aktivlər - Dəyər", "en": "Biological assets - cost", "ru": "Биологические активы - стоимость"}'::jsonb),
  ('AZ-NAS', '132', '13', 3, false, 'contra', 'credit', 'balance', '{"az": "Bioloji aktivlər - Amortizasiya", "en": "Biological assets - depreciation", "ru": "Биологические активы - амортизация"}'::jsonb),
  ('AZ-NAS', '14', '1', 2, true, 'asset', 'debit', 'balance', '{"az": "Təbii sərvətlər", "en": "Natural resources", "ru": "Природные ресурсы"}'::jsonb),
  ('AZ-NAS', '141', '14', 3, false, 'asset', 'debit', 'balance', '{"az": "Təbii sərvətlər - Dəyər", "en": "Natural resources - cost", "ru": "Природные ресурсы - стоимость"}'::jsonb),
  ('AZ-NAS', '142', '14', 3, false, 'contra', 'credit', 'balance', '{"az": "Təbii sərvətlər - Tükənməsi", "en": "Natural resources - depletion", "ru": "Природные ресурсы - истощение"}'::jsonb),
  ('AZ-NAS', '15', '1', 2, true, 'asset', 'debit', 'balance', '{"az": "İştirak payı metodu ilə uçota alınmış investisiyalar", "en": "Equity-accounted investments", "ru": "Инвестиции, учитываемые по методу долевого участия"}'::jsonb),
  ('AZ-NAS', '151', '15', 3, false, 'asset', 'debit', 'balance', '{"az": "Asılı müəssisələrə investisiyalar", "en": "Investments in associates", "ru": "Инвестиции в ассоциированные предприятия"}'::jsonb),
  ('AZ-NAS', '152', '15', 3, false, 'asset', 'debit', 'balance', '{"az": "Birgə müəssisələrə investisiyalar", "en": "Investments in joint ventures", "ru": "Инвестиции в совместные предприятия"}'::jsonb),
  ('AZ-NAS', '16', '1', 2, true, 'asset', 'debit', 'balance', '{"az": "Təxirə salınmış vergi aktivləri", "en": "Deferred tax assets", "ru": "Отложенные налоговые активы"}'::jsonb),
  ('AZ-NAS', '161', '16', 3, false, 'asset', 'debit', 'balance', '{"az": "Mənfəət vergisi üzrə təxirə salınmış vergi aktivləri", "en": "Deferred tax assets on profit tax", "ru": "Отложенные налоговые активы по налогу на прибыль"}'::jsonb),
  ('AZ-NAS', '162', '16', 3, false, 'asset', 'debit', 'balance', '{"az": "Digər təxirə salınmış vergi aktivləri", "en": "Other deferred tax assets", "ru": "Прочие отложенные налоговые активы"}'::jsonb),
  ('AZ-NAS', '17', '1', 2, true, 'asset', 'debit', 'balance', '{"az": "Uzunmüddətli debitor borcları", "en": "Long-term receivables", "ru": "Долгосрочная дебиторская задолженность"}'::jsonb),
  ('AZ-NAS', '171', '17', 3, false, 'asset', 'debit', 'balance', '{"az": "Alıcılar və sifarişçilərin uzunmüddətli debitor borcları", "en": "Long-term receivables from customers", "ru": "Долгосрочная дебиторская задолженность покупателей и заказчиков"}'::jsonb),
  ('AZ-NAS', '172', '17', 3, false, 'asset', 'debit', 'balance', '{"az": "Törəmə (asılı) müəssisələrin uzunmüddətli debitor borcları", "en": "Long-term receivables from subsidiaries (associates)", "ru": "Долгосрочная дебиторская задолженность дочерних (зависимых) предприятий"}'::jsonb),
  ('AZ-NAS', '173', '17', 3, false, 'asset', 'debit', 'balance', '{"az": "Əsas idarəetmə heyətinin uzunmüddətli debitor borcları", "en": "Long-term receivables from key management personnel", "ru": "Долгосрочная дебиторская задолженность основного управленческого персонала"}'::jsonb),
  ('AZ-NAS', '174', '17', 3, false, 'asset', 'debit', 'balance', '{"az": "İcarə üzrə uzunmüddətli debitor borcları", "en": "Long-term lease receivables", "ru": "Долгосрочная дебиторская задолженность по аренде"}'::jsonb),
  ('AZ-NAS', '175', '17', 3, false, 'asset', 'debit', 'balance', '{"az": "Tikinti müqavilələri üzrə uzunmüddətli debitor borcları", "en": "Long-term receivables under construction contracts", "ru": "Долгосрочная дебиторская задолженность по договорам строительства"}'::jsonb),
  ('AZ-NAS', '176', '17', 3, false, 'asset', 'debit', 'balance', '{"az": "Faizlər üzrə uzunmüddətli debitor borcları", "en": "Long-term interest receivables", "ru": "Долгосрочная дебиторская задолженность по процентам"}'::jsonb),
  ('AZ-NAS', '177', '17', 3, false, 'asset', 'debit', 'balance', '{"az": "Digər uzunmüddətli debitor borcları", "en": "Other long-term receivables", "ru": "Прочая долгосрочная дебиторская задолженность"}'::jsonb),
  ('AZ-NAS', '18', '1', 2, true, 'asset', 'debit', 'balance', '{"az": "Sair uzunmüddətli maliyyə aktivləri", "en": "Other non-current financial assets", "ru": "Прочие долгосрочные финансовые активы"}'::jsonb),
  ('AZ-NAS', '181', '18', 3, false, 'asset', 'debit', 'balance', '{"az": "Ödənişə qədər saxlanılan uzunmüddətli investisiyalar", "en": "Long-term held-to-maturity investments", "ru": "Долгосрочные инвестиции, удерживаемые до погашения"}'::jsonb),
  ('AZ-NAS', '182', '18', 3, false, 'asset', 'debit', 'balance', '{"az": "Uzunmüddətli verilmiş borclar", "en": "Long-term loans given", "ru": "Долгосрочные выданные займы"}'::jsonb),
  ('AZ-NAS', '183', '18', 3, false, 'asset', 'debit', 'balance', '{"az": "Digər uzunmüddətli investisiyalar", "en": "Other long-term investments", "ru": "Прочие долгосрочные инвестиции"}'::jsonb),
  ('AZ-NAS', '184', '18', 3, false, 'contra', 'credit', 'balance', '{"az": "Sair uzunmüddətli maliyyə aktivlərinin dəyərinin azalmasına görə düzəlişlər", "en": "Impairment of other non-current financial assets", "ru": "Корректировки на обесценение прочих долгосрочных финансовых активов"}'::jsonb),
  ('AZ-NAS', '19', '1', 2, true, 'asset', 'debit', 'balance', '{"az": "Sair uzunmüddətli aktivlər", "en": "Other non-current assets", "ru": "Прочие долгосрочные активы"}'::jsonb),
  ('AZ-NAS', '191', '19', 3, false, 'asset', 'debit', 'balance', '{"az": "Gələcək hesabat dövrlərinin xərcləri", "en": "Deferred expenses (future periods)", "ru": "Расходы будущих отчётных периодов"}'::jsonb),
  ('AZ-NAS', '192', '19', 3, false, 'asset', 'debit', 'balance', '{"az": "Verilmiş uzunmüddətli avanslar", "en": "Long-term advances paid", "ru": "Выданные долгосрочные авансы"}'::jsonb),
  ('AZ-NAS', '193', '19', 3, false, 'asset', 'debit', 'balance', '{"az": "Digər uzunmüddətli aktivlər", "en": "Other non-current assets", "ru": "Прочие долгосрочные активы"}'::jsonb),
  ('AZ-NAS', '2', NULL, 1, true, 'asset', 'debit', 'balance', '{"az": "Qısamüddətli aktivlər", "en": "Current assets", "ru": "Краткосрочные активы"}'::jsonb),
  ('AZ-NAS', '20', '2', 2, true, 'asset', 'debit', 'balance', '{"az": "Ehtiyatlar", "en": "Inventories", "ru": "Запасы"}'::jsonb),
  ('AZ-NAS', '201', '20', 3, false, 'asset', 'debit', 'balance', '{"az": "Material ehtiyatları", "en": "Raw materials", "ru": "Материальные запасы"}'::jsonb),
  ('AZ-NAS', '202', '20', 3, false, 'asset', 'debit', 'balance', '{"az": "İstehsalat məsrəfləri", "en": "Production costs (work in progress)", "ru": "Производственные затраты"}'::jsonb),
  ('AZ-NAS', '203', '20', 3, false, 'asset', 'debit', 'balance', '{"az": "Tikinti müqavilələri üzrə bitməmiş tikinti işləri", "en": "Construction in progress under construction contracts", "ru": "Незавершённое строительство по договорам строительства"}'::jsonb),
  ('AZ-NAS', '204', '20', 3, false, 'asset', 'debit', 'balance', '{"az": "Hazır məhsul", "en": "Finished goods", "ru": "Готовая продукция"}'::jsonb),
  ('AZ-NAS', '205', '20', 3, false, 'asset', 'debit', 'balance', '{"az": "Mallar", "en": "Goods for resale", "ru": "Товары"}'::jsonb),
  ('AZ-NAS', '206', '20', 3, false, 'asset', 'debit', 'balance', '{"az": "Satış məqsədilə saxlanılan digər aktivlər", "en": "Other assets held for sale", "ru": "Прочие активы, удерживаемые для продажи"}'::jsonb),
  ('AZ-NAS', '207', '20', 3, false, 'asset', 'debit', 'balance', '{"az": "Digər ehtiyatlar", "en": "Other inventories", "ru": "Прочие запасы"}'::jsonb),
  ('AZ-NAS', '208', '20', 3, false, 'contra', 'credit', 'balance', '{"az": "Ehtiyatların dəyərinin azalmasına görə düzəlişlər", "en": "Inventory write-down adjustments", "ru": "Корректировки на обесценение запасов"}'::jsonb),
  ('AZ-NAS', '21', '2', 2, true, 'asset', 'debit', 'balance', '{"az": "Qısamüddətli debitor borcları", "en": "Short-term receivables", "ru": "Краткосрочная дебиторская задолженность"}'::jsonb),
  ('AZ-NAS', '211', '21', 3, false, 'asset', 'debit', 'balance', '{"az": "Alıcılar və sifarişçilərin qısamüddətli debitor borcları", "en": "Short-term receivables from customers", "ru": "Краткосрочная дебиторская задолженность покупателей и заказчиков"}'::jsonb),
  ('AZ-NAS', '212', '21', 3, false, 'asset', 'debit', 'balance', '{"az": "Törəmə (asılı) müəssisələrin qısamüddətli debitor borcları", "en": "Short-term receivables from subsidiaries (associates)", "ru": "Краткосрочная дебиторская задолженность дочерних (зависимых) предприятий"}'::jsonb),
  ('AZ-NAS', '213', '21', 3, false, 'asset', 'debit', 'balance', '{"az": "Əsas idarəetmə heyətin qısamüddətli debitor borcları", "en": "Short-term receivables from key management personnel", "ru": "Краткосрочная дебиторская задолженность основного управленческого персонала"}'::jsonb),
  ('AZ-NAS', '214', '21', 3, false, 'asset', 'debit', 'balance', '{"az": "İcarə üzrə qısamüddətli debitor borcları", "en": "Short-term lease receivables", "ru": "Краткосрочная дебиторская задолженность по аренде"}'::jsonb),
  ('AZ-NAS', '215', '21', 3, false, 'asset', 'debit', 'balance', '{"az": "Tikinti müqavilələri üzrə qısamüddətli debitor borcları", "en": "Short-term receivables under construction contracts", "ru": "Краткосрочная дебиторская задолженность по договорам строительства"}'::jsonb),
  ('AZ-NAS', '216', '21', 3, false, 'asset', 'debit', 'balance', '{"az": "Faizlər üzrə qısamüddətli debitor borcları", "en": "Short-term interest receivables", "ru": "Краткосрочная дебиторская задолженность по процентам"}'::jsonb),
  ('AZ-NAS', '217', '21', 3, false, 'asset', 'debit', 'balance', '{"az": "Digər qısamüddətli debitor borcları", "en": "Other short-term receivables", "ru": "Прочая краткосрочная дебиторская задолженность"}'::jsonb),
  ('AZ-NAS', '218', '21', 3, false, 'contra', 'credit', 'balance', '{"az": "Şübhəli borclar üzrə düzəlişlər", "en": "Allowance for doubtful debts", "ru": "Корректировки по сомнительным долгам"}'::jsonb),
  ('AZ-NAS', '22', '2', 2, true, 'asset', 'debit', 'balance', '{"az": "Pul vəsaitləri və onların ekvivalentləri", "en": "Cash and cash equivalents", "ru": "Денежные средства и их эквиваленты"}'::jsonb),
  ('AZ-NAS', '221', '22', 3, false, 'asset', 'debit', 'balance', '{"az": "Kassa", "en": "Cash on hand", "ru": "Касса"}'::jsonb),
  ('AZ-NAS', '222', '22', 3, false, 'asset', 'debit', 'balance', '{"az": "Yolda olan pul köçürmələri", "en": "Cash in transit", "ru": "Денежные переводы в пути"}'::jsonb),
  ('AZ-NAS', '223', '22', 3, false, 'asset', 'debit', 'balance', '{"az": "Bank hesablaşma hesabları", "en": "Bank settlement accounts", "ru": "Расчётные счета в банках"}'::jsonb),
  ('AZ-NAS', '224', '22', 3, false, 'asset', 'debit', 'balance', '{"az": "Digər tələbli bank hesabları", "en": "Other demand bank accounts", "ru": "Прочие счета до востребования в банках"}'::jsonb),
  ('AZ-NAS', '225', '22', 3, false, 'asset', 'debit', 'balance', '{"az": "Pul vəsaitlərinin ekvivalentləri", "en": "Cash equivalents", "ru": "Эквиваленты денежных средств"}'::jsonb),
  ('AZ-NAS', '23', '2', 2, true, 'asset', 'debit', 'balance', '{"az": "Sair qısamüddətli maliyyə aktivləri", "en": "Other current financial assets", "ru": "Прочие краткосрочные финансовые активы"}'::jsonb),
  ('AZ-NAS', '231', '23', 3, false, 'asset', 'debit', 'balance', '{"az": "Satış məqsədilə saxlanılan qısamüddətli investisiyalar", "en": "Short-term investments held for sale", "ru": "Краткосрочные инвестиции, удерживаемые для продажи"}'::jsonb),
  ('AZ-NAS', '232', '23', 3, false, 'asset', 'debit', 'balance', '{"az": "Ödənişə qədər saxlanılan qısamüddətli investisiyalar", "en": "Short-term held-to-maturity investments", "ru": "Краткосрочные инвестиции, удерживаемые до погашения"}'::jsonb),
  ('AZ-NAS', '233', '23', 3, false, 'asset', 'debit', 'balance', '{"az": "Qısamüddətli verilmiş borclar", "en": "Short-term loans given", "ru": "Краткосрочные выданные займы"}'::jsonb),
  ('AZ-NAS', '234', '23', 3, false, 'asset', 'debit', 'balance', '{"az": "Digər qısamüddətli investisiyalar", "en": "Other short-term investments", "ru": "Прочие краткосрочные инвестиции"}'::jsonb),
  ('AZ-NAS', '235', '23', 3, false, 'contra', 'credit', 'balance', '{"az": "Sair qısamüddətli maliyyə aktivlərinin dəyərinin azalmasına görə düzəlişlər", "en": "Impairment of other current financial assets", "ru": "Корректировки на обесценение прочих краткосрочных финансовых активов"}'::jsonb),
  ('AZ-NAS', '24', '2', 2, true, 'asset', 'debit', 'balance', '{"az": "Sair qısamüddətli aktivlər", "en": "Other current assets", "ru": "Прочие краткосрочные активы"}'::jsonb),
  ('AZ-NAS', '241', '24', 3, false, 'asset', 'debit', 'balance', '{"az": "Əvəzləşdirilən əlavə dəyər vergisi", "en": "Recoverable VAT (input VAT)", "ru": "Зачитываемый налог на добавленную стоимость"}'::jsonb),
  ('AZ-NAS', '242', '24', 3, false, 'asset', 'debit', 'balance', '{"az": "Gələcək hesabat dövrünün xərcləri", "en": "Prepaid expenses (next period)", "ru": "Расходы будущего отчётного периода"}'::jsonb),
  ('AZ-NAS', '243', '24', 3, false, 'asset', 'debit', 'balance', '{"az": "Verilmiş qısamüddətli avanslar", "en": "Short-term advances paid", "ru": "Выданные краткосрочные авансы"}'::jsonb),
  ('AZ-NAS', '244', '24', 3, false, 'asset', 'debit', 'balance', '{"az": "Təhtəlhesab məbləğlər", "en": "Amounts held by accountable persons", "ru": "Подотчётные суммы"}'::jsonb),
  ('AZ-NAS', '245', '24', 3, false, 'asset', 'debit', 'balance', '{"az": "Digər qısamüddətli aktivlər", "en": "Other current assets", "ru": "Прочие краткосрочные активы"}'::jsonb),
  ('AZ-NAS', '3', NULL, 1, true, 'equity', 'credit', 'balance', '{"az": "Kapital", "en": "Equity", "ru": "Капитал"}'::jsonb),
  ('AZ-NAS', '30', '3', 2, true, 'equity', 'credit', 'balance', '{"az": "Ödənilmiş nominal (nizamnamə) kapital", "en": "Paid-in share (charter) capital", "ru": "Оплаченный номинальный (уставный) капитал"}'::jsonb),
  ('AZ-NAS', '301', '30', 3, false, 'equity', 'credit', 'balance', '{"az": "Nominal (nizamnamə) kapital", "en": "Share (charter) capital", "ru": "Номинальный (уставный) капитал"}'::jsonb),
  ('AZ-NAS', '302', '30', 3, false, 'contra', 'debit', 'balance', '{"az": "Nominal (nizamnamə) kapitalın ödənilməmiş hissəsi", "en": "Unpaid share (charter) capital", "ru": "Неоплаченная часть номинального (уставного) капитала"}'::jsonb),
  ('AZ-NAS', '31', '3', 2, true, 'equity', 'credit', 'balance', '{"az": "Emissiya gəliri", "en": "Share premium", "ru": "Эмиссионный доход"}'::jsonb),
  ('AZ-NAS', '311', '31', 3, false, 'equity', 'credit', 'balance', '{"az": "Emissiya gəliri", "en": "Share premium", "ru": "Эмиссионный доход"}'::jsonb),
  ('AZ-NAS', '32', '3', 2, true, 'equity', 'credit', 'balance', '{"az": "Geri alınmış kapital (səhmlər)", "en": "Treasury shares (bought-back capital)", "ru": "Выкупленный капитал (акции)"}'::jsonb),
  ('AZ-NAS', '321', '32', 3, false, 'contra', 'debit', 'balance', '{"az": "Geri alınmış kapital (səhmlər)", "en": "Treasury shares (bought-back capital)", "ru": "Выкупленный капитал (акции)"}'::jsonb),
  ('AZ-NAS', '33', '3', 2, true, 'equity', 'credit', 'balance', '{"az": "Kapital ehtiyatları", "en": "Capital reserves", "ru": "Резервы капитала"}'::jsonb),
  ('AZ-NAS', '331', '33', 3, false, 'equity', 'credit', 'balance', '{"az": "Yenidən qiymətləndirilmə üzrə ehtiyat", "en": "Revaluation reserve", "ru": "Резерв переоценки"}'::jsonb),
  ('AZ-NAS', '332', '33', 3, false, 'equity', 'credit', 'balance', '{"az": "Məzənnə fərqləri üzrə ehtiyat", "en": "Foreign exchange reserve", "ru": "Резерв по курсовым разницам"}'::jsonb),
  ('AZ-NAS', '333', '33', 3, false, 'equity', 'credit', 'balance', '{"az": "Qanunvericilik üzrə ehtiyat", "en": "Statutory reserve (legislation)", "ru": "Резерв по законодательству"}'::jsonb),
  ('AZ-NAS', '334', '33', 3, false, 'equity', 'credit', 'balance', '{"az": "Nizamnamə üzrə ehtiyat", "en": "Reserve under the charter", "ru": "Резерв по уставу"}'::jsonb),
  ('AZ-NAS', '335', '33', 3, false, 'equity', 'credit', 'balance', '{"az": "Digər ehtiyatlar", "en": "Other reserves", "ru": "Прочие резервы"}'::jsonb),
  ('AZ-NAS', '34', '3', 2, true, 'equity', 'credit', 'balance', '{"az": "Bölüşdürülməmiş mənfəət (ödənilməmiş zərər)", "en": "Retained earnings (accumulated losses)", "ru": "Нераспределённая прибыль (непокрытый убыток)"}'::jsonb),
  ('AZ-NAS', '341', '34', 3, false, 'equity', 'credit', 'balance', '{"az": "Hesabat dövründə xalis mənfəət (zərər)", "en": "Net profit (loss) for the reporting period", "ru": "Чистая прибыль (убыток) отчётного периода"}'::jsonb),
  ('AZ-NAS', '342', '34', 3, false, 'equity', 'credit', 'balance', '{"az": "Mühasibat uçotu siyasətində dəyişikliklərlə bağlı mənfəət (zərər) üzrə düzəlişlər", "en": "Adjustments for changes in accounting policy", "ru": "Корректировки прибыли (убытка) в связи с изменением учётной политики"}'::jsonb),
  ('AZ-NAS', '343', '34', 3, false, 'equity', 'credit', 'balance', '{"az": "Keçmiş illər üzrə bölüşdürülməmiş mənfəət (ödənilməmiş zərər)", "en": "Retained earnings (accumulated losses) of prior years", "ru": "Нераспределённая прибыль (непокрытый убыток) прошлых лет"}'::jsonb),
  ('AZ-NAS', '344', '34', 3, false, 'equity', 'debit', 'balance', '{"az": "Elan edilmiş dividendlər", "en": "Dividends declared", "ru": "Объявленные дивиденды"}'::jsonb),
  ('AZ-NAS', '4', NULL, 1, true, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli öhdəliklər", "en": "Non-current liabilities", "ru": "Долгосрочные обязательства"}'::jsonb),
  ('AZ-NAS', '40', '4', 2, true, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli faiz xərcləri yaradan öhdəliklər", "en": "Long-term interest-bearing liabilities", "ru": "Долгосрочные процентные обязательства"}'::jsonb),
  ('AZ-NAS', '401', '40', 3, false, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli bank kreditləri", "en": "Long-term bank loans", "ru": "Долгосрочные банковские кредиты"}'::jsonb),
  ('AZ-NAS', '402', '40', 3, false, 'liability', 'credit', 'balance', '{"az": "İşçilər üçün uzunmüddətli bank kreditləri", "en": "Long-term bank loans for employees", "ru": "Долгосрочные банковские кредиты для работников"}'::jsonb),
  ('AZ-NAS', '403', '40', 3, false, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli konvertasiya olunan istiqrazlar", "en": "Long-term convertible bonds", "ru": "Долгосрочные конвертируемые облигации"}'::jsonb),
  ('AZ-NAS', '404', '40', 3, false, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli borclar", "en": "Long-term borrowings", "ru": "Долгосрочные займы"}'::jsonb),
  ('AZ-NAS', '405', '40', 3, false, 'liability', 'credit', 'balance', '{"az": "Geri alınan məhdud tədavül müddətli imtiyazlı səhmlər (uzunmüddətli)", "en": "Redeemable preference shares with limited term (long-term)", "ru": "Выкупаемые привилегированные акции с ограниченным сроком обращения (долгосрочные)"}'::jsonb),
  ('AZ-NAS', '406', '40', 3, false, 'liability', 'credit', 'balance', '{"az": "Maliyyə icarəsi üzrə uzunmüddətli öhdəliklər", "en": "Long-term finance lease liabilities", "ru": "Долгосрочные обязательства по финансовой аренде"}'::jsonb),
  ('AZ-NAS', '407', '40', 3, false, 'liability', 'credit', 'balance', '{"az": "Törəmə (asılı) müəssisələrə uzunmüddətli faiz xərcləri yaradan öhdəliklər", "en": "Long-term interest-bearing liabilities to subsidiaries (associates)", "ru": "Долгосрочные процентные обязательства перед дочерними (зависимыми) предприятиями"}'::jsonb),
  ('AZ-NAS', '408', '40', 3, false, 'liability', 'credit', 'balance', '{"az": "Digər uzunmüddətli faiz xərcləri yaradan öhdəliklər", "en": "Other long-term interest-bearing liabilities", "ru": "Прочие долгосрочные процентные обязательства"}'::jsonb),
  ('AZ-NAS', '41', '4', 2, true, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli qiymətləndirilmiş öhdəliklər", "en": "Long-term provisions", "ru": "Долгосрочные оценочные обязательства"}'::jsonb),
  ('AZ-NAS', '411', '41', 3, false, 'liability', 'credit', 'balance', '{"az": "İşdən azad olma ilə bağlı uzunmüddətli müavinətlər və öhdəliklər", "en": "Long-term termination benefits and obligations", "ru": "Долгосрочные пособия и обязательства в связи с увольнением"}'::jsonb),
  ('AZ-NAS', '412', '41', 3, false, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli zəmanət öhdəlikləri", "en": "Long-term warranty provisions", "ru": "Долгосрочные гарантийные обязательства"}'::jsonb),
  ('AZ-NAS', '413', '41', 3, false, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli hüquqi öhdəliklər", "en": "Long-term legal provisions", "ru": "Долгосрочные юридические обязательства"}'::jsonb),
  ('AZ-NAS', '414', '41', 3, false, 'liability', 'credit', 'balance', '{"az": "Digər uzunmüddətli qiymətləndirilmiş öhdəliklər", "en": "Other long-term provisions", "ru": "Прочие долгосрочные оценочные обязательства"}'::jsonb),
  ('AZ-NAS', '42', '4', 2, true, 'liability', 'credit', 'balance', '{"az": "Təxirə salınmış vergi öhdəlikləri", "en": "Deferred tax liabilities", "ru": "Отложенные налоговые обязательства"}'::jsonb),
  ('AZ-NAS', '421', '42', 3, false, 'liability', 'credit', 'balance', '{"az": "Mənfəət vergisi üzrə təxirə salınmış vergi öhdəlikləri", "en": "Deferred tax liabilities on profit tax", "ru": "Отложенные налоговые обязательства по налогу на прибыль"}'::jsonb),
  ('AZ-NAS', '422', '42', 3, false, 'liability', 'credit', 'balance', '{"az": "Digər təxirə salınmış vergi öhdəlikləri", "en": "Other deferred tax liabilities", "ru": "Прочие отложенные налоговые обязательства"}'::jsonb),
  ('AZ-NAS', '43', '4', 2, true, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli kreditor borcları", "en": "Long-term payables", "ru": "Долгосрочная кредиторская задолженность"}'::jsonb),
  ('AZ-NAS', '431', '43', 3, false, 'liability', 'credit', 'balance', '{"az": "Malsatan və podratçılara uzunmüddətli kreditor borcları", "en": "Long-term payables to suppliers and contractors", "ru": "Долгосрочная кредиторская задолженность поставщикам и подрядчикам"}'::jsonb),
  ('AZ-NAS', '432', '43', 3, false, 'liability', 'credit', 'balance', '{"az": "Törəmə (asılı) müəssisələrə uzunmüddətli kreditor borcları", "en": "Long-term payables to subsidiaries (associates)", "ru": "Долгосрочная кредиторская задолженность дочерним (зависимым) предприятиям"}'::jsonb),
  ('AZ-NAS', '433', '43', 3, false, 'liability', 'credit', 'balance', '{"az": "Tikinti müqavilələri üzrə uzunmüddətli kreditor borcları", "en": "Long-term payables under construction contracts", "ru": "Долгосрочная кредиторская задолженность по договорам строительства"}'::jsonb),
  ('AZ-NAS', '434', '43', 3, false, 'liability', 'credit', 'balance', '{"az": "Faizlər üzrə uzunmüddətli kreditor borcları", "en": "Long-term interest payables", "ru": "Долгосрочная кредиторская задолженность по процентам"}'::jsonb),
  ('AZ-NAS', '435', '43', 3, false, 'liability', 'credit', 'balance', '{"az": "Digər uzunmüddətli kreditor borcları", "en": "Other long-term payables", "ru": "Прочая долгосрочная кредиторская задолженность"}'::jsonb),
  ('AZ-NAS', '44', '4', 2, true, 'liability', 'credit', 'balance', '{"az": "Sair uzunmüddətli öhdəliklər", "en": "Other non-current liabilities", "ru": "Прочие долгосрочные обязательства"}'::jsonb),
  ('AZ-NAS', '441', '44', 3, false, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli pensiya öhdəlikləri", "en": "Long-term pension obligations", "ru": "Долгосрочные пенсионные обязательства"}'::jsonb),
  ('AZ-NAS', '442', '44', 3, false, 'liability', 'credit', 'balance', '{"az": "Gələcək hesabat dövrlərinin gəlirləri", "en": "Deferred income (future periods)", "ru": "Доходы будущих отчётных периодов"}'::jsonb),
  ('AZ-NAS', '443', '44', 3, false, 'liability', 'credit', 'balance', '{"az": "Alınmış uzunmüddətli avanslar", "en": "Long-term advances received", "ru": "Полученные долгосрочные авансы"}'::jsonb),
  ('AZ-NAS', '444', '44', 3, false, 'liability', 'credit', 'balance', '{"az": "Uzunmüddətli məqsədli maliyyələşmələr və daxilolmalar", "en": "Long-term targeted financing and receipts", "ru": "Долгосрочное целевое финансирование и поступления"}'::jsonb),
  ('AZ-NAS', '445', '44', 3, false, 'liability', 'credit', 'balance', '{"az": "Digər uzunmüddətli öhdəliklər", "en": "Other non-current liabilities", "ru": "Прочие долгосрочные обязательства"}'::jsonb),
  ('AZ-NAS', '5', NULL, 1, true, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli öhdəliklər", "en": "Current liabilities", "ru": "Краткосрочные обязательства"}'::jsonb),
  ('AZ-NAS', '50', '5', 2, true, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli faiz xərcləri yaradan öhdəliklər", "en": "Short-term interest-bearing liabilities", "ru": "Краткосрочные процентные обязательства"}'::jsonb),
  ('AZ-NAS', '501', '50', 3, false, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli bank kreditləri", "en": "Short-term bank loans", "ru": "Краткосрочные банковские кредиты"}'::jsonb),
  ('AZ-NAS', '502', '50', 3, false, 'liability', 'credit', 'balance', '{"az": "İşçilər üçün qısamüddətli bank kreditləri", "en": "Short-term bank loans for employees", "ru": "Краткосрочные банковские кредиты для работников"}'::jsonb),
  ('AZ-NAS', '503', '50', 3, false, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli konvertasiya olunan istiqrazlar", "en": "Short-term convertible bonds", "ru": "Краткосрочные конвертируемые облигации"}'::jsonb),
  ('AZ-NAS', '504', '50', 3, false, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli borclar", "en": "Short-term borrowings", "ru": "Краткосрочные займы"}'::jsonb),
  ('AZ-NAS', '505', '50', 3, false, 'liability', 'credit', 'balance', '{"az": "Geri alınan məhdud tədavül müddətli imtiyazlı səhmlər (qısamüddətli)", "en": "Redeemable preference shares with limited term (short-term)", "ru": "Выкупаемые привилегированные акции с ограниченным сроком обращения (краткосрочные)"}'::jsonb),
  ('AZ-NAS', '506', '50', 3, false, 'liability', 'credit', 'balance', '{"az": "Törəmə (asılı) müəssisələrə qısamüddətli faiz xərcləri yaradan öhdəliklər", "en": "Short-term interest-bearing liabilities to subsidiaries (associates)", "ru": "Краткосрочные процентные обязательства перед дочерними (зависимыми) предприятиями"}'::jsonb),
  ('AZ-NAS', '507', '50', 3, false, 'liability', 'credit', 'balance', '{"az": "Digər qısamüddətli faiz xərcləri yaradan öhdəliklər", "en": "Other short-term interest-bearing liabilities", "ru": "Прочие краткосрочные процентные обязательства"}'::jsonb),
  ('AZ-NAS', '51', '5', 2, true, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli qiymətləndirilmiş öhdəliklər", "en": "Short-term provisions", "ru": "Краткосрочные оценочные обязательства"}'::jsonb),
  ('AZ-NAS', '511', '51', 3, false, 'liability', 'credit', 'balance', '{"az": "İşdən azad olma ilə bağlı qısamüddətli müavinətlər və öhdəliklər", "en": "Short-term termination benefits and obligations", "ru": "Краткосрочные пособия и обязательства в связи с увольнением"}'::jsonb),
  ('AZ-NAS', '512', '51', 3, false, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli zəmanət öhdəlikləri", "en": "Short-term warranty provisions", "ru": "Краткосрочные гарантийные обязательства"}'::jsonb),
  ('AZ-NAS', '513', '51', 3, false, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli hüquqi öhdəliklər", "en": "Short-term legal provisions", "ru": "Краткосрочные юридические обязательства"}'::jsonb),
  ('AZ-NAS', '514', '51', 3, false, 'liability', 'credit', 'balance', '{"az": "Mənfəətdə iştirak planı və müavinət planları", "en": "Profit-sharing and benefit plans", "ru": "Планы участия в прибыли и планы вознаграждений"}'::jsonb),
  ('AZ-NAS', '515', '51', 3, false, 'liability', 'credit', 'balance', '{"az": "Digər qısamüddətli qiymətləndirilmiş öhdəliklər", "en": "Other short-term provisions", "ru": "Прочие краткосрочные оценочные обязательства"}'::jsonb),
  ('AZ-NAS', '52', '5', 2, true, 'liability', 'credit', 'balance', '{"az": "Vergi və sair məcburi ödənişlər üzrə öhdəliklər", "en": "Tax and other mandatory payment liabilities", "ru": "Обязательства по налогам и прочим обязательным платежам"}'::jsonb),
  ('AZ-NAS', '521', '52', 3, false, 'liability', 'credit', 'balance', '{"az": "Vergi öhdəlikləri", "en": "Tax liabilities", "ru": "Налоговые обязательства"}'::jsonb),
  ('AZ-NAS', '522', '52', 3, false, 'liability', 'credit', 'balance', '{"az": "Sosial sığorta və təminat üzrə öhdəliklər", "en": "Social insurance and security liabilities", "ru": "Обязательства по социальному страхованию и обеспечению"}'::jsonb),
  ('AZ-NAS', '523', '52', 3, false, 'liability', 'credit', 'balance', '{"az": "Digər məcburi ödənişlər üzrə öhdəliklər", "en": "Other mandatory payment liabilities", "ru": "Обязательства по прочим обязательным платежам"}'::jsonb),
  ('AZ-NAS', '53', '5', 2, true, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli kreditor borcları", "en": "Short-term payables", "ru": "Краткосрочная кредиторская задолженность"}'::jsonb),
  ('AZ-NAS', '531', '53', 3, false, 'liability', 'credit', 'balance', '{"az": "Malsatan və podratçılara qısamüddətli kreditor borcları", "en": "Short-term payables to suppliers and contractors", "ru": "Краткосрочная кредиторская задолженность поставщикам и подрядчикам"}'::jsonb),
  ('AZ-NAS', '532', '53', 3, false, 'liability', 'credit', 'balance', '{"az": "Törəmə (asılı) müəssisələrə qısamüddətli kreditor borcları", "en": "Short-term payables to subsidiaries (associates)", "ru": "Краткосрочная кредиторская задолженность дочерним (зависимым) предприятиям"}'::jsonb),
  ('AZ-NAS', '533', '53', 3, false, 'liability', 'credit', 'balance', '{"az": "İşçi heyətinə qısamüddətli kreditor borcları", "en": "Short-term payables to employees", "ru": "Краткосрочная кредиторская задолженность персоналу"}'::jsonb),
  ('AZ-NAS', '534', '53', 3, false, 'liability', 'credit', 'balance', '{"az": "Dividendlərin ödənilməsi üzrə təsisçilərə kreditor borcları", "en": "Dividends payable to founders", "ru": "Кредиторская задолженность учредителям по выплате дивидендов"}'::jsonb),
  ('AZ-NAS', '535', '53', 3, false, 'liability', 'credit', 'balance', '{"az": "İcarə üzrə qısamüddətli kreditor borcları", "en": "Short-term lease payables", "ru": "Краткосрочная кредиторская задолженность по аренде"}'::jsonb),
  ('AZ-NAS', '536', '53', 3, false, 'liability', 'credit', 'balance', '{"az": "Tikinti müqavilələri üzrə qısamüddətli kreditor borcları", "en": "Short-term payables under construction contracts", "ru": "Краткосрочная кредиторская задолженность по договорам строительства"}'::jsonb),
  ('AZ-NAS', '537', '53', 3, false, 'liability', 'credit', 'balance', '{"az": "Faizlər üzrə qısamüddətli kreditor borcları", "en": "Short-term interest payables", "ru": "Краткосрочная кредиторская задолженность по процентам"}'::jsonb),
  ('AZ-NAS', '538', '53', 3, false, 'liability', 'credit', 'balance', '{"az": "Digər qısamüddətli kreditor borcları", "en": "Other short-term payables", "ru": "Прочая краткосрочная кредиторская задолженность"}'::jsonb),
  ('AZ-NAS', '54', '5', 2, true, 'liability', 'credit', 'balance', '{"az": "Sair qısamüddətli öhdəliklər", "en": "Other current liabilities", "ru": "Прочие краткосрочные обязательства"}'::jsonb),
  ('AZ-NAS', '541', '54', 3, false, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli pensiya öhdəlikləri", "en": "Short-term pension obligations", "ru": "Краткосрочные пенсионные обязательства"}'::jsonb),
  ('AZ-NAS', '542', '54', 3, false, 'liability', 'credit', 'balance', '{"az": "Gələcək hesabat dövrünün gəlirləri", "en": "Deferred income (next period)", "ru": "Доходы будущего отчётного периода"}'::jsonb),
  ('AZ-NAS', '543', '54', 3, false, 'liability', 'credit', 'balance', '{"az": "Alınmış qısamüddətli avanslar", "en": "Short-term advances received", "ru": "Полученные краткосрочные авансы"}'::jsonb),
  ('AZ-NAS', '544', '54', 3, false, 'liability', 'credit', 'balance', '{"az": "Qısamüddətli məqsədli maliyyələşmələr və daxilolmalar", "en": "Short-term targeted financing and receipts", "ru": "Краткосрочное целевое финансирование и поступления"}'::jsonb),
  ('AZ-NAS', '545', '54', 3, false, 'liability', 'credit', 'balance', '{"az": "Digər qısamüddətli öhdəliklər", "en": "Other current liabilities", "ru": "Прочие краткосрочные обязательства"}'::jsonb),
  ('AZ-NAS', '6', NULL, 1, true, 'revenue', 'credit', 'pnl', '{"az": "Gəlirlər", "en": "Income", "ru": "Доходы"}'::jsonb),
  ('AZ-NAS', '60', '6', 2, true, 'revenue', 'credit', 'pnl', '{"az": "Əsas əməliyyat gəliri", "en": "Main operating revenue", "ru": "Доход от основной деятельности"}'::jsonb),
  ('AZ-NAS', '601', '60', 3, false, 'revenue', 'credit', 'pnl', '{"az": "Satış", "en": "Sales", "ru": "Продажи"}'::jsonb),
  ('AZ-NAS', '602', '60', 3, false, 'contra', 'debit', 'pnl', '{"az": "Satılmış malların qaytarılması və ucuzlaşdırılması", "en": "Returns and allowances on goods sold", "ru": "Возврат и уценка проданных товаров"}'::jsonb),
  ('AZ-NAS', '603', '60', 3, false, 'contra', 'debit', 'pnl', '{"az": "Verilmiş güzəştlər", "en": "Discounts given", "ru": "Предоставленные скидки"}'::jsonb),
  ('AZ-NAS', '61', '6', 2, true, 'revenue', 'credit', 'pnl', '{"az": "Sair əməliyyat gəlirləri", "en": "Other operating income", "ru": "Прочие операционные доходы"}'::jsonb),
  ('AZ-NAS', '611', '61', 3, false, 'revenue', 'credit', 'pnl', '{"az": "Sair əməliyyat gəlirləri", "en": "Other operating income", "ru": "Прочие операционные доходы"}'::jsonb),
  ('AZ-NAS', '62', '6', 2, true, 'revenue', 'credit', 'pnl', '{"az": "Fəaliyyətin dayandırılmasından mənfəətlər", "en": "Gains from discontinued operations", "ru": "Прибыль от прекращения деятельности"}'::jsonb),
  ('AZ-NAS', '621', '62', 3, false, 'revenue', 'credit', 'pnl', '{"az": "Fəaliyyətin dayandırılmasından mənfəətlər", "en": "Gains from discontinued operations", "ru": "Прибыль от прекращения деятельности"}'::jsonb),
  ('AZ-NAS', '63', '6', 2, true, 'revenue', 'credit', 'pnl', '{"az": "Maliyyə gəlirləri", "en": "Finance income", "ru": "Финансовые доходы"}'::jsonb),
  ('AZ-NAS', '631', '63', 3, false, 'revenue', 'credit', 'pnl', '{"az": "Maliyyə gəlirləri", "en": "Finance income", "ru": "Финансовые доходы"}'::jsonb),
  ('AZ-NAS', '64', '6', 2, true, 'revenue', 'credit', 'pnl', '{"az": "Fövqəladə gəlirlər", "en": "Extraordinary income", "ru": "Чрезвычайные доходы"}'::jsonb),
  ('AZ-NAS', '641', '64', 3, false, 'revenue', 'credit', 'pnl', '{"az": "Fövqəladə gəlirlər", "en": "Extraordinary income", "ru": "Чрезвычайные доходы"}'::jsonb),
  ('AZ-NAS', '7', NULL, 1, true, 'expense', 'debit', 'pnl', '{"az": "Xərclər", "en": "Expenses", "ru": "Расходы"}'::jsonb),
  ('AZ-NAS', '70', '7', 2, true, 'expense', 'debit', 'pnl', '{"az": "Satışın maya dəyəri", "en": "Cost of sales", "ru": "Себестоимость продаж"}'::jsonb),
  ('AZ-NAS', '701', '70', 3, false, 'expense', 'debit', 'pnl', '{"az": "Satışın maya dəyəri", "en": "Cost of sales", "ru": "Себестоимость продаж"}'::jsonb),
  ('AZ-NAS', '71', '7', 2, true, 'expense', 'debit', 'pnl', '{"az": "Kommersiya xərcləri", "en": "Selling (commercial) expenses", "ru": "Коммерческие расходы"}'::jsonb),
  ('AZ-NAS', '711', '71', 3, false, 'expense', 'debit', 'pnl', '{"az": "Kommersiya xərcləri", "en": "Selling (commercial) expenses", "ru": "Коммерческие расходы"}'::jsonb),
  ('AZ-NAS', '72', '7', 2, true, 'expense', 'debit', 'pnl', '{"az": "İnzibati xərclər", "en": "Administrative expenses", "ru": "Административные расходы"}'::jsonb),
  ('AZ-NAS', '721', '72', 3, false, 'expense', 'debit', 'pnl', '{"az": "İnzibati xərclər", "en": "Administrative expenses", "ru": "Административные расходы"}'::jsonb),
  ('AZ-NAS', '73', '7', 2, true, 'expense', 'debit', 'pnl', '{"az": "Sair əməliyyat xərcləri", "en": "Other operating expenses", "ru": "Прочие операционные расходы"}'::jsonb),
  ('AZ-NAS', '731', '73', 3, false, 'expense', 'debit', 'pnl', '{"az": "Sair əməliyyat xərcləri", "en": "Other operating expenses", "ru": "Прочие операционные расходы"}'::jsonb),
  ('AZ-NAS', '74', '7', 2, true, 'expense', 'debit', 'pnl', '{"az": "Fəaliyyətin dayandırılmasından zərərlər", "en": "Losses from discontinued operations", "ru": "Убытки от прекращения деятельности"}'::jsonb),
  ('AZ-NAS', '741', '74', 3, false, 'expense', 'debit', 'pnl', '{"az": "Fəaliyyətin dayandırılmasından zərərlər", "en": "Losses from discontinued operations", "ru": "Убытки от прекращения деятельности"}'::jsonb),
  ('AZ-NAS', '75', '7', 2, true, 'expense', 'debit', 'pnl', '{"az": "Maliyyə xərcləri", "en": "Finance costs", "ru": "Финансовые расходы"}'::jsonb),
  ('AZ-NAS', '751', '75', 3, false, 'expense', 'debit', 'pnl', '{"az": "Maliyyə xərcləri", "en": "Finance costs", "ru": "Финансовые расходы"}'::jsonb),
  ('AZ-NAS', '76', '7', 2, true, 'expense', 'debit', 'pnl', '{"az": "Fövqəladə xərclər", "en": "Extraordinary expenses", "ru": "Чрезвычайные расходы"}'::jsonb),
  ('AZ-NAS', '761', '76', 3, false, 'expense', 'debit', 'pnl', '{"az": "Fövqəladə xərclər", "en": "Extraordinary expenses", "ru": "Чрезвычайные расходы"}'::jsonb),
  ('AZ-NAS', '8', NULL, 1, true, 'equity', 'credit', 'pnl', '{"az": "Mənfəətlər (zərərlər)", "en": "Profits (losses)", "ru": "Прибыли (убытки)"}'::jsonb),
  ('AZ-NAS', '80', '8', 2, true, 'equity', 'credit', 'pnl', '{"az": "Ümumi mənfəət (zərər)", "en": "Gross profit (loss)", "ru": "Валовая прибыль (убыток)"}'::jsonb),
  ('AZ-NAS', '801', '80', 3, false, 'equity', 'credit', 'pnl', '{"az": "Ümumi mənfəət (zərər)", "en": "Gross profit (loss)", "ru": "Валовая прибыль (убыток)"}'::jsonb),
  ('AZ-NAS', '81', '8', 2, true, 'equity', 'credit', 'pnl', '{"az": "Asılı və birgə müəssisələrin mənfəətlərində (zərərlərində) pay", "en": "Share of profit (loss) of associates and joint ventures", "ru": "Доля в прибыли (убытке) ассоциированных и совместных предприятий"}'::jsonb),
  ('AZ-NAS', '811', '81', 3, false, 'equity', 'credit', 'pnl', '{"az": "Asılı və birgə müəssisələrin mənfəətlərində (zərərlərində) pay", "en": "Share of profit (loss) of associates and joint ventures", "ru": "Доля в прибыли (убытке) ассоциированных и совместных предприятий"}'::jsonb),
  ('AZ-NAS', '9', NULL, 1, true, 'expense', 'debit', 'pnl', '{"az": "Mənfəət vergisi", "en": "Profit tax", "ru": "Налог на прибыль"}'::jsonb),
  ('AZ-NAS', '90', '9', 2, true, 'expense', 'debit', 'pnl', '{"az": "Mənfəət vergisi", "en": "Profit tax", "ru": "Налог на прибыль"}'::jsonb),
  ('AZ-NAS', '901', '90', 3, false, 'expense', 'debit', 'pnl', '{"az": "Cari mənfəət vergisi üzrə xərclər", "en": "Current profit tax expense", "ru": "Расходы по текущему налогу на прибыль"}'::jsonb),
  ('AZ-NAS', '902', '90', 3, false, 'expense', 'debit', 'pnl', '{"az": "Təxirə salınmış mənfəət vergisi üzrə xərclər", "en": "Deferred profit tax expense", "ru": "Расходы по отложенному налогу на прибыль"}'::jsonb)
ON CONFLICT (template_code, code) DO UPDATE
  SET parent_code = EXCLUDED.parent_code, level = EXCLUDED.level, is_group = EXCLUDED.is_group,
      account_type = EXCLUDED.account_type, normal_side = EXCLUDED.normal_side,
      statement = EXCLUDED.statement, name_i18n = EXCLUDED.name_i18n;
-- END AZ-NAS accounts
