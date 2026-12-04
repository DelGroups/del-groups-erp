-- FIX-4 one-off data correction (NOT a migration). Run by hand, as postgres (Supabase SQL editor),
-- only AFTER migration 20261219100000_fix4_polywood_fifo.sql is applied: block 2 calls its
-- public._inventory_count_fifo and block 3 its public._sale_polywood_line_cogs.
--
-- What it fixes (found 2026-12-04: GL 205.01 inventory_goods was 4,830.97 above the FIFO value):
--   * INV-2026-0003 (Polywood count, 2026-10-09): the journal moved 205.01 (+6,986.25 surplus,
--     -2,156.25 shortage) but no FIFO layer was created or consumed. The ledger is right (the pieces
--     really changed), so the layers are added: surplus lines get a layer at the line's unit cost,
--     shortage lines consume the oldest layers.
--   * Posted polywood sales whose lines were never costed (2 full_sheet sales on production): their
--     metres leave the FIFO layers and their COGS is posted, Dt cogs (701.01) / Kt inventory_goods
--     (205.01), on the invoice date, one journal per line.
--
-- Order: run block 1 (read only) and look at it. Then run blocks 2 and 3 inside ONE transaction:
--   BEGIN;  <block 2>  <block 3>  <block 4: check>  then COMMIT if the check is right, else ROLLBACK.
-- Every block raises (and changes nothing) when its part was already done, so a second run stops.
-- Block 5 is optional and commented out: it books the small difference between the count's GL shortage
-- (card cost) and the FIFO cost of the same metres, if Del wants the two to match to the cent.

-- ═══ 1. Preview (read only) ═════════════════════════════════════════════════

-- 1a. The count, its lines with a difference, and whether FIFO rows already exist for it.
SELECT ic.id, ic.document_number, ic.count_date, ic.status, ic.posted_at,
       ic.total_surplus_value, ic.total_shortage_value, ic.journal_entry_id
FROM public.inventory_counts ic
WHERE ic.document_number = 'INV-2026-0003';

SELECT p.code, p.name, p.inventory_mode, i.applied_qty, i.unit_cost, i.applied_value
FROM public.inventory_count_items i
JOIN public.inventory_counts ic ON ic.id = i.count_id
JOIN public.products p ON p.id = i.product_id
WHERE ic.document_number = 'INV-2026-0003' AND COALESCE(i.applied_qty, 0) <> 0
ORDER BY i.applied_qty DESC;

SELECT 'layers' AS kind, count(*) FROM public.inventory_batches b
  JOIN public.inventory_counts ic ON ic.id = b.document_id
  WHERE ic.document_number = 'INV-2026-0003' AND b.document_type = 'inventory_adjustment'
UNION ALL
SELECT 'consumptions', count(*) FROM public.inventory_batch_consumptions c
  JOIN public.inventory_counts ic ON ic.id = c.source_id
  WHERE ic.document_number = 'INV-2026-0003' AND c.source_type = 'inventory_adjustment';
-- Expected: 0 and 0.

-- 1b. Posted polywood sale lines with no FIFO consumption (expected: the 2 full_sheet sales), their metres,
--     and whether the invoice month is closed (a closed month makes block 3 stop; reopen it first).
SELECT s.id AS sale_id, s.doc_no, s.doc_date, s.status, s.total_cogs, s.cogs_journal_entry_id,
       si.id AS sale_item_id, p.code, si.polywood_sale_mode, si.quantity,
       public._sale_polywood_line_metres(si.id) AS metres,
       public.is_accounting_period_closed(s.doc_date) AS period_closed
FROM public.sale_items si
JOIN public.sales s ON s.id = si.sale_id
JOIN public.products p ON p.id = si.product_id
WHERE s.status = 'posted'
  AND NULLIF(btrim(si.polywood_sale_mode), '') IS NOT NULL
  AND COALESCE(si.quantity, 0) > 0
  AND NOT EXISTS (SELECT 1 FROM public.inventory_batch_consumptions c WHERE c.sale_item_id = si.id)
