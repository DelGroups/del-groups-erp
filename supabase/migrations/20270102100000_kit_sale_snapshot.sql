-- KIT-3: a posted kit sale keeps its own copy of the kit's composition, and a consignment settlement is a real sale.
--
-- 1. sale_item_components: what a kit line of a posted sale really took out of stock (component, quantity per kit,
--    total, warehouse). Written when the sale is posted; cancelling, restoring and amending the invoice give back
--    exactly this, whatever happened to the product's composition (or its "kit" tick) afterwards. Posted kit sales
--    made before this migration get their copy from their stock movements (else the current composition).
-- 2. settle_consignment_partner_atomic: the goods the partner sold now consume FIFO and post their cost (COGS) like
--    a normal sale, and the settlement invoice is posted instead of staying a draft. The goods left the warehouse
--    at dispatch, so neither posting nor cancelling that invoice moves warehouse stock: cancelling returns the
--    quantity to the partner's consignment stock and the month can be settled again. Such an invoice cannot be
--    amended, and an old draft one cannot be posted as a sale (it would deduct stock and book income twice).
--
-- Safe to run twice. No posted document, journal or stock quantity is changed. The last SELECT reports the counts.

CREATE TABLE IF NOT EXISTS public.sale_item_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  sale_item_id uuid NOT NULL REFERENCES public.sale_items(id) ON DELETE CASCADE,
  component_product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  qty_per_unit numeric(18,6) NOT NULL CHECK (qty_per_unit > 0),
  total_qty numeric(18,6) NOT NULL CHECK (total_qty > 0),
  warehouse_id uuid REFERENCES public.warehouses(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sale_item_id, component_product_id)
);
CREATE INDEX IF NOT EXISTS idx_sale_item_components_sale ON public.sale_item_components (sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_item_components_component ON public.sale_item_components (component_product_id);
COMMENT ON TABLE public.sale_item_components IS 'KIT-3: the components a posted kit sale line took from stock; its reversal gives back exactly these.';

-- Read with the sale line (its row level security); written only by the posting functions.
ALTER TABLE public.sale_item_components ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_item_components FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sale_item_components TO authenticated;
GRANT ALL ON public.sale_item_components TO service_role;
DROP POLICY IF EXISTS sale_item_components_select ON public.sale_item_components;
CREATE POLICY sale_item_components_select ON public.sale_item_components FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.sale_items si WHERE si.id = sale_item_components.sale_item_id));

-- Writes the composition of a sale's kit lines (as posting explodes them).
CREATE OR REPLACE FUNCTION public._sale_snapshot_components(p_sale_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  DELETE FROM public.sale_item_components WHERE sale_id = p_sale_id;
  INSERT INTO public.sale_item_components (sale_id, sale_item_id, component_product_id, qty_per_unit, total_qty, warehouse_id)
  SELECT si.sale_id, si.id, b.component_product_id, COALESCE(b.quantity, 1), si.quantity * COALESCE(b.quantity, 1),
         COALESCE(si.warehouse_id, public.stock_default_warehouse())
  FROM public.sale_items si
  JOIN public.products p ON p.id = si.product_id AND COALESCE(p.is_composite, false) AND NOT COALESCE(p.is_service, false)
  JOIN public.product_bom b ON b.parent_product_id = si.product_id
  JOIN public.products c ON c.id = b.component_product_id AND NOT COALESCE(c.is_service, false)
  WHERE si.sale_id = p_sale_id
    AND COALESCE(si.quantity, 0) > 0
    AND NULLIF(btrim(si.polywood_sale_mode), '') IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

-- What one sale line took from stock: the saved composition; for a line posted before KIT-3 without one, the
-- product itself when its own movement says so, else the product's current composition.
CREATE OR REPLACE FUNCTION public._sale_item_parts(p_sale_item_id uuid)
 RETURNS TABLE(product_id uuid, warehouse_id uuid, quantity numeric, unit text, product_name text, kit_name text)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_si RECORD;
BEGIN
  SELECT si.*, p.name::text AS p_name INTO v_si
  FROM public.sale_items si JOIN public.products p ON p.id = si.product_id
  WHERE si.id = p_sale_item_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.sale_item_components sc WHERE sc.sale_item_id = p_sale_item_id) THEN
    RETURN QUERY
      SELECT sc.component_product_id, sc.warehouse_id, sc.total_qty::numeric, c.unit::text, c.name::text, v_si.p_name
      FROM public.sale_item_components sc
      JOIN public.products c ON c.id = sc.component_product_id
      WHERE sc.sale_item_id = p_sale_item_id
      ORDER BY c.name, c.id;
  ELSIF NOT public._product_is_kit(v_si.product_id)
     OR EXISTS (SELECT 1 FROM public.stock_movements sm
                WHERE sm.reference_type = 'sale' AND sm.reference_id = v_si.sale_id
                  AND sm.source_line_id = v_si.id AND sm.product_id = v_si.product_id) THEN
    RETURN QUERY SELECT v_si.product_id, v_si.warehouse_id, v_si.quantity::numeric, v_si.unit::text, v_si.p_name, NULL::text;
  ELSE
    RETURN QUERY
      SELECT sp.product_id, v_si.warehouse_id, sp.quantity, sp.unit, sp.product_name, sp.kit_name
      FROM public._stock_parts(v_si.product_id, v_si.quantity) sp;
  END IF;
END;
$function$;

-- Is this sale the invoice of a consignment settlement?
CREATE OR REPLACE FUNCTION public._sale_is_consignment(p_sale_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF to_regclass('public.consignment_monthly_reports') IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.consignment_monthly_reports r WHERE r.invoice_id = p_sale_id);
END;
$function$;

