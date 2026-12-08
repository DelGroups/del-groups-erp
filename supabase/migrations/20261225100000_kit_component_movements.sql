-- KIT-1: combined products (kits) and opening-balance stock.
--
-- 1. A kit sale (products.is_composite + product_bom) already takes its components out of warehouse_stocks
--    (merge_stock_demand) and out of their FIFO layers (fifo_deplete_sale_item), but its stock_movements row
--    was written for the kit itself, so the components' stock history and reports missed every kit sale.
--    Posting (handle_sales_posted_inventory) and the reversal used by cancel and amend
--    (_reverse_sales_invoice_posting) now write one movement per component (line quantity x BOM quantity)
--    and none for the kit. Date changes (_date_change_stock_moves, _stock_events) already read both shapes, so
--    older kit movements keep working. Transfers already refuse a kit ("transfer its components").
-- 2. stock_integrity_report() gains a read-only 'fifo_mismatch' kind: the warehouse rows of a product against
--    what its FIFO layers still hold. It shows on Settings > Stock integrity and in the accounting guard (E1).
-- 3. inventory_initial_balance_conflicts(document): the lines of an opening balance whose product already has
--    stock in the document's warehouse. Posting an opening balance used to ADD its quantity on top of that
--    stock (with a FIFO layer only for the added part); the post action now refuses such a document and names
--    the products (a stock receipt adds, an inventory count corrects).

CREATE OR REPLACE FUNCTION public.handle_sales_posted_inventory()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_li JSONB;
  v_line_demand JSONB;
  v_lkey TEXT;
  v_lpid UUID;
  v_lchk RECORD;
  v_items JSONB := '[]'::jsonb;
  v_stock_demand JSONB := '{}'::jsonb;
  v_line RECORD;