ORDER BY s.doc_date, s.doc_no;

-- 1c. Before: GL 205.01 against the FIFO value (uncovered consumptions have no layer, so they are not in it).
SELECT
  (SELECT COALESCE(SUM(jl.debit - jl.credit), 0)
   FROM public.journal_entry_lines jl
   JOIN public.chart_of_accounts c ON c.id = jl.coa_id
   WHERE c.code = public.gl_account_code_for_role('inventory_goods')) AS gl_inventory_goods,
  (SELECT COALESCE(SUM(remaining_qty * unit_cost), 0) FROM public.inventory_batches WHERE remaining_qty > 0) AS fifo_value;

-- ═══ 2. INV-2026-0003: the missing FIFO layers and consumptions ═════════════

DO $fix4_count$
DECLARE
  v_doc      public.inventory_counts%ROWTYPE;
  r          RECORD;
  v_value    NUMERIC;
  v_fifo_out NUMERIC := 0;
  v_gl_out   NUMERIC := 0;
BEGIN
  SELECT * INTO v_doc FROM public.inventory_counts WHERE document_number = 'INV-2026-0003' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FIX-4: INV-2026-0003 not found'; END IF;
  IF v_doc.status <> 'posted' THEN RAISE EXCEPTION 'FIX-4: INV-2026-0003 is %, not posted', v_doc.status; END IF;
  IF EXISTS (SELECT 1 FROM public.inventory_batches WHERE document_id = v_doc.id AND document_type = 'inventory_adjustment')
     OR EXISTS (SELECT 1 FROM public.inventory_batch_consumptions WHERE source_id = v_doc.id AND source_type = 'inventory_adjustment') THEN
    RAISE EXCEPTION 'FIX-4: INV-2026-0003 already has FIFO rows, nothing done';
  END IF;

  FOR r IN
    SELECT i.product_id, i.applied_qty, i.unit_cost, i.applied_value
    FROM public.inventory_count_items i
    WHERE i.count_id = v_doc.id AND COALESCE(i.applied_qty, 0) <> 0
    ORDER BY i.applied_qty DESC, i.product_id
  LOOP
    v_value := public._inventory_count_fifo(r.product_id, v_doc.id, 'inventory_adjustment', r.unit_cost, r.applied_qty);
    IF r.applied_qty < 0 THEN
      v_fifo_out := v_fifo_out - v_value;
      v_gl_out := v_gl_out - r.applied_value;
    END IF;
  END LOOP;

  -- The surplus layers sit at the count's time in the FIFO order.
  UPDATE public.inventory_batches
  SET created_at = COALESCE(v_doc.posted_at, v_doc.count_date::timestamptz)
  WHERE document_id = v_doc.id AND document_type = 'inventory_adjustment';

  RAISE NOTICE 'FIX-4 INV-2026-0003: shortage at FIFO cost %, in the GL % (difference %)',
    v_fifo_out, v_gl_out, ROUND(v_fifo_out - v_gl_out, 2);
END
$fix4_count$;

-- ═══ 3. Polywood sales never costed: FIFO out + COGS journal ═════════════════

DO $fix4_sales$
DECLARE
  r       RECORD;
  v_n     INTEGER := 0;
  v_total NUMERIC := 0;
  v_cogs  NUMERIC;
BEGIN
  FOR r IN
    SELECT si.id, s.doc_no
    FROM public.sale_items si
    JOIN public.sales s ON s.id = si.sale_id
    WHERE s.status = 'posted'
      AND NULLIF(btrim(si.polywood_sale_mode), '') IS NOT NULL
      AND COALESCE(si.quantity, 0) > 0
      AND NOT EXISTS (SELECT 1 FROM public.inventory_batch_consumptions c WHERE c.sale_item_id = si.id)
    ORDER BY s.doc_date, s.doc_no, si.id
  LOOP
    v_cogs := public._sale_polywood_line_cogs(r.id);
    v_n := v_n + 1;
    v_total := v_total + v_cogs;
    RAISE NOTICE 'FIX-4 sale % line %: COGS %', r.doc_no, r.id, v_cogs;
  END LOOP;
  IF v_n = 0 THEN
    RAISE EXCEPTION 'FIX-4: no uncosted polywood sale line left, nothing done';
  END IF;
  RAISE NOTICE 'FIX-4 sales: % line(s), COGS %', v_n, v_total;
