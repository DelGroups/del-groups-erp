-- KIT-2: combined products (kits) on every other stock path.
--
-- A kit (products.is_composite + product_bom, e.g. "Aren Ag Eiffel" = Aren top + Eiffel base) holds no stock of
-- its own: its components do. KIT-1 made sales move the components. This migration covers the other writers:
--
-- 1. stock_move() used to return NULL for a kit, so any path that met one (purchase, purchase receipt event,
--    import receipt, write-off, production issue / output / delivery) silently moved nothing. It now refuses with
--    'kit_not_stocked: <name> — ...'. Only the undo of an older document (lot context mode 'reverse': purchase
--    cancel, import cancel, write-off edit, production material return, ...) still skips a kit, because the
--    document it undoes moved nothing for it either.
-- 2. Consignment moves a kit as its components: dispatch (the stock check, the stock and the movements) and the
--    settlement return. consignment_adjust_warehouse_stock() explodes a kit, so the app's consignment return
--    (createConsignmentReturnAction) does too. The partner's consignment stock stays per kit.
-- 3. Helpers: _product_is_kit(uuid), _stock_parts(product, quantity) (a kit's components × BOM quantity, else
--    the product itself).
--
-- Already refused before this change, and left as they are: stock transfers, inventory counts (start, scan,
-- add), imports (pickers), the opening balance and write-off pickers; owner withdrawals and sale cancels
-- already explode a kit. The app refuses kits in the purchase and opening-balance forms and actions.
-- One self-contained file: functions only, no data changes.

CREATE OR REPLACE FUNCTION public._product_is_kit(p_product_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE((SELECT COALESCE(p.is_composite, false) FROM public.products p WHERE p.id = p_product_id), false);
$function$;

-- What a quantity of a product moves in stock: a kit's components (quantity × BOM quantity, a component listed
-- twice added up, services left out), else the product itself. kit_name is the kit's name on component rows.
CREATE OR REPLACE FUNCTION public._stock_parts(p_product_id uuid, p_quantity numeric)
 RETURNS TABLE(product_id uuid, quantity numeric, unit text, product_name text, kit_name text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_p RECORD;
BEGIN
  SELECT pr.id, pr.name::text AS name, pr.unit::text AS unit, COALESCE(pr.is_composite, false) AS kit
  INTO v_p
  FROM public.products pr WHERE pr.id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'product_not_found: ' || format('Məhsul tapılmadı: %s', p_product_id);
  END IF;
  IF NOT v_p.kit THEN
    RETURN QUERY SELECT v_p.id, p_quantity, v_p.unit, v_p.name, NULL::text;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.product_bom b WHERE b.parent_product_id = p_product_id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'composite_bom_missing: ' || format('Komplekt məhsul üçün BOM təyin edilməyib: %s', v_p.name);
  END IF;
  RETURN QUERY
    SELECT c.id, p_quantity * SUM(COALESCE(b.quantity, 1)), MAX(c.unit)::text, MAX(c.name)::text, v_p.name
    FROM public.product_bom b
    JOIN public.products c ON c.id = b.component_product_id
    WHERE b.parent_product_id = p_product_id
      AND NOT COALESCE(c.is_service, false)
    GROUP BY c.id
    ORDER BY MAX(c.name), c.id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.stock_move(p_product_id uuid, p_warehouse_id uuid, p_delta numeric, p_strict boolean DEFAULT true)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_product RECORD;
  v_wh      UUID := COALESCE(p_warehouse_id, public.stock_default_warehouse());
  v_row_id  UUID;
  v_current NUMERIC;
  v_next    NUMERIC;
  v_mode    TEXT;
BEGIN
  IF p_product_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT id, name, inventory_mode, COALESCE(is_service, FALSE) AS svc, COALESCE(is_composite, FALSE) AS kit
  INTO v_product
  FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = format('Məhsul tapılmadı: %s', p_product_id);
  END IF;
  IF v_product.svc OR COALESCE(p_delta, 0) = 0 THEN
    RETURN NULL;
  END IF;
  -- KIT-2: a kit has no stock of its own; it used to be skipped here without a word. The caller must move its
  -- components (sales, consignment) or refuse it. Only the undo of an older document skips it still: that
  -- document moved nothing for the kit either.
  IF v_product.kit THEN
    BEGIN
      v_mode := NULLIF(current_setting('erp.lot_ctx', true), '')::jsonb ->> 'mode';
    EXCEPTION WHEN OTHERS THEN
      v_mode := NULL;
    END;
    IF v_mode = 'reverse' THEN
      RETURN NULL;
    END IF;
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
      'kit_not_stocked: %s — birləşmiş məhsuldur (komplekt), öz anbar qalığı yoxdur; onun tərkib hissələrini seçin',
      v_product.name);
  END IF;
  IF v_product.inventory_mode = 'polywood' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format(
      '%s Polywood məhsuludur: onun stoku hissələrlə hərəkət edir',
      (SELECT name FROM public.products WHERE id = p_product_id));
  END IF;

  v_row_id := public._stock_row_for(p_product_id, v_wh);
  SELECT current_stock INTO v_current FROM public.warehouse_stocks WHERE id = v_row_id FOR UPDATE;
  v_current := COALESCE(v_current, 0);
  v_next := v_current + p_delta;
  IF v_next < -0.000001 THEN
    IF p_strict THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = public.stock_shortage_message(p_product_id, v_wh, v_current, -p_delta);
    END IF;
    v_next := 0;
  END IF;

  UPDATE public.warehouse_stocks
  SET current_stock = v_next,
      warehouse_id = COALESCE(v_wh, warehouse_id),
      updated_at = NOW()
  WHERE id = v_row_id;

  IF v_next <> v_current THEN
    PERFORM public.stock_sync_skip(true);
    UPDATE public.products SET stock = COALESCE(stock, 0) + (v_next - v_current) WHERE id = p_product_id;
    PERFORM public.stock_sync_skip(false);
  END IF;

  RETURN v_next;
