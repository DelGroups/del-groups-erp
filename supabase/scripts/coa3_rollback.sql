-- COA-3 rollback: undo supabase/migrations/20261211100000_coa_national_chart.sql (not a migration).
--
-- Restores, from what the last completed run recorded:
--   journal line accounts (coa_migration_line_moves), cash account links (accounts.coa_id), roles,
--   every chart row as it was (code, name, type, parent, active, ...); removes the accounts the run
--   created and the roles it added. Then checks the trial balance per month and old code against
--   coa_migration_balances_before and stops (nothing kept) if any amount differs.
-- Refuses when the chart changed after the run in a way it cannot undo: a coa_remap_account after
-- the run, or journal lines posted since on an account the run created (they would be lost).
-- The posting functions read their accounts from roles, so after the rollback they post to the old
-- codes again. One statement: it all applies or nothing does. Run it in the SQL Editor.

DO $rollback$
DECLARE
  v_run public.coa_migration_runs%ROWTYPE;
  v_n int;
  v_moves int;
  v_bad text;
BEGIN
  SELECT * INTO v_run FROM public.coa_migration_runs
   WHERE completed_at IS NOT NULL AND reverted_at IS NULL
   ORDER BY started_at DESC LIMIT 1;
  IF v_run.id IS NULL THEN
    RAISE NOTICE 'COA-3 rollback: no applied run; nothing to do';
    RETURN;
  END IF;

  LOCK TABLE public.chart_of_accounts, public.journal_entry_lines, public.accounts, public.gl_account_roles IN SHARE ROW EXCLUSIVE MODE;

  IF EXISTS (SELECT 1 FROM public.coa_migration_log WHERE step = 'remap' AND created_at >= v_run.started_at) THEN
    RAISE EXCEPTION 'COA-3 rollback: coa_remap_account was used after the move; undo those remaps first';
  END IF;

  -- Accounts the run did not have before (created by the run, or a cash sub-account made since).
  DROP TABLE IF EXISTS pg_temp._coa3_new;
  CREATE TEMP TABLE _coa3_new ON COMMIT DROP AS
  SELECT c.id, c.code FROM public.chart_of_accounts c
   WHERE NOT EXISTS (SELECT 1 FROM public.coa_migration_undo u WHERE u.run_id = v_run.id AND u.kind = 'coa' AND u.key = c.id::text);

  SELECT string_agg(DISTINCT n.code, ', ') INTO v_bad
    FROM public.journal_entry_lines l
    JOIN _coa3_new n ON n.id = l.coa_id
   WHERE NOT EXISTS (SELECT 1 FROM public.coa_migration_line_moves m WHERE m.run_id = v_run.id AND m.line_id = l.id AND m.to_coa_id = l.coa_id);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COA-3 rollback: journal lines were posted after the move on account(s) %; move them with coa_remap_account to an old-code account first', v_bad;
  END IF;

  -- 1. Journal lines back to their old accounts.
  SELECT count(*) INTO v_moves FROM public.coa_migration_line_moves WHERE run_id = v_run.id;
  UPDATE public.journal_entry_lines l
     SET coa_id = m.from_coa_id
    FROM public.coa_migration_line_moves m
   WHERE m.run_id = v_run.id AND l.id = m.line_id AND l.coa_id = m.to_coa_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> v_moves THEN
    RAISE EXCEPTION 'COA-3 rollback: % of % moved lines are no longer where the move put them', v_moves - v_n, v_moves;
  END IF;

  -- 2. Cash accounts, roles.
  UPDATE public.accounts a
     SET coa_id = (u.before ->> 'coa_id')::uuid
    FROM public.coa_migration_undo u
   WHERE u.run_id = v_run.id AND u.kind = 'account' AND u.key = a.id::text;
  -- Accounts created after the move: back to the shared cash account they would have had.
  UPDATE public.accounts a
     SET coa_id = NULL
   WHERE a.coa_id IN (SELECT id FROM _coa3_new)
     AND NOT EXISTS (SELECT 1 FROM public.coa_migration_undo u WHERE u.run_id = v_run.id AND u.kind = 'account' AND u.key = a.id::text);

  DELETE FROM public.gl_account_roles g
   WHERE NOT EXISTS (SELECT 1 FROM public.coa_migration_undo u WHERE u.run_id = v_run.id AND u.kind = 'role' AND u.key = g.role_key);
  UPDATE public.gl_account_roles g
     SET coa_id = (u.before ->> 'coa_id')::uuid
    FROM public.coa_migration_undo u
   WHERE u.run_id = v_run.id AND u.kind = 'role' AND u.key = g.role_key AND g.coa_id IS DISTINCT FROM (u.before ->> 'coa_id')::uuid;

  -- Guard rule params (A9 / A10 old codes).
  IF to_regclass('public.guard_rules') IS NOT NULL THEN
    UPDATE public.guard_rules gr
       SET params = u.before -> 'params'
      FROM public.coa_migration_undo u
     WHERE u.run_id = v_run.id AND u.kind = 'guard_rule' AND u.key = gr.code;
  END IF;

  -- 3. Chart rows: the old ones as they were, the new ones removed (children first).
  UPDATE public.chart_of_accounts c
     SET parent_id = NULL
   WHERE c.id IN (SELECT id FROM _coa3_new) OR c.parent_id IN (SELECT id FROM _coa3_new);
  UPDATE public.chart_of_accounts c
     SET code = o.code, name = o.name, account_type = o.account_type, parent_id = o.parent_id,
         is_active = o.is_active, legacy_code = o.legacy_code, is_group = o.is_group,
         normal_side = o.normal_side, statement = o.statement, is_system = o.is_system,
         sort_order = o.sort_order, name_i18n = o.name_i18n
    FROM public.coa_migration_undo u,
         LATERAL jsonb_populate_record(NULL::public.chart_of_accounts, u.before) o
   WHERE u.run_id = v_run.id AND u.kind = 'coa' AND c.id = o.id;
  DELETE FROM public.chart_of_accounts c WHERE c.id IN (SELECT id FROM _coa3_new);

  UPDATE public.coa_migration_map SET applied_at = NULL, applied_by = NULL;
  UPDATE public.coa_migration_runs SET reverted_at = now(), reverted_by = auth.uid() WHERE id = v_run.id;
  INSERT INTO public.coa_migration_log (run_id, step, line_count, created_by)
  VALUES (v_run.id, 'rollback', v_moves, auth.uid());

  -- 4. The trial balance per month and old code must be what it was before the move.
  SELECT string_agg(format('%s %s: before %s/%s, now %s/%s', to_char(month, 'YYYY-MM'), code,
                           COALESCE(b_debit, 0), COALESCE(b_credit, 0), COALESCE(n_debit, 0), COALESCE(n_credit, 0)), '; ')
    INTO v_bad
    FROM (
      SELECT COALESCE(b.month, n.month) AS month, COALESCE(b.code, n.code) AS code,
             b.debit AS b_debit, b.credit AS b_credit, n.debit AS n_debit, n.credit AS n_credit
        FROM (SELECT month, code, debit, credit FROM public.coa_migration_balances_before WHERE run_id = v_run.id) b
        FULL JOIN (
          SELECT date_trunc('month', public.journal_entry_date(je))::date AS month, c.code,
                 sum(COALESCE(l.debit, 0)) AS debit, sum(COALESCE(l.credit, 0)) AS credit
            FROM public.journal_entry_lines l
            JOIN public.journal_entries je ON je.id = l.journal_entry_id
            JOIN public.chart_of_accounts c ON c.id = l.coa_id
           WHERE je.posted_at <= v_run.started_at
           GROUP BY 1, 2
        ) n ON n.month = b.month AND n.code = b.code
    ) x
   WHERE abs(COALESCE(b_debit, 0) - COALESCE(n_debit, 0)) + abs(COALESCE(b_credit, 0) - COALESCE(n_credit, 0)) > 0.005;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'COA-3 rollback: the trial balance differs from before the move: %', v_bad;
  END IF;

  RAISE NOTICE 'COA-3 rollback: done (% journal lines moved back)', v_moves;
END
$rollback$;