END
$fix4_sales$;

-- ═══ 4. Check (same transaction, before COMMIT) ═════════════════════════════
-- difference = GL - FIFO. Expected after blocks 2 and 3: about 0.97 (the old rounding remainder) plus the
-- difference block 2 printed. Uncosted polywood lines left: 0.
SELECT gl, fifo, ROUND(gl - fifo, 2) AS difference,
       (SELECT count(*) FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
        WHERE s.status = 'posted' AND NULLIF(btrim(si.polywood_sale_mode), '') IS NOT NULL AND COALESCE(si.quantity, 0) > 0
          AND NOT EXISTS (SELECT 1 FROM public.inventory_batch_consumptions c WHERE c.sale_item_id = si.id)) AS uncosted_lines
FROM (
  SELECT
    (SELECT COALESCE(SUM(jl.debit - jl.credit), 0)
     FROM public.journal_entry_lines jl
     JOIN public.chart_of_accounts c ON c.id = jl.coa_id
     WHERE c.code = public.gl_account_code_for_role('inventory_goods')) AS gl,
    (SELECT COALESCE(SUM(remaining_qty * unit_cost), 0) FROM public.inventory_batches WHERE remaining_qty > 0)
    - (SELECT COALESCE(SUM(cogs_amount), 0) FROM public.inventory_batch_consumptions WHERE batch_id IS NULL) AS fifo
) t;
-- Note: "fifo" here subtracts consumptions with no layer (metres sold or counted short with no layer behind
-- them, valued at the card cost): they left the GL but there was no layer to take them from.

-- COMMIT;   -- or ROLLBACK;

-- ═══ 5. Optional: book the count's shortage difference (only if Del wants GL = FIFO to the cent) ═══
-- d = shortage at FIFO cost - shortage in the GL, as block 2 printed. d > 0: Dt inventory_shortage / Kt
-- inventory_goods; d < 0: the other way round. Dated on the count date; idempotent by its key.
-- DO $fix4_diff$
-- DECLARE
--   v_doc public.inventory_counts%ROWTYPE;
--   d NUMERIC := 0.00;  -- put the difference block 2 printed here
-- BEGIN
--   SELECT * INTO v_doc FROM public.inventory_counts WHERE document_number = 'INV-2026-0003';
--   IF EXISTS (SELECT 1 FROM public.journal_entries WHERE idempotency_key = 'fix4:inventory_count_diff:' || v_doc.id::text) THEN
--     RAISE EXCEPTION 'FIX-4: the difference was already booked';
--   END IF;
--   IF abs(d) < 0.01 THEN RAISE EXCEPTION 'FIX-4: no difference to book'; END IF;
--   PERFORM public.create_journal_entry(jsonb_build_object(
--     'document_type', 'inventory_count', 'document_id', v_doc.id,
--     'source_type', 'inventory_count', 'source_id', v_doc.id,
--     'idempotency_key', 'fix4:inventory_count_diff:' || v_doc.id::text,
--     'entry_date', v_doc.count_date,
--     'description', format('FIX-4: %s çatışmazlığı FIFO dəyərinə düzəliş', v_doc.document_number),
--     'lines', jsonb_build_array(
--       jsonb_build_object('account_code', public.gl_account_code_for_role(CASE WHEN d > 0 THEN 'inventory_shortage' ELSE 'inventory_goods' END),
--                          'debit', abs(d), 'credit', 0),
--       jsonb_build_object('account_code', public.gl_account_code_for_role(CASE WHEN d > 0 THEN 'inventory_goods' ELSE 'inventory_shortage' END),
--                          'debit', 0, 'credit', abs(d)))));
-- END
-- $fix4_diff$;