-- Cancelling a settlement invoice: the goods are with the partner again, and the month can be settled again.
CREATE OR REPLACE FUNCTION public._consignment_unsell(p_sale_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rep RECORD;
BEGIN
  SELECT * INTO v_rep FROM public.consignment_monthly_reports WHERE invoice_id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE public.consignment_inventory ci
  SET sold_qty = GREATEST(0, ci.sold_qty - x.qty),
      remaining_qty = GREATEST(0, ci.delivered_qty - GREATEST(0, ci.sold_qty - x.qty) - ci.returned_qty),
      updated_at = now()
  FROM (SELECT si.product_id, SUM(si.quantity) AS qty FROM public.sale_items si
        WHERE si.sale_id = p_sale_id AND si.product_id IS NOT NULL GROUP BY si.product_id) x
  WHERE ci.partner_id = v_rep.partner_id AND ci.product_id = x.product_id;
  UPDATE public.consignment_monthly_reports SET sold_items = '[]'::jsonb, total_amount = 0 WHERE id = v_rep.id;
END;
$function$;

REVOKE ALL ON FUNCTION public._sale_snapshot_components(uuid), public._sale_item_parts(uuid),
  public._sale_is_consignment(uuid), public._consignment_unsell(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._sale_snapshot_components(uuid), public._sale_item_parts(uuid),
  public._sale_is_consignment(uuid), public._consignment_unsell(uuid) TO service_role;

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
  -- KIT-3: the goods of a consignment settlement left the warehouse at dispatch.
  IF public._sale_is_consignment(NEW.id) THEN
    NEW.inventory_deducted_at := NOW();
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

  -- KIT-3: the kit lines' composition as it was sold.
  PERFORM public._sale_snapshot_components(NEW.id);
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
  v_consignment BOOLEAN := public._sale_is_consignment(p_sale_id);
BEGIN
  -- 1. Stock lines (not dimensional, not services): give back what posting took, a kit line as its saved
  --    components (KIT-3: sale_item_components, not the kit's composition today). The goods of a consignment
  --    settlement go back to the partner's consignment stock, not to a warehouse.
  IF v_consignment THEN
    PERFORM public._consignment_unsell(p_sale_id);
  ELSE
    FOR v_line IN
      SELECT si.id, si.warehouse_id AS line_warehouse_id, sp.product_id, sp.warehouse_id, sp.quantity,
             COALESCE(CASE WHEN sp.kit_name IS NULL THEN si.unit ELSE sp.unit END, 'Ədəd') AS unit,
             CASE WHEN sp.kit_name IS NULL THEN sp.product_name ELSE format('%s (%s)', sp.product_name, sp.kit_name) END AS label
      FROM public.sale_items si
      JOIN public.products p ON p.id = si.product_id
      CROSS JOIN LATERAL public._sale_item_parts(si.id) sp
      WHERE si.sale_id = p_sale_id
        AND COALESCE(si.quantity, 0) > 0
        AND NULLIF(btrim(si.polywood_sale_mode), '') IS NULL
        AND COALESCE(si.sale_item_type, 'standard') <> 'service'
        AND NOT COALESCE(p.is_service, false)
      ORDER BY si.id, sp.product_id
    LOOP
      -- Back into the warehouse it left (fix F3).
      v_key := v_line.product_id::text || ':' || COALESCE(COALESCE(v_line.warehouse_id, public.stock_default_warehouse())::text, '');
      v_demand := jsonb_set(v_demand, ARRAY[v_key], to_jsonb(COALESCE((v_demand->>v_key)::numeric, 0) + v_line.quantity), true);
      -- KIT-1: the movements mirror posting.
      INSERT INTO public.stock_movements (
        product_id, warehouse_id, movement_type, quantity, unit,
        reference_type, reference_id, source_line_id, description, created_by
      ) VALUES (
        v_line.product_id, v_line.line_warehouse_id, 'in', v_line.quantity, v_line.unit, 'sale_void', p_sale_id, v_line.id,
        format('Ləğv: satış fakturası %s — %s', v_label, COALESCE(v_line.label, '')), auth.uid()
      );
    END LOOP;
  END IF;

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

CREATE OR REPLACE FUNCTION public.restore_sale_stock(p_sale_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  DECLARE
    v_item RECORD;
    v_demand JSONB := '{}'::jsonb;
    v_key TEXT;
    v_restored INT := 0;
  BEGIN
    FOR v_item IN
      -- KIT-3: a kit line gives back the components it was posted with.
      SELECT sp.product_id, sp.quantity, sp.warehouse_id, si.polywood_sale_mode
      FROM sale_items si
      CROSS JOIN LATERAL public._sale_item_parts(si.id) sp
      WHERE si.sale_id = p_sale_id
        AND NOT public._sale_is_consignment(p_sale_id)
    LOOP
      IF v_item.product_id IS NULL OR COALESCE(v_item.quantity, 0) <= 0 THEN
        CONTINUE;
      END IF;
      IF NULLIF(trim(COALESCE(v_item.polywood_sale_mode, '')), '') IS NOT NULL THEN
        CONTINUE;
      END IF;
      v_key := v_item.product_id::text || ':' || COALESCE(COALESCE(v_item.warehouse_id, public.stock_default_warehouse())::text, '');
      v_demand := jsonb_set(v_demand, ARRAY[v_key], to_jsonb(COALESCE((v_demand->>v_key)::numeric, 0) + v_item.quantity), true);
      v_restored := v_restored + 1;
    END LOOP;

    FOR v_key IN SELECT jsonb_object_keys(v_demand) LOOP
    -- LOT-3: back to the lots the sale took.
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'sale', 'doc_id', p_sale_id, 'product_id', split_part(v_key, ':', 1), 'mode', 'reverse',
        'counterparty_type', 'customer', 'counterparty_id', (SELECT customer_id FROM public.sales WHERE id = p_sale_id),
        'reverse_of', jsonb_build_object('doc_type', 'sale', 'doc_id', p_sale_id)));
      PERFORM public.stock_move_key(v_key, (v_demand->>v_key)::numeric, false);
      PERFORM public.lot_ctx_end();
    END LOOP;

    RETURN v_restored;
  END;
  $function$;

CREATE OR REPLACE FUNCTION public.post_sales_invoice_draft(p_sale_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_sale RECORD;

  v_items JSONB := '[]'::jsonb;

  v_payments JSONB;

  v_stock_demand JSONB := '{}'::jsonb;

  v_pay JSONB;

  v_pay_amount NUMERIC;

  v_account_id UUID;

  v_pay_method TEXT;

  v_journal_id UUID;

  v_cogs_result JSONB;

  v_total_cogs NUMERIC := 0;

  v_cogs_journal_id UUID;

  v_add_exp_total NUMERIC;

  v_idempotency TEXT;

  v_result JSONB;

  v_event_id UUID;

  v_pay_date DATE;

BEGIN

  IF p_sale_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_payload: Satış ID göndərilməyib';

  END IF;



  IF NOT (

    public.require_permission('can_edit_sales')

    OR public.require_permission('can_create_invoice')

    OR public.require_permission('can_manage_finance')

  ) THEN

    RAISE EXCEPTION USING ERRCODE = '42501',

            MESSAGE = 'forbidden: Satış təsdiqləmək üçün icazəniz yoxdur';

  END IF;



  SELECT * INTO v_sale FROM sales WHERE id = p_sale_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002',

            MESSAGE = 'sale_not_found: Satış sənədi tapılmadı';

  END IF;



  -- KIT-3: a consignment settlement books its own income and cost; posting its invoice again would double both.
  IF public._sale_is_consignment(p_sale_id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'consignment_invoice_locked: Əmanət hesablaşmasının fakturası buradan təsdiqlənmir və dəyişdirilmir';
  END IF;
  -- Every record of this posting carries the invoice date (fix F1).

  PERFORM public.use_document_date(v_sale.doc_date);



  IF v_sale.status = 'posted' THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'already_posted: Sənəd artıq təsdiqlənib';

  END IF;



  IF v_sale.status IN ('cancelled', 'void', 'voided') THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'cancelled_document: Ləğv edilmiş sənəd təsdiqlənə bilməz';

  END IF;



  IF COALESCE(v_sale.total_amount, 0) <= 0 THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'invalid_total_amount: Satış məbləği sıfırdan böyük olmalıdır';

  END IF;



  IF COALESCE(v_sale.paid_amount, 0) > COALESCE(v_sale.total_amount, 0) + 0.0001 THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'overpaid: Ödənilən məbləğ ümumi məbləğdən böyük ola bilməz';

  END IF;



  SELECT COALESCE(jsonb_agg(item_json ORDER BY ord), '[]'::jsonb)

  INTO v_items

  FROM (

    SELECT

      row_number() OVER (ORDER BY id) AS ord,

      jsonb_build_object(

        'product_id', product_id,

        'quantity', quantity,

        'warehouse_id', warehouse_id,

        'polywood_sale_mode', polywood_sale_mode,

        'polywood_length_m', polywood_length_m,

        'skip_stock', (polywood_sale_mode IS NOT NULL AND btrim(polywood_sale_mode) <> '')

      ) AS item_json

    FROM sale_items

    WHERE sale_id = p_sale_id

  ) lined;



  IF jsonb_array_length(v_items) = 0 THEN

    RAISE EXCEPTION USING ERRCODE = '22023',

            MESSAGE = 'items_required: Ən azı bir satış sətri tələb olunur';

  END IF;



  -- Stock deduction is handled by trg_sales_posted_inventory when status becomes posted.

  -- Pre-validate demand so posting fails before side effects if stock is insufficient.

  PERFORM public.build_and_validate_sale_stock_demand(v_items);



  v_idempotency := 'sale_invoice:' || p_sale_id::text || public.invoice_revision_suffix(v_sale.amend_revision);

  v_cogs_result := public.process_sale_fifo_cogs(

    p_sale_id,

    v_sale.doc_no,

    v_idempotency || ':cogs'

  );

  v_total_cogs := COALESCE((v_cogs_result->>'total_cogs')::numeric, 0);

  v_cogs_journal_id := NULLIF(v_cogs_result->>'cogs_journal_entry_id', '')::uuid;



  v_payments := COALESCE(v_sale.payments, '[]'::jsonb);

  -- An admin amendment keeps the payments already booked (fix F1).

  IF public.invoice_amend_in_progress() THEN

    v_payments := '[]'::jsonb;

  END IF;

  IF jsonb_typeof(v_payments) = 'array' THEN

    FOR v_pay IN SELECT value FROM jsonb_array_elements(v_payments)

    LOOP

      v_pay_amount := COALESCE(NULLIF(v_pay->>'amount', '')::numeric, 0);

      IF v_pay_amount <= 0 THEN

        CONTINUE;

      END IF;



      v_account_id := NULLIF(v_pay->>'account_id', '')::uuid;

      IF v_account_id IS NULL THEN

        RAISE EXCEPTION USING ERRCODE = '22023',

                MESSAGE = 'account_required: Ödəniş üçün kassa/bank hesabı seçilməlidir';

      END IF;



      PERFORM id FROM accounts WHERE id = v_account_id;

      IF NOT FOUND THEN

        RAISE EXCEPTION USING ERRCODE = 'P0002',

                MESSAGE = 'account_not_found: Seçilmiş kassa/bank hesabı tapılmadı';

      END IF;



      v_pay_method := COALESCE(NULLIF(trim(v_pay->>'method'), ''), 'Ödəniş');

      v_pay_date := public.invoice_payment_date(v_pay, v_sale.doc_date);

      PERFORM public.use_document_date(v_pay_date);

      PERFORM public.post_cash_transaction(

        v_account_id,

        'Mədaxil',

        v_pay_amount,

        'Satış Ödənişi',

        format('Satış fakturası %s — %s', v_sale.doc_no, v_pay_method),

        NULL,

        'sale',

        p_sale_id

      );

      PERFORM public.use_document_date(v_sale.doc_date);

    END LOOP;

  END IF;



  v_add_exp_total := public.apply_document_additional_expenses(

    COALESCE(v_sale.additional_expenses, '[]'::jsonb),

    'sale',

    p_sale_id,

    v_sale.doc_no

  );



  v_journal_id := public.post_sale_invoice_gl_journal(

    p_sale_id,

    v_sale.doc_no,

    v_sale.total_amount,

    v_sale.customer_id,

    v_idempotency

  );



  UPDATE sales

  SET status = 'posted',

      posted_at = NOW(),

      additional_expenses_total = v_add_exp_total

  WHERE id = p_sale_id;



  PERFORM public.refresh_customer_ar_balance(v_sale.customer_id);



  PERFORM public.use_document_date(NULL);



  v_result := jsonb_build_object(

    'success', true,

    'event_type', 'sales_invoice_post',

    'sale_id', p_sale_id,

    'doc_no', v_sale.doc_no,

    'status', 'posted',

    'journal_entry_id', v_journal_id,

    'cogs_journal_entry_id', v_cogs_journal_id,

    'total_cogs', v_total_cogs,

    'total_amount', v_sale.total_amount,

    'paid_amount', v_sale.paid_amount,

    'remaining_balance', v_sale.remaining_balance

  );



  -- log_erp_event takes seven arguments:

  --   (p_event_type TEXT, p_source_table TEXT, p_source_id UUID, p_payload JSONB,

  --    p_journal_entry_id UUID, p_idempotency_key TEXT, p_result JSONB)

  -- The phase-4 rewrite passed six in the wrong order, so every attempt to post a

  -- sales invoice failed with:

  --   function public.log_erp_event(unknown, unknown, uuid, unknown, jsonb, uuid) does not exist

  -- PL/pgSQL resolves the call only when it runs, which is why this shipped.

  v_event_id := public.log_erp_event(

    'sales_invoice',

    'sales',

    p_sale_id,

    jsonb_build_object('sale_id', p_sale_id, 'posted_from', 'draft', 'posted_by', auth.uid()),

    COALESCE(v_cogs_journal_id, v_journal_id),

    v_idempotency,

    v_result

  );



  RETURN v_result || jsonb_build_object('event_id', v_event_id);

END;

$function$;

CREATE OR REPLACE FUNCTION public.amend_posted_sales_invoice(p_sale_id uuid, p_payload jsonb, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  DECLARE
    v_sale     public.sales%ROWTYPE;
    v_reason   TEXT := NULLIF(trim(p_reason), '');
    v_label    TEXT;
    v_new_date DATE;
    v_header   JSONB;
    v_payload  JSONB;
    v_total    NUMERIC;
    v_blocking TEXT;
    v_old      JSONB;
    v_new      JSONB;
    v_post     JSONB;
    v_saved    JSONB;
    v_result   JSONB;
  BEGIN
    IF NOT (public.user_is_admin() OR public.has_permission('can_edit_posted_sales')) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Təsdiqlənmiş fakturanı yalnız administrator dəyişə bilər';
    END IF;
    IF v_reason IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Dəyişikliyin səbəbi göstərilməlidir';
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Satış fakturası tapılmadı';
    END IF;
    IF v_sale.status IS DISTINCT FROM 'posted' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Bu yolla yalnız təsdiqlənmiş faktura dəyişdirilir';
    END IF;

    -- KIT-3: the invoice of a consignment settlement is cancelled and settled again instead.
    IF public._sale_is_consignment(p_sale_id) THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'consignment_invoice_locked: Əmanət hesablaşmasının fakturası buradan təsdiqlənmir və dəyişdirilmir';
    END IF;
    v_label := COALESCE(NULLIF(trim(v_sale.doc_no), ''), p_sale_id::text);
    v_header := COALESCE(p_payload->'header', '{}'::jsonb);
    v_new_date := COALESCE(NULLIF(v_header->>'doc_date', '')::date, v_sale.doc_date, public.document_today());

    -- Old and new date must both be in open periods (use_document_date says which is closed).
    PERFORM public.use_document_date(COALESCE(v_sale.doc_date, public.document_today()));
    PERFORM public.use_document_date(v_new_date);
    PERFORM public.use_document_date(NULL);

    v_blocking := public._invoice_payments_before('sale', p_sale_id, v_new_date);
    IF v_blocking IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
        'Yeni faktura tarixi (%s) bu ödənişlərdən sonradır: %s. Əvvəlcə tarixi düzəldin və ya ödənişi ləğv edin.',
        to_char(v_new_date, 'DD.MM.YYYY'), v_blocking);
    END IF;

    v_old := jsonb_build_object(
      'doc_date', v_sale.doc_date, 'total_amount', v_sale.total_amount, 'paid_amount', v_sale.paid_amount,
      'customer_id', v_sale.customer_id,
      'lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', si.product_id, 'product_name', si.product_name,
                 'quantity', si.quantity, 'unit_price', si.unit_price, 'line_total', si.line_total) ORDER BY si.id), '[]'::jsonb)
                FROM public.sale_items si WHERE si.sale_id = p_sale_id));

    -- 1. Undo the old version; cash received stays.
    PERFORM public._reverse_sales_invoice_posting(p_sale_id, v_label, format('Düzəliş: %s — %s', v_label, v_reason), true);

    UPDATE public.sales
    SET status = 'draft', inventory_deducted_at = NULL, total_cogs = 0, amend_revision = amend_revision + 1
    WHERE id = p_sale_id;

    -- 2. Save the new version under the same id and number, with the payments it already has.
    v_total := COALESCE(NULLIF(v_header->>'total_amount', '')::numeric, 0);
    v_header := v_header || jsonb_build_object(
      'id', p_sale_id, 'doc_no', v_sale.doc_no, 'invoice_number', v_sale.invoice_number,
      'paid_amount', COALESCE(v_sale.paid_amount, 0),
      'remaining_balance', GREATEST(v_total - COALESCE(v_sale.paid_amount, 0), 0));
    v_payload := COALESCE(p_payload, '{}'::jsonb) || jsonb_build_object(
      'sale_id', p_sale_id, 'header', v_header, 'payments', COALESCE(v_sale.payments, '[]'::jsonb));
    v_saved := public.save_sales_invoice_draft(v_payload);

    SELECT total_amount INTO v_total FROM public.sales WHERE id = p_sale_id;
    IF COALESCE(v_total, 0) + 0.0001 < COALESCE(v_sale.paid_amount, 0) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
        'Yeni məbləğ (%s AZN) artıq ödənilmiş məbləğdən (%s AZN) azdır',
        trim(to_char(COALESCE(v_total, 0), 'FM999999990.00')), trim(to_char(COALESCE(v_sale.paid_amount, 0), 'FM999999990.00')));
    END IF;

    -- 3. Post it again with its own date; payments are not booked twice.
    PERFORM set_config('app.invoice_amend', 'on', true);
    v_post := public.post_sales_invoice_draft(p_sale_id);
    PERFORM set_config('app.invoice_amend', 'off', true);

    SELECT jsonb_build_object(
      'doc_date', s.doc_date, 'total_amount', s.total_amount, 'paid_amount', s.paid_amount, 'customer_id', s.customer_id,
      'lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id', si.product_id, 'product_name', si.product_name,
                 'quantity', si.quantity, 'unit_price', si.unit_price, 'line_total', si.line_total) ORDER BY si.id), '[]'::jsonb)
                FROM public.sale_items si WHERE si.sale_id = p_sale_id)),
      s.amend_revision
    INTO v_new, v_sale.amend_revision
    FROM public.sales s WHERE s.id = p_sale_id;

    PERFORM public._invoice_amendment_log('sale', p_sale_id, v_sale.amend_revision, v_reason, v_old, v_new);

    -- items: the saved lines, so the app can redo the Polywood piece cuts as after posting.
    v_result := jsonb_build_object('success', true, 'sale_id', p_sale_id, 'doc_no', v_sale.doc_no,
                                   'revision', v_sale.amend_revision, 'journal_entry_id', v_post->'journal_entry_id',
                                   'items', v_saved->'items');
    PERFORM public.log_erp_event('sales_invoice_amend', 'sales', p_sale_id,
      jsonb_build_object('reason', v_reason, 'old', v_old, 'new', v_new), NULLIF(v_post->>'journal_entry_id', '')::uuid,
      'sale_amend:' || p_sale_id::text || ':' || v_sale.amend_revision::text, v_result);
    RETURN v_result;
  END;
  $function$;