BEGIN
  IF NEW.status IS DISTINCT FROM 'posted' THEN
    RETURN NEW;
  END IF;

  IF COALESCE(OLD.status, '') = 'posted' THEN
    RETURN NEW;
  END IF;

  IF OLD.inventory_deducted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'product_id', si.product_id,
        'quantity', si.quantity,
        'warehouse_id', si.warehouse_id,
        'polywood_sale_mode', si.polywood_sale_mode,
        'polywood_length_m', si.polywood_length_m,
        'skip_stock', (si.polywood_sale_mode IS NOT NULL AND btrim(si.polywood_sale_mode) <> ''),
        -- LOT-3: the line and its chosen lots.
        'id', si.id,
        'lots', si.lots
      )
      ORDER BY si.id
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM public.sale_items si
  WHERE si.sale_id = NEW.id;

  IF jsonb_array_length(v_items) = 0 THEN
    RETURN NEW;
  END IF;

  v_stock_demand := public.build_and_validate_sale_stock_demand(v_items);

  -- LOT-3: the chosen lots of every line are checked before any stock moves.
  FOR v_lchk IN
    SELECT si.product_id, public._lot_wh(si.warehouse_id) AS wh, si.quantity, si.lots
    FROM public.sale_items si
    WHERE si.sale_id = NEW.id AND jsonb_typeof(si.lots) = 'array' AND jsonb_array_length(si.lots) > 0
      AND (si.polywood_sale_mode IS NULL OR btrim(si.polywood_sale_mode) = '')
  LOOP
    PERFORM public._lot_check_choice(v_lchk.product_id, v_lchk.wh, v_lchk.quantity, v_lchk.lots);
  END LOOP;
  -- LOT-3: each line out in its lot context (its chosen lots, else FEFO; a kit's components FEFO).
  -- The totals are the same as apply_sale_stock_decrement(v_stock_demand), line by line.
  FOR v_li IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    CONTINUE WHEN COALESCE((v_li->>'skip_stock')::boolean, false);
    v_line_demand := public.build_and_validate_sale_stock_demand(jsonb_build_array(v_li));
    FOR v_lkey IN SELECT jsonb_object_keys(COALESCE(v_line_demand, '{}'::jsonb)) LOOP
      v_lpid := split_part(v_lkey, ':', 1)::uuid;
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'sale', 'doc_id', NEW.id, 'doc_line_id', v_li->>'id', 'doc_no', NEW.doc_no, 'product_id', v_lpid,
        'counterparty_type', 'customer', 'counterparty_id', NEW.customer_id)
        || CASE WHEN v_lpid::text = v_li->>'product_id' AND jsonb_typeof(v_li->'lots') = 'array'
                THEN jsonb_build_object('lots', v_li->'lots') ELSE '{}'::jsonb END);
      PERFORM public.stock_move_key(v_lkey, -COALESCE((v_line_demand->>v_lkey)::numeric, 0), true);
      PERFORM public.lot_ctx_end();
    END LOOP;
  END LOOP;

  -- KIT-1: one movement per stocked product. A kit line (is_composite, as merge_stock_demand explodes it for
  -- warehouse_stocks) writes a movement for each component (line quantity × BOM quantity), never for the kit.
  FOR v_line IN
    SELECT
      si.id,
      COALESCE(k.component_product_id, si.product_id) AS product_id,
      si.quantity * COALESCE(k.quantity, 1) AS quantity,
      si.warehouse_id,
      CASE WHEN k.component_product_id IS NULL THEN si.unit ELSE c.unit END AS unit,
      CASE WHEN k.component_product_id IS NULL THEN p.name ELSE format('%s (%s)', c.name, p.name) END AS product_name
    FROM public.sale_items si
    LEFT JOIN public.products p ON p.id = si.product_id
    LEFT JOIN public.product_bom k ON COALESCE(p.is_composite, false) AND k.parent_product_id = si.product_id
    LEFT JOIN public.products c ON c.id = k.component_product_id
    WHERE si.sale_id = NEW.id
      AND si.product_id IS NOT NULL
      AND COALESCE(si.quantity, 0) > 0
      AND (si.polywood_sale_mode IS NULL OR btrim(si.polywood_sale_mode) = '')
      AND NOT COALESCE(p.is_service, false)
      AND NOT COALESCE(c.is_service, false)
    ORDER BY si.id, k.component_product_id
  LOOP
    INSERT INTO public.stock_movements (
      product_id,
      warehouse_id,
      movement_type,
      quantity,
      unit,
      reference_type,
      reference_id,
      source_line_id,
      description,
      created_by
    )
    VALUES (
      v_line.product_id,
      v_line.warehouse_id,
      'out',
      v_line.quantity,
      COALESCE(v_line.unit, 'Ədəd'),
      'sale',
      NEW.id,
      v_line.id,
      format('Satış fakturası %s — %s', COALESCE(NEW.doc_no, NEW.id::text), COALESCE(v_line.product_name, '')),
      auth.uid()
    );
  END LOOP;

  NEW.inventory_deducted_at := NOW();
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public._reverse_sales_invoice_posting(p_sale_id uuid, p_label text, p_reason text, p_keep_cash boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_label    TEXT := p_label;
  v_reason   TEXT := p_reason;
  v_line     RECORD;
  v_demand   JSONB := '{}'::jsonb;
  v_key      TEXT;
  v_units    NUMERIC;
  v_cash     INTEGER := 0;
  v_journals INTEGER := 0;
BEGIN
  -- 1. Stock lines (not dimensional, not services): give the quantity back,
  --    exploding kits through their BOM exactly as posting did.
  FOR v_line IN
    SELECT si.id, si.product_id, si.quantity, si.warehouse_id, si.unit, p.name AS product_name
    FROM public.sale_items si
    JOIN public.products p ON p.id = si.product_id
    WHERE si.sale_id = p_sale_id
      AND COALESCE(si.quantity, 0) > 0
      AND NULLIF(btrim(si.polywood_sale_mode), '') IS NULL
      AND COALESCE(si.sale_item_type, 'standard') <> 'service'
      AND NOT COALESCE(p.is_service, false)
  LOOP
    -- Back into the line's warehouse (fix F3); kits through their components.
    v_demand := public._stock_demand_add(v_demand, v_line.product_id, v_line.warehouse_id, v_line.quantity);
  END LOOP;

  -- KIT-1: the movements mirror posting: a kit line comes back as its components (quantity × BOM quantity).
  INSERT INTO public.stock_movements (
    product_id, warehouse_id, movement_type, quantity, unit,
    reference_type, reference_id, source_line_id, description, created_by
  )
  SELECT COALESCE(k.component_product_id, si.product_id), si.warehouse_id, 'in', si.quantity * COALESCE(k.quantity, 1),
         COALESCE(CASE WHEN k.component_product_id IS NULL THEN si.unit ELSE c.unit END, 'Ədəd'), 'sale_void', p_sale_id, si.id,
         format('Ləğv: satış fakturası %s — %s', v_label,
                COALESCE(CASE WHEN k.component_product_id IS NULL THEN p.name ELSE format('%s (%s)', c.name, p.name) END, '')),
         auth.uid()
  FROM public.sale_items si
  JOIN public.products p ON p.id = si.product_id
  LEFT JOIN public.product_bom k ON COALESCE(p.is_composite, false) AND k.parent_product_id = si.product_id
  LEFT JOIN public.products c ON c.id = k.component_product_id
  WHERE si.sale_id = p_sale_id
    AND COALESCE(si.quantity, 0) > 0
    AND NULLIF(btrim(si.polywood_sale_mode), '') IS NULL
    AND COALESCE(si.sale_item_type, 'standard') <> 'service'
    AND NOT COALESCE(p.is_service, false)
    AND NOT COALESCE(c.is_service, false)
  ORDER BY si.id, k.component_product_id;

  FOR v_key IN SELECT jsonb_object_keys(v_demand)
  LOOP
    -- LOT-3: back to the lots the sale took.
    PERFORM public.lot_ctx_begin(jsonb_build_object(
      'doc_type', 'sale', 'doc_id', p_sale_id, 'product_id', split_part(v_key, ':', 1), 'mode', 'reverse',
      'counterparty_type', 'customer', 'counterparty_id', (SELECT customer_id FROM public.sales WHERE id = p_sale_id),
      'reverse_of', jsonb_build_object('doc_type', 'sale', 'doc_id', p_sale_id)));
    PERFORM public.stock_move_key(v_key, (v_demand->>v_key)::numeric, false);
    PERFORM public.lot_ctx_end();
  END LOOP;

  -- 2. Dimensional (Polywood) lines: put the cut pieces back.
  FOR v_line IN
    SELECT si.*, COALESCE(p.full_sheet_length_m, p.base_length, 4) AS sheet_length_m
    FROM public.sale_items si
    JOIN public.products p ON p.id = si.product_id
    WHERE si.sale_id = p_sale_id
      AND NULLIF(btrim(si.polywood_sale_mode), '') IS NOT NULL
  LOOP
    IF v_line.polywood_cut_details IS NOT NULL THEN
      PERFORM public.rollback_mixed_dimensional_sale(v_line.id);
      IF v_line.warehouse_id IS NOT NULL THEN
        UPDATE public.products
        SET stock = (
          SELECT COALESCE(SUM(length_m), 0)
          FROM public.polywood_pieces
          WHERE product_id = v_line.product_id
            AND status = 'available'
        )
        WHERE id = v_line.product_id;
      END IF;
    ELSE
      -- Sold before piece tracking: restore the metres.
      v_units := CASE
        WHEN v_line.polywood_sale_mode = 'full_sheet'
          THEN COALESCE(v_line.quantity, 0) * v_line.sheet_length_m
        WHEN v_line.sale_item_type = 'dimensional'
          THEN COALESCE(v_line.polywood_length_m, v_line.quantity, 0) * GREATEST(COALESCE(v_line.piece_count, 1), 1)
        ELSE COALESCE(v_line.polywood_length_m, v_line.quantity, 0)
      END;
      IF v_units > 0 THEN
        UPDATE public.products SET stock = COALESCE(stock, 0) + v_units WHERE id = v_line.product_id;
      END IF;
    END IF;
  END LOOP;

  -- 3. FIFO: give consumed quantities back to their layers.
  UPDATE public.inventory_batches b
  SET remaining_qty = b.remaining_qty + c.qty
  FROM (
    SELECT batch_id, SUM(quantity) AS qty
    FROM public.inventory_batch_consumptions
    WHERE sale_id = p_sale_id AND batch_id IS NOT NULL
    GROUP BY batch_id
  ) c
  WHERE b.id = c.batch_id;

  DELETE FROM public.inventory_batch_consumptions WHERE sale_id = p_sale_id;
  UPDATE public.sale_items SET cogs_amount = 0 WHERE sale_id = p_sale_id;

  -- 4. Cash received for the invoice (and paid additional expenses).
  IF NOT p_keep_cash THEN
    v_cash := public.reverse_document_cash_transactions('sale', p_sale_id, v_label, v_reason);
  END IF;

  -- 5. Pending warehouse slips for the invoice are void with it.
  DELETE FROM public.warehouse_slips
  WHERE source_type = 'sale' AND source_document_id = p_sale_id;

  -- 6. Invoice and COGS journals.
  v_journals := public.reverse_document_journals(p_sale_id, v_reason);

  RETURN jsonb_build_object('cash_reversed', v_cash, 'journals_reversed', v_journals);
END;
$function$;

CREATE OR REPLACE FUNCTION public.stock_integrity_report()
 RETURNS TABLE(issue text, product_id uuid, product_code text, product_name text, details text, fixable boolean, stock_before numeric, stock_after numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public._stock_integrity_authorize();

  RETURN QUERY
  WITH
  default_wh AS (SELECT public.stock_default_warehouse() AS id),
  ws AS (
    SELECT
      w.product_id,
      COUNT(*)                                       AS n_rows,
      COUNT(*) FILTER (WHERE w.warehouse_id IS NULL) AS null_rows,
      COALESCE(SUM(w.current_stock), 0)              AS total,
      COALESCE(SUM(w.current_stock) FILTER (WHERE w.warehouse_id IS NULL), 0) AS null_total
    FROM public.warehouse_stocks w
    GROUP BY w.product_id
  ),
  pieces AS (
    SELECT pp.product_id, ROUND(COALESCE(SUM(pp.length_m), 0), 3) AS metres, COUNT(*) AS n
    FROM public.polywood_pieces pp
    WHERE pp.status = 'available'
    GROUP BY pp.product_id
  ),
  p AS (
    SELECT
      pr.id, pr.code, pr.name, pr.stock, pr.category, pr.category_id, pr.subcategory, pr.sub_category_id, pr.barcode,
      COALESCE(pr.is_service, FALSE)   AS svc,
      COALESCE(pr.is_composite, FALSE) AS comp,
      pr.inventory_mode = 'polywood'   AS metric
    FROM public.products pr
  ),
  -- KIT-1: what the FIFO layers still hold, per product (all warehouses).
  fifo AS (
    SELECT b.product_id, COALESCE(SUM(b.remaining_qty), 0) AS remaining, COUNT(*) AS n
    FROM public.inventory_batches b
    GROUP BY b.product_id
  ),
  same_name AS (
    SELECT p.id, p.stock, lower(btrim(p.name)) AS name_key,
           COUNT(*) OVER (PARTITION BY lower(btrim(p.name))) AS n_same
    FROM p
    WHERE NOT p.svc AND NOT p.comp
      AND NULLIF(btrim(COALESCE(p.name, '')), '') IS NOT NULL
  ),
  issues AS (
    SELECT p.id, 'service_or_composite'::text AS issue,
           CASE WHEN p.svc THEN 'service' ELSE 'composite' END AS details,
           FALSE AS fixable, NULL::numeric AS before, NULL::numeric AS after
    FROM p WHERE p.svc OR p.comp

    UNION ALL
    SELECT p.id, 'no_stock_row', 'products.stock = ' || COALESCE(p.stock, 0), FALSE, NULL, NULL
    FROM p LEFT JOIN ws ON ws.product_id = p.id
    WHERE NOT p.svc AND NOT p.comp AND NOT p.metric AND ws.product_id IS NULL

    UNION ALL
    SELECT p.id,
           CASE WHEN (SELECT id FROM default_wh) IS NOT NULL THEN 'null_warehouse_row' ELSE 'null_row_no_default' END,
           'stock without warehouse = ' || ws.null_total,
           (SELECT id FROM default_wh) IS NOT NULL, NULL, NULL
    FROM p JOIN ws ON ws.product_id = p.id
    WHERE NOT p.svc AND NOT p.comp AND NOT p.metric AND ws.null_rows > 0

    UNION ALL
    SELECT p.id, 'total_mismatch',
           format('products.stock = %s, warehouses sum = %s', COALESCE(p.stock, 0), ws.total),
           TRUE, COALESCE(p.stock, 0), ws.total
    FROM p JOIN ws ON ws.product_id = p.id
    WHERE NOT p.svc AND NOT p.comp AND NOT p.metric
      AND abs(COALESCE(p.stock, 0) - ws.total) > 0.0005
      AND EXISTS (SELECT 1 FROM public.warehouse_stocks w WHERE w.product_id = p.id AND COALESCE(w.current_stock, 0) <> 0)

    UNION ALL
    SELECT p.id, 'stock_only_in_list',
           format('products.stock = %s, every warehouse row = 0', p.stock),
           TRUE, COALESCE(p.stock, 0), 0::numeric
    FROM p JOIN ws ON ws.product_id = p.id
    WHERE NOT p.svc AND NOT p.comp AND NOT p.metric
      AND COALESCE(p.stock, 0) <> 0
      AND NOT EXISTS (
        SELECT 1 FROM public.warehouse_stocks w
        WHERE w.product_id = p.id AND COALESCE(w.current_stock, 0) <> 0
      )

    UNION ALL
    SELECT p.id, 'polywood_mismatch',
           format('products.stock = %s m, available pieces = %s m', COALESCE(p.stock, 0), COALESCE(pc.metres, 0)),
           FALSE, COALESCE(p.stock, 0), pc.metres
    FROM p LEFT JOIN pieces pc ON pc.product_id = p.id
    WHERE p.metric AND NOT p.svc AND NOT p.comp
      AND COALESCE(pc.n, 0) > 0
      AND abs(COALESCE(p.stock, 0) - pc.metres) > 0.0005

    UNION ALL
    SELECT p.id, 'polywood_no_pieces', format('products.stock = %s m', p.stock), FALSE, NULL, NULL
    FROM p LEFT JOIN pieces pc ON pc.product_id = p.id
    WHERE p.metric AND NOT p.svc AND NOT p.comp
      AND COALESCE(p.stock, 0) <> 0 AND COALESCE(pc.n, 0) = 0

    UNION ALL
    SELECT p.id, 'subcategory_lost', 'sub_categories.name = ' || sc.name, TRUE, NULL, NULL
    FROM p JOIN public.sub_categories sc ON sc.id = p.sub_category_id
    WHERE NULLIF(btrim(COALESCE(p.subcategory, '')), '') IS NULL

    UNION ALL
    SELECT p.id, 'category_text_differs',
           format('category_id → %s, text = %s', COALESCE(pc.name, c.name), COALESCE(p.category, '∅')),
           FALSE, NULL, NULL
    FROM p
    JOIN public.categories c ON c.id = p.category_id
    LEFT JOIN public.categories pc ON pc.id = c.parent_id
    WHERE lower(btrim(COALESCE(pc.name, c.name))) <> lower(btrim(COALESCE(p.category, '')))

    UNION ALL
    SELECT p.id, 'no_category', '', FALSE, NULL, NULL
    FROM p
    WHERE NOT p.svc AND NOT p.comp
      AND p.category_id IS NULL
      AND NULLIF(btrim(COALESCE(p.category, '')), '') IS NULL

    UNION ALL
    SELECT p.id, 'duplicate_code', 'code = ' || p.code, FALSE, NULL, NULL
    FROM p
    WHERE p.code IS NOT NULL
      AND (SELECT COUNT(*) FROM public.products o WHERE lower(btrim(o.code)) = lower(btrim(p.code))) > 1

    UNION ALL
    SELECT p.id, 'duplicate_barcode', 'barcode = ' || p.barcode, FALSE, NULL, NULL
    FROM p
    WHERE NULLIF(btrim(COALESCE(p.barcode, '')), '') IS NOT NULL
      AND (SELECT COUNT(*) FROM public.products o WHERE btrim(o.barcode) = btrim(p.barcode)) > 1

    -- KIT-1: the warehouse rows and the FIFO layers disagree (stock without cost, or cost without stock).
    -- Never fixed automatically: a count or an opening balance decides which side is right.
    UNION ALL
    SELECT p.id, 'fifo_mismatch',
           format('warehouses sum = %s, FIFO layers = %s', COALESCE(ws.total, 0), COALESCE(f.remaining, 0)),
           FALSE, COALESCE(ws.total, 0), COALESCE(f.remaining, 0)
    FROM p
    LEFT JOIN ws ON ws.product_id = p.id
    LEFT JOIN fifo f ON f.product_id = p.id
    WHERE NOT p.svc AND NOT p.comp AND NOT p.metric
      AND (ws.product_id IS NOT NULL OR f.product_id IS NOT NULL)
      AND abs(COALESCE(ws.total, 0) - COALESCE(f.remaining, 0)) > 0.0005

    -- Fix F4: the same name on several stockable products (never fixed automatically).
    -- details carries the group key, stock_before the product's stock, for the page.
    UNION ALL
    SELECT n.id, 'duplicate_name', 'name = ' || n.name_key, FALSE, COALESCE(n.stock, 0), NULL
    FROM same_name n
    WHERE n.n_same > 1
  )
  SELECT i.issue, i.id, pr.code, pr.name, i.details, i.fixable, i.before, i.after
  FROM issues i
  JOIN public.products pr ON pr.id = i.id
  -- duplicate_name: the products of one name next to each other.
  ORDER BY i.issue, CASE WHEN i.issue = 'duplicate_name' THEN i.details END, pr.name, pr.code;
END;
$function$;

-- The opening-balance tables belong to the inventory module: a tenant without it gets no check (the post
-- action treats a missing function as "nothing to check").
DO $kit$
BEGIN
  IF to_regclass('public.inventory_initial_balances') IS NOT NULL
     AND to_regclass('public.inventory_initial_balance_items') IS NOT NULL THEN
    EXECUTE $ddl$
CREATE OR REPLACE FUNCTION public.inventory_initial_balance_conflicts(p_document_id uuid)
 RETURNS TABLE(line_no integer, product_id uuid, product_name text, warehouse_id uuid, current_stock numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT i.line_no::integer, i.product_id, COALESCE(p.name, i.product_name), d.warehouse_id, round(w.current_stock, 3)
  FROM public.inventory_initial_balances d
  JOIN public.inventory_initial_balance_items i ON i.document_id = d.id
  JOIN public.products p ON p.id = i.product_id
  JOIN public.warehouse_stocks w ON w.product_id = i.product_id AND w.warehouse_id = d.warehouse_id
  WHERE d.id = p_document_id
    AND COALESCE(d.entry_type, 'opening_balance') = 'opening_balance'
    AND COALESCE(p.inventory_mode, '') <> 'polywood'
    AND NOT COALESCE(i.is_metric, false)
    AND COALESCE(w.current_stock, 0) > 0.0005
  ORDER BY i.line_no;
$function$
    $ddl$;
    EXECUTE $ddl$COMMENT ON FUNCTION public.inventory_initial_balance_conflicts(uuid) IS
  'KIT-1: opening-balance lines whose product already has stock in the document warehouse (posting would add on top).'$ddl$;
    EXECUTE $ddl$REVOKE ALL ON FUNCTION public.inventory_initial_balance_conflicts(uuid) FROM PUBLIC, anon, authenticated$ddl$;
    EXECUTE $ddl$GRANT EXECUTE ON FUNCTION public.inventory_initial_balance_conflicts(uuid) TO service_role$ddl$;
  END IF;
END
$kit$;
