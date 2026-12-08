-- CONS-1: consignment returns in one transaction, and a stock function no longer open to every user.
--
-- 1. consignment_adjust_warehouse_stock(product, warehouse, delta) is SECURITY DEFINER and was executable by
--    every signed-in user (authenticated): anyone could move any warehouse stock with a direct API call, with
--    no permission check. Its only callers are the consignment dispatch and settlement functions (SECURITY
--    DEFINER, run as the owner) and the app's server (service_role), so EXECUTE is revoked from PUBLIC, anon
--    and authenticated. service_role keeps it. The function body is left as it is (KIT-2 may have replaced it).
-- 2. create_consignment_return_atomic(payload): the Returns screen (createConsignmentReturnAction) used to
--    update the partner's consignment stock, then the warehouse stock line by line, then insert the return
--    document, each as a separate request (a failure half-way left them disagreeing), and it wrote no
--    stock_movements at all. Now one function does it all or nothing:
--      - checks every line against what the partner still holds (the same product on two lines added up);
--      - writes the return document (consignment_returns) dated the return date (closed periods refused);
--      - lowers the partner's remaining consignment stock;
--      - puts the goods back into the warehouse, onto the lots that went out to this partner (LOT-3), a kit
--        (products.is_composite) as its components (quantity × BOM quantity), like KIT-1/KIT-2;
--      - writes one 'in' stock movement per stocked product (reference_type 'consignment_return', the return).
--    FIFO: a dispatch takes no FIFO layers (they are taken when the partner's sales are invoiced), so a return
--    adds none.
-- One self-contained file: functions and grants only, no data changes.

DO $cons1$
BEGIN
  IF to_regprocedure('public.consignment_adjust_warehouse_stock(uuid,uuid,numeric)') IS NOT NULL THEN
    EXECUTE $ddl$REVOKE ALL ON FUNCTION public.consignment_adjust_warehouse_stock(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated$ddl$;
    EXECUTE $ddl$GRANT EXECUTE ON FUNCTION public.consignment_adjust_warehouse_stock(uuid, uuid, numeric) TO service_role$ddl$;
  END IF;

  IF to_regclass('public.consignment_returns') IS NOT NULL
     AND to_regclass('public.consignment_inventory') IS NOT NULL
     AND to_regclass('public.consignment_partners') IS NOT NULL THEN
    EXECUTE $ddl$
CREATE OR REPLACE FUNCTION public.create_consignment_return_atomic(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_partner_id     UUID := NULLIF(p_payload->>'partner_id', '')::uuid;
  v_warehouse_id   UUID := NULLIF(p_payload->>'warehouse_id', '')::uuid;
  v_warehouse_name TEXT := NULLIF(btrim(p_payload->>'warehouse_name'), '');
  v_return_date    DATE := COALESCE(NULLIF(p_payload->>'return_date', '')::date, public.document_today());
  v_notes          TEXT := NULLIF(btrim(p_payload->>'notes'), '');
  v_return_no      TEXT := NULLIF(btrim(p_payload->>'return_no'), '');
  v_created_by     UUID := COALESCE(auth.uid(), NULLIF(p_payload->>'created_by', '')::uuid);
  v_items          JSONB := COALESCE(p_payload->'items', '[]'::jsonb);
  v_wanted         JSONB := '{}'::jsonb;
  v_item           JSONB;
  v_product_id     UUID;
  v_qty            NUMERIC;
  v_key            TEXT;
  v_inv            RECORD;
  v_remaining      NUMERIC;
  v_snapshot       JSONB := '[]'::jsonb;
  v_partner_name   TEXT;
  v_return_id      UUID;
  v_parts          JSONB;
  v_part           TEXT;
  v_part_qty       NUMERIC;
  v_kit            BOOLEAN;
  v_kit_name       TEXT;
  v_comp           RECORD;
  v_result         JSONB;
BEGIN
  -- The app checks can_manage_consignments and calls this with the server client; a signed-in caller is
  -- checked here as well.
  IF auth.uid() IS NOT NULL AND NOT public.user_has_permission('can_manage_consignments') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'forbidden: İcazəniz yoxdur';
  END IF;
  IF v_partner_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'partner_required: Tərəfdaş seçin';
  END IF;
  IF v_warehouse_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'warehouse_required: Anbar seçin';
  END IF;
  SELECT COALESCE(company_name, name) INTO v_partner_name FROM public.consignment_partners WHERE id = v_partner_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'partner_not_found: Tərəfdaş tapılmadı';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = v_warehouse_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'warehouse_not_found: Anbar tapılmadı';
  END IF;

  -- What comes back, per product (the same product on several lines added up).
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    BEGIN
      v_product_id := NULLIF(v_item->>'product_id', '')::uuid;
      v_qty := COALESCE(NULLIF(v_item->>'quantity', '')::numeric, 0);
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_item: Sətirdə məhsul və ya miqdar yanlışdır';
    END;
    CONTINUE WHEN v_product_id IS NULL OR v_qty <= 0;
    v_wanted := jsonb_set(v_wanted, ARRAY[v_product_id::text],
      to_jsonb(COALESCE((v_wanted->>v_product_id::text)::numeric, 0) + v_qty), true);
  END LOOP;
  IF v_wanted = '{}'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'items_required: Qaytarılan məhsulu seçin';
  END IF;

  -- Every line against what the partner still holds, rows locked, before anything changes.
  FOR v_key IN SELECT jsonb_object_keys(v_wanted) ORDER BY 1 LOOP
    v_product_id := v_key::uuid;
    v_qty := (v_wanted->>v_key)::numeric;
    SELECT * INTO v_inv FROM public.consignment_inventory
    WHERE partner_id = v_partner_id AND product_id = v_product_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('not_in_partner_stock: %s tərəfdaşda yoxdur',
        COALESCE((SELECT name FROM public.products WHERE id = v_product_id), v_key));
    END IF;
    v_remaining := GREATEST(0, COALESCE(v_inv.delivered_qty, 0) - COALESCE(v_inv.sold_qty, 0) - COALESCE(v_inv.returned_qty, 0));
    IF v_qty - v_remaining > 0.000000001 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('remaining_qty: %s: tərəfdaşda qalan %s', v_inv.product_name,
        trim(to_char(v_remaining, 'FM999999990.###')));
    END IF;
    v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
      'product_id', v_product_id,
      'product_code', v_inv.product_code,
      'product_name', v_inv.product_name,
      'category', v_inv.category,
      'unit', COALESCE(v_inv.unit, 'Ədəd'),
      'quantity', v_qty,
      'unit_price', COALESCE(v_inv.unit_price, 0)));
  END LOOP;

  -- The return document, and every row it writes, on the return date.
  PERFORM public.use_document_date(v_return_date);
  IF v_return_no IS NULL THEN
    v_return_no := 'CR-' || EXTRACT(YEAR FROM NOW())::text || '-' || floor(random() * 90000 + 10000)::int::text;
  END IF;
  INSERT INTO public.consignment_returns (
    return_no, partner_id, warehouse_id, warehouse_name, return_date, items, notes, created_by
  ) VALUES (
    v_return_no, v_partner_id, v_warehouse_id, v_warehouse_name, v_return_date, v_snapshot, v_notes, v_created_by
  )
  RETURNING id INTO v_return_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_snapshot) LOOP
    v_product_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'quantity')::numeric;

    UPDATE public.consignment_inventory
    SET returned_qty = COALESCE(returned_qty, 0) + v_qty,
        remaining_qty = GREATEST(0, COALESCE(delivered_qty, 0) - COALESCE(sold_qty, 0) - (COALESCE(returned_qty, 0) + v_qty)),
        updated_at = NOW()
    WHERE partner_id = v_partner_id AND product_id = v_product_id;

    SELECT COALESCE(is_composite, false), name INTO v_kit, v_kit_name FROM public.products WHERE id = v_product_id;
    -- A kit comes back as its components (merge_stock_demand: quantity × BOM quantity), else the product.
    v_parts := public.merge_stock_demand('{}'::jsonb, v_product_id, v_qty);
    FOR v_part IN SELECT jsonb_object_keys(v_parts) ORDER BY 1 LOOP
      v_part_qty := (v_parts->>v_part)::numeric;
      SELECT id, name, unit, COALESCE(is_service, false) AS svc INTO v_comp FROM public.products WHERE id = v_part::uuid;
      CONTINUE WHEN v_comp.svc;
      -- LOT-3: back onto the lots that went out to this partner (latest first), else a new return lot.
      PERFORM public.lot_ctx_begin(jsonb_build_object(
        'doc_type', 'consignment_return', 'doc_id', v_return_id, 'doc_no', v_return_no, 'product_id', v_comp.id,
        'counterparty_type', 'partner', 'counterparty_id', v_partner_id,
        'lots', public._lot_partner_return_lots(v_partner_id, v_comp.id, v_part_qty),
        'new_lot', jsonb_build_object('origin_type', 'return')));
      PERFORM public.adjust_warehouse_stock(v_comp.id, v_warehouse_id, v_part_qty);
      PERFORM public.lot_ctx_end();
      INSERT INTO public.stock_movements (
        product_id, warehouse_id, movement_type, quantity, unit,
        reference_type, reference_id, description, created_by
      ) VALUES (
        v_comp.id, v_warehouse_id, 'in', v_part_qty,
        CASE WHEN v_kit THEN COALESCE(v_comp.unit, 'Ədəd') ELSE COALESCE(v_item->>'unit', v_comp.unit, 'Ədəd') END,
        'consignment_return', v_return_id,
        format('Əmanət qaytarma %s — %s', v_return_no, COALESCE(v_partner_name, ''))
          || CASE WHEN v_kit THEN format(' — %s (%s)', v_comp.name, v_kit_name) ELSE '' END,
        v_created_by
      );
    END LOOP;
  END LOOP;
  PERFORM public.use_document_date(NULL);

  SELECT to_jsonb(r) || jsonb_build_object('partner_name', v_partner_name)
  INTO v_result
  FROM public.consignment_returns r WHERE r.id = v_return_id;
  RETURN v_result;
END;
$function$
    $ddl$;
    EXECUTE $ddl$COMMENT ON FUNCTION public.create_consignment_return_atomic(jsonb) IS
  'CONS-1: a consignment return in one transaction: partner stock, warehouse stock (kits as components, lots), movements and the document.'$ddl$;
    EXECUTE $ddl$REVOKE ALL ON FUNCTION public.create_consignment_return_atomic(jsonb) FROM PUBLIC, anon, authenticated$ddl$;
    EXECUTE $ddl$GRANT EXECUTE ON FUNCTION public.create_consignment_return_atomic(jsonb) TO service_role$ddl$;
  END IF;
END
$cons1$;