CREATE OR REPLACE FUNCTION public.cancel_sales_invoice_atomic(p_sale_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_sale     public.sales%ROWTYPE;

  v_label    TEXT;

  v_reason   TEXT;

  v_line     RECORD;

  v_demand   JSONB := '{}'::jsonb;

  v_key      TEXT;

  v_units    NUMERIC;

  v_cash     INTEGER := 0;

  v_journals INTEGER := 0;

  v_rev      JSONB;

BEGIN

  IF p_sale_id IS NULL THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Satış ID göndərilməyib';

  END IF;



  IF NOT (public.require_permission('can_delete_sales')

          OR public.require_permission('can_edit_sales')) THEN

    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: Satış ləğvi üçün icazəniz yoxdur';

  END IF;



  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Satış fakturası tapılmadı';

  END IF;



  v_label := COALESCE(NULLIF(trim(v_sale.doc_no), ''), NULLIF(trim(v_sale.invoice_number), ''), p_sale_id::text);

  v_reason := COALESCE(NULLIF(trim(p_reason), ''), format('Satış fakturası %s ləğv edildi', v_label));



  IF v_sale.status IN ('cancelled', 'void', 'voided') THEN

    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s artıq ləğv edilib', v_label);

  END IF;



  -- A draft never moved stock, cash or the ledger; except (KIT-3) the invoice of an old consignment settlement,
  -- which stayed a draft with its income booked.
  IF v_sale.status = 'draft' AND NOT public._sale_is_consignment(p_sale_id) THEN

    UPDATE public.sales SET status = 'cancelled', remaining_balance = 0 WHERE id = p_sale_id;

    RETURN jsonb_build_object('success', true, 'sale_id', p_sale_id, 'doc_no', v_label,

                              'was', 'draft');

  END IF;



  v_rev := public._reverse_sales_invoice_posting(p_sale_id, v_label, v_reason, false);

  v_cash := (v_rev->>'cash_reversed')::int;

  v_journals := (v_rev->>'journals_reversed')::int;



  UPDATE public.sales

  SET status = 'cancelled',

      remaining_balance = 0,

      total_cogs = 0

  WHERE id = p_sale_id;



  PERFORM public.refresh_customer_ar_balance(v_sale.customer_id);



  RETURN jsonb_build_object(

    'success', true,

    'sale_id', p_sale_id,

    'doc_no', v_label,

    'was', 'posted',

    'cash_reversed', v_cash,

    'journals_reversed', v_journals

  );

END;

$function$;

DO $guard$
BEGIN
  -- A tenant without the consignment module has no settlements.
  IF to_regclass('public.consignment_inventory') IS NOT NULL
     AND to_regclass('public.consignment_monthly_reports') IS NOT NULL
     AND to_regclass('public.consignment_partners') IS NOT NULL THEN
    EXECUTE $ddl$
CREATE OR REPLACE FUNCTION public.settle_consignment_partner_atomic(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_partner_id UUID := NULLIF(p_payload->>'partner_id', '')::uuid;
  v_period TEXT := p_payload->>'report_period';
  v_sales_rep_id UUID := NULLIF(p_payload->>'sales_rep_id', '')::uuid;
  v_sales_rep_name TEXT := NULLIF(p_payload->>'sales_rep_name', '');
  v_notes TEXT := NULLIF(btrim(p_payload->>'notes'), '');
  v_return_warehouse_id UUID := NULLIF(p_payload->>'return_warehouse_id', '')::uuid;
  v_report_no TEXT := NULLIF(btrim(p_payload->>'report_no'), '');
  v_lines JSONB := COALESCE(p_payload->'lines', '[]'::jsonb);
  v_line JSONB;
  v_product_id UUID;
  v_qty_sold NUMERIC;
  v_qty_returned NUMERIC;
  v_unit_price NUMERIC;
  v_inv RECORD;
  v_sold_items JSONB := '[]'::jsonb;
  v_returned_items JSONB := '[]'::jsonb;
  v_total_amount NUMERIC := 0;
  v_now TIMESTAMPTZ := NOW();
  v_partner RECORD;
  v_partner_name TEXT;
  v_sale_id UUID;
  v_invoice_no TEXT;
  v_journal_id UUID;
  v_report_id UUID;
  v_result JSONB;
  v_any_sold BOOLEAN := FALSE;
  v_any_returned BOOLEAN := FALSE;
  v_created_by UUID := NULLIF(p_payload->>'created_by', '')::uuid;
  v_kit BOOLEAN;
BEGIN
  -- Permission is checked in JS (requirePermissionAction) before this RPC is
  -- called via the service-role admin client - see create_consignment_dispatch_atomic.
  IF v_partner_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'partner_required: Tərəfdaş seçin';
  END IF;
  IF v_period IS NULL OR v_period !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_period: Dövr YYYY-MM formatında olmalıdır';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.consignment_monthly_reports r
    LEFT JOIN public.sales s ON s.id = r.invoice_id
    WHERE r.partner_id = v_partner_id AND r.report_period = v_period
      -- KIT-3: a month whose settlement invoice was cancelled can be settled again.
      AND NOT (COALESCE(s.status, '') IN ('cancelled', 'void', 'voided') AND r.sold_items = '[]'::jsonb)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'already_settled: Bu tərəfdaş üçün həmin ay artıq hesabat yazılıb';
  END IF;
  IF jsonb_array_length(v_lines) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'lines_required: Ən azı bir sətir daxil edin';
  END IF;
  SELECT * INTO v_partner FROM public.consignment_partners WHERE id = v_partner_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'partner_not_found: Tərəfdaş tapılmadı';
  END IF;
  v_partner_name := COALESCE(v_partner.company_name, v_partner.name);
  -- Validate + lock every touched consignment_inventory row up front.
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
  LOOP
    v_product_id := NULLIF(v_line->>'product_id', '')::uuid;
    v_qty_sold := COALESCE((v_line->>'quantity_sold')::numeric, 0);
    v_qty_returned := COALESCE((v_line->>'quantity_returned')::numeric, 0);
    IF v_product_id IS NULL OR (v_qty_sold <= 0 AND v_qty_returned <= 0) THEN
      CONTINUE;
    END IF;
    SELECT * INTO v_inv FROM public.consignment_inventory
    WHERE partner_id = v_partner_id AND product_id = v_product_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'product_not_in_consignment: Məhsul tərəfdaş stokunda yoxdur';
    END IF;
    IF (v_qty_sold + v_qty_returned) - GREATEST(0, v_inv.delivered_qty - v_inv.sold_qty - v_inv.returned_qty) > 0.0001 THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'qty_exceeds_remaining: ' || format('%s: satılan + qaytarılan miqdar qalıqdan çoxdur', v_inv.product_name);
    END IF;
  END LOOP;
  IF v_return_warehouse_id IS NULL THEN
    FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
    LOOP
      IF COALESCE((v_line->>'quantity_returned')::numeric, 0) > 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'return_warehouse_required: Qaytarılan mal üçün anbar seçin';
      END IF;
    END LOOP;
  END IF;
  -- Build sold/returned line snapshots and apply stock/inventory changes.
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines)
  LOOP
    v_product_id := NULLIF(v_line->>'product_id', '')::uuid;
    v_qty_sold := COALESCE((v_line->>'quantity_sold')::numeric, 0);
    v_qty_returned := COALESCE((v_line->>'quantity_returned')::numeric, 0);
    IF v_product_id IS NULL OR (v_qty_sold <= 0 AND v_qty_returned <= 0) THEN
      CONTINUE;
    END IF;
    SELECT * INTO v_inv FROM public.consignment_inventory
    WHERE partner_id = v_partner_id AND product_id = v_product_id
    FOR UPDATE;
    v_unit_price := COALESCE((v_line->>'unit_price')::numeric, v_inv.unit_price);
    IF v_qty_sold > 0 THEN
      v_any_sold := TRUE;
      v_total_amount := v_total_amount + (v_qty_sold * v_unit_price);
      v_sold_items := v_sold_items || jsonb_build_array(jsonb_build_object(
        'product_id', v_product_id,
        'product_code', v_inv.product_code,
        'product_name', v_inv.product_name,
        'quantity_sold', v_qty_sold,
        'unit_price', v_unit_price,
        'total_price', v_qty_sold * v_unit_price
      ));
    END IF;
    IF v_qty_returned > 0 THEN
      v_any_returned := TRUE;
      v_returned_items := v_returned_items || jsonb_build_array(jsonb_build_object(
        'product_id', v_product_id,
        'product_code', v_inv.product_code,
        'product_name', v_inv.product_name,
        'quantity', v_qty_returned,
        'unit', v_inv.unit,
        'unit_price', v_unit_price
      ));
      -- LOT-3: a return goes back to the lots that went out to this partner (latest first).
      -- KIT-2: a kit comes back as its components (consignment_adjust_warehouse_stock), on new return lots.
      v_kit := public._product_is_kit(v_product_id);
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'consignment_settlement', 'product_id', v_product_id,
        'counterparty_type', 'partner', 'counterparty_id', v_partner_id,
        'new_lot', jsonb_build_object('origin_type', 'return'))
        || CASE WHEN v_kit THEN '{}'::jsonb
                ELSE jsonb_build_object('lots', public._lot_partner_return_lots(v_partner_id, v_product_id, v_qty_returned)) END);
      PERFORM public.consignment_adjust_warehouse_stock(v_product_id, v_return_warehouse_id, v_qty_returned);
      PERFORM public.lot_ctx_end();
      -- KIT-2: one movement per stocked product; a kit writes one per component and none for itself.
      INSERT INTO public.stock_movements (
        product_id, warehouse_id, movement_type, quantity, unit,
        reference_type, reference_id, description, created_by
      )
      SELECT
        sp.product_id, v_return_warehouse_id, 'in', sp.quantity,
        CASE WHEN sp.kit_name IS NULL THEN COALESCE(v_inv.unit, 'Ədəd') ELSE COALESCE(sp.unit, 'Ədəd') END,
        'consignment_return', v_partner_id,
        format('Əmanət hesablaşması qaytarma — %s %s', v_partner_name, v_period)
          || CASE WHEN sp.kit_name IS NULL THEN '' ELSE format(' — %s (%s)', sp.product_name, sp.kit_name) END,
        v_created_by
      FROM public._stock_parts(v_product_id, v_qty_returned) sp;
    END IF;
    UPDATE public.consignment_inventory
    SET sold_qty = sold_qty + v_qty_sold,
        returned_qty = returned_qty + v_qty_returned,
        remaining_qty = GREATEST(0, v_inv.delivered_qty - (v_inv.sold_qty + v_qty_sold) - (v_inv.returned_qty + v_qty_returned)),
        updated_at = v_now
    WHERE id = v_inv.id;
  END LOOP;
  IF NOT v_any_sold AND NOT v_any_returned THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'nothing_to_settle: Satılan və ya qaytarılan məhsul daxil edin';
  END IF;
  IF v_any_sold THEN
    v_invoice_no := 'CNS-' || EXTRACT(YEAR FROM v_now)::text || '-' || floor(random() * 90000 + 10000)::int::text;
    INSERT INTO public.sales (
      doc_no, invoice_number, doc_date, customer_id, customer_name, warehouse_name,
      subtotal, discount_total, vat_total, total_amount, paid_amount, remaining_balance,
      note, notes
    )
    VALUES (
      v_invoice_no, v_invoice_no, (v_period || '-01')::date, v_partner.customer_id, v_partner_name,
      'Əmanət / ' || v_partner_name,
      v_total_amount, 0, 0, v_total_amount, 0, v_total_amount,
      format('Əmanət satış hesabatı %s', v_period), format('Consignment settlement %s', v_period)
    )
    RETURNING id INTO v_sale_id;
    INSERT INTO public.sale_items (
      sale_id, product_id, product_code, product_name, warehouse_id, warehouse_name,
      quantity, unit, unit_price, discount_percent, vat_rate, line_total, extra_info
    )
    SELECT
      v_sale_id,
      (item->>'product_id')::uuid,
      item->>'product_code',
      item->>'product_name',
      NULL,
      'Əmanət / ' || v_partner_name,
      (item->>'quantity_sold')::numeric,
      'Ədəd',
      (item->>'unit_price')::numeric,
      0, 0,
      (item->>'total_price')::numeric,
      NULL
    FROM jsonb_array_elements(v_sold_items) AS item;
    v_journal_id := public.post_sale_invoice_gl_journal(
      v_sale_id, v_invoice_no, v_total_amount, v_partner.customer_id,
      'consignment_settlement:' || v_sale_id::text
    );
    -- KIT-3: like a normal sale, the goods sold leave FIFO and their cost is booked, and the invoice is posted.
    -- They left the warehouse at dispatch: inventory_deducted_at keeps the posting trigger from taking them again.
    PERFORM public._sale_snapshot_components(v_sale_id);
    PERFORM public.process_sale_fifo_cogs(v_sale_id, v_invoice_no, 'sale_cogs:' || v_sale_id::text);
    UPDATE public.sales SET inventory_deducted_at = v_now WHERE id = v_sale_id;
    UPDATE public.sales SET status = 'posted', posted_at = v_now WHERE id = v_sale_id;

    IF v_partner.customer_id IS NOT NULL THEN
      PERFORM public.refresh_customer_ar_balance(v_partner.customer_id);
    END IF;
  END IF;
  IF v_report_no IS NULL THEN
    v_report_no := 'CM-' || EXTRACT(YEAR FROM v_now)::text || '-' || floor(random() * 90000 + 10000)::int::text;
  END IF;
  INSERT INTO public.consignment_monthly_reports (
    report_no, partner_id, report_period, sold_items, returned_items, total_amount,
    invoice_id, notes, sales_rep_id, sales_rep_name, created_by
  )
  VALUES (
    v_report_no, v_partner_id, v_period, v_sold_items, v_returned_items, v_total_amount,
    v_sale_id, v_notes, v_sales_rep_id, v_sales_rep_name, v_created_by
  )
  -- KIT-3: the report of a cancelled settlement invoice (checked above); what was returned then stays returned.
  ON CONFLICT (partner_id, report_period) DO UPDATE SET
    sold_items = EXCLUDED.sold_items,
    returned_items = consignment_monthly_reports.returned_items || EXCLUDED.returned_items,
    total_amount = EXCLUDED.total_amount,
    invoice_id = COALESCE(EXCLUDED.invoice_id, consignment_monthly_reports.invoice_id),
    notes = COALESCE(EXCLUDED.notes, consignment_monthly_reports.notes),
    sales_rep_id = COALESCE(EXCLUDED.sales_rep_id, consignment_monthly_reports.sales_rep_id),
    sales_rep_name = COALESCE(EXCLUDED.sales_rep_name, consignment_monthly_reports.sales_rep_name)
  RETURNING id INTO v_report_id;
  SELECT to_jsonb(r) || jsonb_build_object('partner_name', v_partner_name)
  INTO v_result
  FROM public.consignment_monthly_reports r
  WHERE r.id = v_report_id;
  RETURN v_result;