END;
$function$;

-- KIT-2: consignment moves a kit as its components, each in the caller's lot context (without chosen lots:
-- FEFO out, a new lot back in).
CREATE OR REPLACE FUNCTION public.consignment_adjust_warehouse_stock(p_product_id uuid, p_warehouse_id uuid, p_delta numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_part RECORD;
  v_ctx  JSONB;
BEGIN
  IF NOT public._product_is_kit(p_product_id) THEN
    PERFORM public.adjust_warehouse_stock(p_product_id, p_warehouse_id, p_delta);
    RETURN;
  END IF;
  IF COALESCE(p_delta, 0) = 0 THEN
    RETURN;
  END IF;
  BEGIN
    v_ctx := NULLIF(current_setting('erp.lot_ctx', true), '')::jsonb;
  EXCEPTION WHEN OTHERS THEN
    v_ctx := NULL;
  END;
  FOR v_part IN SELECT * FROM public._stock_parts(p_product_id, abs(p_delta)) LOOP
    IF v_ctx IS NOT NULL THEN
      PERFORM public.lot_ctx_begin((v_ctx - 'lots') || jsonb_build_object('product_id', v_part.product_id));
    END IF;
    PERFORM public.adjust_warehouse_stock(v_part.product_id, p_warehouse_id, sign(p_delta) * v_part.quantity);
  END LOOP;
  IF v_ctx IS NOT NULL THEN
    PERFORM public.lot_ctx_begin(v_ctx);
  END IF;
END;
$function$;

-- KIT-2: consignment dispatch and settlement (from their current definitions; changes marked KIT-2).

-- The consignment module's tables exist only where it is installed; without them these functions stay as
-- they are (they are created with the module).
DO $kit2$
BEGIN
  IF to_regclass('public.consignment_dispatches') IS NOT NULL
     AND to_regclass('public.consignment_inventory') IS NOT NULL
     AND to_regclass('public.consignment_partners') IS NOT NULL
     AND to_regclass('public.consignment_monthly_reports') IS NOT NULL THEN
    EXECUTE $ddl$
CREATE OR REPLACE FUNCTION public.create_consignment_dispatch_atomic(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_partner_id UUID := NULLIF(p_payload->>'partner_id', '')::uuid;
  v_warehouse_id UUID := NULLIF(p_payload->>'warehouse_id', '')::uuid;
  v_warehouse_name TEXT := NULLIF(p_payload->>'warehouse_name', '');
  v_dispatch_date DATE := COALESCE(NULLIF(p_payload->>'dispatch_date', '')::date, public.document_today());
  v_notes TEXT := NULLIF(btrim(p_payload->>'notes'), '');
  v_sales_rep_id UUID := NULLIF(p_payload->>'sales_rep_id', '')::uuid;
  v_sales_rep_name TEXT := NULLIF(p_payload->>'sales_rep_name', '');
  v_dispatch_no TEXT := NULLIF(btrim(p_payload->>'dispatch_no'), '');
  v_items JSONB := COALESCE(p_payload->'items', '[]'::jsonb);
  v_item JSONB;
  v_product_id UUID;
  v_quantity NUMERIC;
  v_unit_price NUMERIC;
  v_available NUMERIC;
  v_product_name TEXT;
  v_dispatch_id UUID;
  v_now TIMESTAMPTZ := NOW();
  v_inv_id UUID;
  v_delivered NUMERIC;
  v_sold NUMERIC;
  v_returned NUMERIC;
  v_partner_name TEXT;
  v_result JSONB;
  v_demand JSONB := '{}'::jsonb;
  v_key TEXT;
  v_kit BOOLEAN;
  v_created_by UUID := NULLIF(p_payload->>'created_by', '')::uuid;
BEGIN
  -- Permission is checked in JS (requirePermissionAction) before this RPC is
  -- called via the service-role admin client, which has no auth.uid() /
  -- session context - same convention as create_product_with_bom_atomic and
  -- set_customer_opening_balance_atomic.
  IF v_partner_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'partner_required: Tərəfdaş seçin';
  END IF;
  IF v_warehouse_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'warehouse_required: Anbar seçin';
  END IF;
  IF jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'items_required: Ən azı bir məhsul əlavə edin';
  END IF;
  -- Validate every line against live per-warehouse stock before touching anything.
  -- KIT-2: what the lines take out of the warehouse, per stocked product: a kit (products.is_composite) as its
  -- components (quantity × BOM quantity), and the same product on several lines added up.
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    v_product_id := NULLIF(v_item->>'product_id', '')::uuid;
    v_quantity := COALESCE((v_item->>'quantity')::numeric, 0);
    IF v_product_id IS NULL OR v_quantity <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_item: Sətirdə məhsul və ya miqdar yanlışdır';
    END IF;
    SELECT name INTO v_product_name FROM public.products WHERE id = v_product_id;
    IF v_product_name IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'product_not_found: Məhsul tapılmadı';
    END IF;
    v_demand := public._stock_demand_add(v_demand, v_product_id, v_warehouse_id, v_quantity);
  END LOOP;
  FOR v_key IN SELECT jsonb_object_keys(v_demand) ORDER BY 1
  LOOP
    v_product_id := split_part(v_key, ':', 1)::uuid;
    v_quantity := (v_demand->>v_key)::numeric;
    SELECT current_stock INTO v_available
    FROM public.warehouse_stocks
    WHERE product_id = v_product_id AND warehouse_id = v_warehouse_id
    FOR UPDATE;
    SELECT name INTO v_product_name FROM public.products WHERE id = v_product_id;
    IF COALESCE(v_available, 0) + 0.0001 < v_quantity THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
              MESSAGE = 'insufficient_stock: ' || format('%s: seçilmiş anbarda qalıq kifayət etmir (mövcud: %s)', v_product_name, COALESCE(v_available, 0));
    END IF;
  END LOOP;
  IF v_dispatch_no IS NULL THEN
    v_dispatch_no := 'CD-' || EXTRACT(YEAR FROM v_now)::text || '-' || floor(random() * 90000 + 10000)::int::text;
  END IF;
  INSERT INTO public.consignment_dispatches (
    dispatch_no, partner_id, warehouse_id, warehouse_name, dispatch_date,
    status, items, notes, sales_rep_id, sales_rep_name, created_by
  )
  VALUES (
    v_dispatch_no, v_partner_id, v_warehouse_id, v_warehouse_name, v_dispatch_date,
    'delivered', v_items, v_notes, v_sales_rep_id, v_sales_rep_name, v_created_by
  )
  RETURNING id INTO v_dispatch_id;
  -- LOT-3: the chosen lots of every line are checked before any stock moves.
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    -- KIT-2: a kit has no lots of its own; its components leave FEFO.
    IF jsonb_typeof(v_item->'lots') = 'array' AND jsonb_array_length(v_item->'lots') > 0
       AND NOT public._product_is_kit((v_item->>'product_id')::uuid) THEN
      PERFORM public._lot_check_choice((v_item->>'product_id')::uuid, v_warehouse_id, (v_item->>'quantity')::numeric, v_item->'lots');
    END IF;
  END LOOP;
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items)
  LOOP
    v_product_id := (v_item->>'product_id')::uuid;
    v_quantity := (v_item->>'quantity')::numeric;
    v_unit_price := COALESCE((v_item->>'unit_price')::numeric, 0);
    v_kit := public._product_is_kit(v_product_id);
    -- LOT-3: out to the partner from the chosen lots, else FEFO.
    -- KIT-2: consignment_adjust_warehouse_stock takes a kit out as its components (FEFO).
    PERFORM public.lot_ctx_begin(jsonb_build_object(
      'doc_type', 'consignment_dispatch', 'doc_id', v_dispatch_id, 'doc_no', v_dispatch_no, 'product_id', v_product_id,
      'counterparty_type', 'partner', 'counterparty_id', v_partner_id)
      || CASE WHEN NOT v_kit AND jsonb_typeof(v_item->'lots') = 'array' AND jsonb_array_length(v_item->'lots') > 0
              THEN jsonb_build_object('lots', v_item->'lots') ELSE '{}'::jsonb END);
    PERFORM public.consignment_adjust_warehouse_stock(v_product_id, v_warehouse_id, -v_quantity);
    PERFORM public.lot_ctx_end();
    -- KIT-2: one movement per stocked product; a kit writes one per component and none for itself.
    INSERT INTO public.stock_movements (
      product_id, warehouse_id, movement_type, quantity, unit,
      reference_type, reference_id, description, created_by
    )
    SELECT
      sp.product_id, v_warehouse_id, 'out', sp.quantity,
      CASE WHEN sp.kit_name IS NULL THEN COALESCE(v_item->>'unit', 'Ədəd') ELSE COALESCE(sp.unit, 'Ədəd') END,
      'consignment_dispatch', v_dispatch_id,
      format('Əmanət mal çıxışı %s', v_dispatch_no)
        || CASE WHEN sp.kit_name IS NULL THEN '' ELSE format(' — %s (%s)', sp.product_name, sp.kit_name) END,
      v_created_by
    FROM public._stock_parts(v_product_id, v_quantity) sp;
    SELECT id, delivered_qty, sold_qty, returned_qty INTO v_inv_id, v_delivered, v_sold, v_returned
    FROM public.consignment_inventory
    WHERE partner_id = v_partner_id AND product_id = v_product_id
    FOR UPDATE;
    IF v_inv_id IS NOT NULL THEN
      v_delivered := COALESCE(v_delivered, 0) + v_quantity;
      UPDATE public.consignment_inventory
      SET delivered_qty = v_delivered,
          remaining_qty = GREATEST(0, v_delivered - COALESCE(v_sold, 0) - COALESCE(v_returned, 0)),
          unit_price = COALESCE(v_unit_price, unit_price),
          product_name = COALESCE(v_item->>'product_name', product_name),
          product_code = COALESCE(v_item->>'product_code', product_code),
          category = COALESCE(v_item->>'category', category),
          unit = COALESCE(v_item->>'unit', unit),
          last_dispatch_at = v_now,
          updated_at = v_now
      WHERE id = v_inv_id;
    ELSE
      INSERT INTO public.consignment_inventory (
        partner_id, product_id, product_code, product_name, category, unit,
        delivered_qty, sold_qty, returned_qty, remaining_qty, unit_price,
        last_dispatch_at, updated_at
      )
      VALUES (
        v_partner_id, v_product_id, v_item->>'product_code', v_item->>'product_name',
        v_item->>'category', COALESCE(v_item->>'unit', 'Ədəd'),
        v_quantity, 0, 0, v_quantity, v_unit_price, v_now, v_now
      );
    END IF;
  END LOOP;
  SELECT COALESCE(company_name, name) INTO v_partner_name
  FROM public.consignment_partners WHERE id = v_partner_id;
  SELECT to_jsonb(d) || jsonb_build_object('partner_name', v_partner_name)
  INTO v_result
  FROM public.consignment_dispatches d
  WHERE d.id = v_dispatch_id;
  RETURN v_result;
END;
$function$
    $ddl$;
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
    SELECT 1 FROM public.consignment_monthly_reports
    WHERE partner_id = v_partner_id AND report_period = v_period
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
END
$kit2$;

REVOKE ALL ON FUNCTION public._product_is_kit(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._product_is_kit(uuid) TO service_role;
REVOKE ALL ON FUNCTION public._stock_parts(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._stock_parts(uuid, numeric) TO service_role;

COMMENT ON FUNCTION public._stock_parts(uuid, numeric) IS
  'KIT-2: the stocked products a quantity of a product moves: a kit''s components (quantity x BOM quantity), else the product itself.';