END;
$function$
$ddl$;
  END IF;
END;
$guard$;

-- Kit sales posted before KIT-3: their composition from their own stock movements.
INSERT INTO public.sale_item_components (sale_id, sale_item_id, component_product_id, qty_per_unit, total_qty, warehouse_id, created_at)
SELECT si.sale_id, si.id, m.product_id, m.qty / si.quantity, m.qty,
       COALESCE(si.warehouse_id, public.stock_default_warehouse()), m.at
FROM public.sale_items si
JOIN public.sales s ON s.id = si.sale_id AND s.status = 'posted'
JOIN LATERAL (
  SELECT sm.product_id, SUM(sm.quantity) AS qty, MIN(sm.created_at) AS at
  FROM public.stock_movements sm
  WHERE sm.reference_type = 'sale' AND sm.reference_id = si.sale_id AND sm.source_line_id = si.id
    AND sm.movement_type = 'out' AND sm.product_id <> si.product_id
  GROUP BY sm.product_id
) m ON true
WHERE COALESCE(si.quantity, 0) > 0
  AND NULLIF(btrim(si.polywood_sale_mode), '') IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.sale_item_components x WHERE x.sale_item_id = si.id)
ON CONFLICT (sale_item_id, component_product_id) DO NOTHING;

-- Older ones (before KIT-1 the movement was written on the kit itself): the composition the kit has now.
INSERT INTO public.sale_item_components (sale_id, sale_item_id, component_product_id, qty_per_unit, total_qty, warehouse_id, created_at)
SELECT si.sale_id, si.id, b.component_product_id, COALESCE(b.quantity, 1), si.quantity * COALESCE(b.quantity, 1),
       COALESCE(si.warehouse_id, public.stock_default_warehouse()), COALESCE(s.posted_at, s.created_at, now())
FROM public.sale_items si
JOIN public.sales s ON s.id = si.sale_id AND s.status = 'posted'
JOIN public.products p ON p.id = si.product_id AND COALESCE(p.is_composite, false) AND NOT COALESCE(p.is_service, false)
JOIN public.product_bom b ON b.parent_product_id = si.product_id
JOIN public.products c ON c.id = b.component_product_id AND NOT COALESCE(c.is_service, false)
WHERE COALESCE(si.quantity, 0) > 0
  AND NULLIF(btrim(si.polywood_sale_mode), '') IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.sale_item_components x WHERE x.sale_item_id = si.id)
ON CONFLICT (sale_item_id, component_product_id) DO NOTHING;

-- Result: posted kit lines with a saved composition, and posted kit lines without one (0 expected).
SELECT
  (SELECT count(DISTINCT sale_item_id) FROM public.sale_item_components) AS kit_lines_saved,
  (SELECT count(*) FROM public.sale_item_components) AS component_rows,
  (SELECT count(*) FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id AND s.status = 'posted'
     JOIN public.products p ON p.id = si.product_id AND COALESCE(p.is_composite, false)
   WHERE COALESCE(si.quantity, 0) > 0 AND NULLIF(btrim(si.polywood_sale_mode), '') IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.sale_item_components x WHERE x.sale_item_id = si.id)) AS kit_lines_without;
