-- SEC-2: every SECURITY DEFINER function that writes data checks the caller, or logged-in users
-- cannot call it at all.
--
-- After SEC-1 (anon closed), 59 SECURITY DEFINER functions in public still wrote data with no check
-- of auth.uid() or a permission helper, and every logged-in user could call them through
-- /rest/v1/rpc/<name>, whatever their role. This migration:
--   1. adds public._require_any_permission(text[]): admin or any listed permission; requests with no
--      user (service-role server actions, cron, SQL) pass, as the existing _authorize helpers do;
--   2. checks the permission at the top of the three functions the app calls with the user's own
--      client (create_manual_expense_transaction, rate_supplier_delivery,
--      process_mixed_dimensional_sale);
--   3. adds post_production_expense_cash(...), the checked entry point the production expense action
--      now calls instead of post_cash_transaction (which sales, purchases, payroll and cash functions
--      call internally, so a check inside it would refuse those flows);
--   4. revokes EXECUTE from public, anon and authenticated on the other 56: internal helpers called
--      only from other SECURITY DEFINER functions or triggers (they run as the owner and keep
--      working), functions the server calls with the service-role key, and unused functions.
-- Idempotent; functions a tenant does not have (modules) are skipped with a NOTICE.
-- Test: supabase/tests/function_auth.sql.

-- 1. Permission helper ------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._require_any_permission(p_permissions text[])
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    -- No request user: the service-role key (server actions that checked the permission
    -- themselves, cron, the guard agent) or SQL run by the owner. anon is closed by SEC-1, and
    -- refused here as well in case a grant comes back.
    IF coalesce(auth.role(), auth.jwt() ->> 'role', '') = 'anon' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    RETURN;
  END IF;
  IF public.is_active_user() AND public.user_is_admin() THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_permissions) AS k WHERE public.require_permission(k)) THEN
    RETURN;
  END IF;
  RAISE EXCEPTION 'forbidden: %', array_to_string(p_permissions, ' / ') USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public._require_any_permission(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._require_any_permission(text[]) TO service_role;

-- 2. Checks in the functions the app calls with the user's client -----------------------------

-- create_manual_expense_transaction: can_manage_expenses
DO $sec2$
BEGIN
  IF to_regprocedure('public.create_manual_expense_transaction(text,numeric,uuid,text,text,uuid)') IS NULL THEN
    RAISE NOTICE 'SEC-2: create_manual_expense_transaction not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.create_manual_expense_transaction(p_category text, p_amount numeric, p_account_id uuid, p_description text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_created_by uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tx_id UUID;
  v_category_id UUID;
  v_desc TEXT;
BEGIN
  -- SEC-2: same permission as createExpenseAction (src/lib/actions/finance.ts).
  PERFORM public._require_any_permission(ARRAY['can_manage_expenses']);
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_amount' USING ERRCODE = '22023';
  END IF;
  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'account_required' USING ERRCODE = '22023';
  END IF;

  v_category_id := resolve_financial_category_id(p_category, 'EXPENSE');
  v_desc := COALESCE(NULLIF(trim(p_description), ''), NULLIF(trim(p_notes), ''), p_category, 'Əl ilə xərc');

  v_tx_id := post_cash_transaction(
    p_account_id,
    'Məxaric',
    p_amount,
    COALESCE(p_category, 'Digər'),
    v_desc,
    NULL,
    'manual_expense',
    NULL
  );

  UPDATE transactions
  SET
    unified_type = 'EXPENSE',
    category_id = v_category_id,
    reference_type = 'manual_expense',
    description = v_desc,
    transaction_date = COALESCE(transaction_date, created_at, NOW()),
    created_by = p_created_by
  WHERE id = v_tx_id;

  RETURN v_tx_id;
END;
$function$;
$def$;
END;
$sec2$;

-- rate_supplier_delivery: can_create_purchase
DO $sec2$
BEGIN
  IF to_regprocedure('public.rate_supplier_delivery(uuid,integer,integer,text)') IS NULL
     OR to_regclass('public.supplier_delivery_ratings') IS NULL THEN
    RAISE NOTICE 'SEC-2: rate_supplier_delivery not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.rate_supplier_delivery(p_purchase_id uuid, p_quality integer, p_speed integer, p_notes text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_supplier UUID;
BEGIN
  -- SEC-2: same permission as rateSupplierDeliveryAction (src/modules/purchases/actions/supplierRating.ts).
  PERFORM public._require_any_permission(ARRAY['can_create_purchase']);
  IF p_quality IS NULL OR p_quality < 1 OR p_quality > 5 THEN
    RAISE EXCEPTION 'invalid_quality_score' USING ERRCODE = '22023';
  END IF;
  IF p_speed IS NULL OR p_speed < 1 OR p_speed > 5 THEN
    RAISE EXCEPTION 'invalid_delivery_score' USING ERRCODE = '22023';
  END IF;

  SELECT supplier_id INTO v_supplier
    FROM public.purchases
   WHERE id = p_purchase_id;

  IF v_supplier IS NULL THEN
    RAISE EXCEPTION 'purchase_or_supplier_not_found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.supplier_delivery_ratings (
    supplier_id,
    purchase_id,
    quality_score,
    delivery_speed_score,
    notes
  )
  VALUES (v_supplier, p_purchase_id, p_quality, p_speed, NULLIF(trim(COALESCE(p_notes, '')), ''))
  ON CONFLICT (purchase_id) DO UPDATE
    SET
      quality_score = EXCLUDED.quality_score,
      delivery_speed_score = EXCLUDED.delivery_speed_score,
      notes = EXCLUDED.notes;

  UPDATE public.suppliers s
     SET
       quality_score = agg.quality_avg,
       delivery_speed_score = agg.speed_avg,
       rating_count = agg.rating_count
    FROM (
      SELECT
        supplier_id,
        ROUND(AVG(quality_score)::NUMERIC, 2) AS quality_avg,
        ROUND(AVG(delivery_speed_score)::NUMERIC, 2) AS speed_avg,
        COUNT(*)::INT AS rating_count
      FROM public.supplier_delivery_ratings
      WHERE supplier_id = v_supplier
      GROUP BY supplier_id
    ) agg
   WHERE s.id = agg.supplier_id;
END;
$function$;
$def$;
END;
$sec2$;

-- process_mixed_dimensional_sale: can_create_invoice, can_edit_posted_sales
DO $sec2$
BEGIN
  IF to_regprocedure('public.process_mixed_dimensional_sale(uuid,uuid,text,text,numeric,integer,uuid)') IS NULL THEN
    RAISE NOTICE 'SEC-2: process_mixed_dimensional_sale not present, skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.process_mixed_dimensional_sale(p_product_id uuid, p_warehouse_id uuid, p_item_type text, p_sale_mode text DEFAULT NULL::text, p_amount numeric DEFAULT 0, p_piece_count integer DEFAULT 1, p_sale_item_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$

DECLARE

  v_product RECORD;

  v_base_length NUMERIC;

  v_remaining NUMERIC;

  v_target INTEGER;

  v_piece RECORD;

  v_new_piece_id UUID;

  v_leftover NUMERIC;

  v_steps JSONB := '[]'::jsonb;

  v_scrap JSONB := '[]'::jsonb;

  v_i INTEGER;

BEGIN
  -- SEC-2: called from the sales invoice form (submitSale), which needs can_create_invoice (/sales/new) or can_edit_posted_sales.
  PERFORM public._require_any_permission(ARRAY['can_create_invoice', 'can_edit_posted_sales']);

  -- LOT-3: the sale line's context (Polywood pieces keep their lot; an accessory out FEFO).

  IF p_sale_item_id IS NOT NULL THEN

    PERFORM public.lot_ctx_begin((

      SELECT jsonb_build_object('doc_type', 'sale', 'doc_id', si.sale_id, 'doc_line_id', si.id, 'doc_no', s.doc_no,

                                'product_id', p_product_id, 'counterparty_type', 'customer', 'counterparty_id', s.customer_id)

      FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id WHERE si.id = p_sale_item_id));

  END IF;

  IF p_item_type IS NULL THEN

    RAISE EXCEPTION 'item_type is required';

  END IF;



  IF p_item_type = 'service' THEN

    PERFORM public.lot_ctx_end();

    RETURN jsonb_build_object('ok', true, 'item_type', 'service', 'steps', v_steps);

  END IF;



  IF p_product_id IS NULL THEN

    RAISE EXCEPTION 'product_id is required';

  END IF;



  SELECT * INTO v_product FROM products WHERE id = p_product_id FOR UPDATE;

  IF NOT FOUND THEN

    RAISE EXCEPTION 'Product % not found', p_product_id;

  END IF;



  IF p_item_type = 'accessory' THEN

    IF p_amount IS NULL OR p_amount <= 0 THEN

      RAISE EXCEPTION 'Accessory quantity must be positive';

    END IF;

    IF COALESCE(v_product.stock, 0) < p_amount THEN

      RAISE EXCEPTION 'Insufficient stock for "%": have %, need %', v_product.name, v_product.stock, p_amount;

    END IF;

    -- Out of the line's warehouse (default when none is sent), fix F3.

    PERFORM public._stock_move_doc(p_product_id, p_warehouse_id, -p_amount, true);

    PERFORM public.lot_ctx_end();

    RETURN jsonb_build_object('ok', true, 'item_type', 'accessory', 'deducted', p_amount);

  END IF;



  IF p_item_type <> 'dimensional' THEN

    RAISE EXCEPTION 'Unknown item_type %', p_item_type;

  END IF;



  IF p_warehouse_id IS NULL THEN

    RAISE EXCEPTION 'warehouse_id is required for dimensional items';

  END IF;



  v_base_length := COALESCE(v_product.base_length, v_product.full_sheet_length_m, 4);



  IF p_sale_mode = 'full_sheet' THEN

    v_target := ROUND(COALESCE(p_amount, 0))::INTEGER;

    IF v_target <= 0 THEN

      RAISE EXCEPTION 'Full sheet quantity must be positive';

    END IF;



    FOR v_piece IN

      SELECT * FROM polywood_pieces

      WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id

        AND status = 'available' AND piece_type = 'full'

        AND ABS(length_m - v_base_length) < 0.001

      ORDER BY created_at ASC

      LIMIT v_target

      FOR UPDATE

    LOOP

      UPDATE polywood_pieces

      SET status = 'sold', sale_item_id = p_sale_item_id, updated_at = NOW()

      WHERE id = v_piece.id;

      v_steps := v_steps || jsonb_build_object(

        'piece_id', v_piece.id, 'action', 'consume', 'used_length', v_base_length

      );

      v_target := v_target - 1;

    END LOOP;



    IF v_target > 0 THEN

      RAISE EXCEPTION 'Insufficient full sheets for "%": missing % sheet(s)', v_product.name, v_target;

    END IF;



  ELSIF p_sale_mode IN ('meter', 'linear_m') THEN

    IF p_amount IS NULL OR p_amount <= 0 THEN

      RAISE EXCEPTION 'Length must be positive';

    END IF;



    FOR v_i IN 1..GREATEST(COALESCE(p_piece_count, 1), 1) LOOP

      v_remaining := ROUND(p_amount, 3);



      -- 1) Exact-length piece first (prefer an off-cut over a full sheet).

      SELECT * INTO v_piece FROM polywood_pieces

      WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id

        AND status = 'available' AND ABS(length_m - v_remaining) < 0.001

      ORDER BY (piece_type = 'cut') DESC, created_at ASC

      LIMIT 1

      FOR UPDATE;



      IF FOUND THEN

        UPDATE polywood_pieces

        SET status = 'sold', sale_item_id = p_sale_item_id, updated_at = NOW()

        WHERE id = v_piece.id;

        v_steps := v_steps || jsonb_build_object(

          'piece_id', v_piece.id, 'action', 'consume', 'used_length', v_remaining

        );

        CONTINUE;

      END IF;



      -- 2) Smallest larger off-cut, else smallest larger full sheet.

      SELECT * INTO v_piece FROM polywood_pieces

      WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id

        AND status = 'available' AND piece_type = 'cut'

        AND length_m > v_remaining + 0.001

      ORDER BY length_m ASC

      LIMIT 1

      FOR UPDATE;



      IF NOT FOUND THEN

        SELECT * INTO v_piece FROM polywood_pieces

        WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id

          AND status = 'available' AND piece_type = 'full'

          AND length_m > v_remaining + 0.001

        ORDER BY length_m ASC

        LIMIT 1

        FOR UPDATE;

      END IF;



      IF NOT FOUND THEN

        RAISE EXCEPTION 'Insufficient material for "%" (need %m more)', v_product.name, v_remaining;

      END IF;



      v_leftover := ROUND(v_piece.length_m - v_remaining, 3);



      IF v_piece.piece_type = 'full' THEN

        -- Full sheet is consumed as raw material; remnant becomes a new off-cut.

        UPDATE polywood_pieces

        SET status = 'consumed', sale_item_id = p_sale_item_id, updated_at = NOW()

        WHERE id = v_piece.id;

        v_steps := v_steps || jsonb_build_object(

          'piece_id', v_piece.id, 'action', 'split_full',

          'used_length', v_remaining, 'scrap_length', v_leftover

        );



        IF v_leftover > 0.001 THEN

          INSERT INTO polywood_pieces (product_id, warehouse_id, length_m, piece_type, status, notes)

          VALUES (

            p_product_id, p_warehouse_id, v_leftover, 'cut', 'available',

            'Auto remnant from sale item ' || COALESCE(p_sale_item_id::text, 'n/a')

          )

          RETURNING id INTO v_new_piece_id;

          v_scrap := v_scrap || jsonb_build_object('piece_id', v_new_piece_id, 'length_m', v_leftover);

        END IF;

      ELSE

        -- Off-cut: shrink the existing piece in place, no new row needed.

        UPDATE polywood_pieces

        SET length_m = v_leftover, updated_at = NOW()

        WHERE id = v_piece.id;

        v_steps := v_steps || jsonb_build_object(

          'piece_id', v_piece.id, 'action', 'partial',

          'used_length', v_remaining, 'remaining_on_piece', v_leftover

        );

      END IF;

    END LOOP;

  ELSE

    RAISE EXCEPTION 'Unknown sale_mode % for dimensional item', p_sale_mode;

  END IF;



  IF p_sale_item_id IS NOT NULL THEN

    UPDATE sale_items

    SET polywood_cut_details = jsonb_build_object('steps', v_steps, 'scrap_created', v_scrap)

    WHERE id = p_sale_item_id;

  END IF;



  -- Keep products.stock in sync as "total metres currently in stock" for dimensional items.

  UPDATE products

  SET stock = (

    SELECT COALESCE(SUM(length_m), 0)

    FROM polywood_pieces

    WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id AND status = 'available'

  )

  WHERE id = p_product_id;



  PERFORM public.lot_ctx_end();



  RETURN jsonb_build_object('ok', true, 'item_type', 'dimensional', 'steps', v_steps, 'scrap_created', v_scrap);

END;

$function$;
$def$;
END;
$sec2$;

-- 3. Production expense cash entry point -----------------------------------------------------

DO $sec2$
BEGIN
  IF to_regclass('public.production_orders') IS NULL THEN
    RAISE NOTICE 'SEC-2: production module not installed, post_production_expense_cash skipped';
    RETURN;
  END IF;
  EXECUTE $def$
CREATE OR REPLACE FUNCTION public.post_production_expense_cash(
  p_account_id uuid,
  p_amount numeric,
  p_category text,
  p_notes text,
  p_production_order_id uuid,
  p_source_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  -- Same permission as addProductionExpenseAction (can_manage_production, or its legacy alias).
  PERFORM public._require_any_permission(ARRAY['can_manage_production', 'can_manage_products']);
  RETURN public.post_cash_transaction(
    p_account_id, 'Məxaric', p_amount, p_category, p_notes,
    p_production_order_id, 'production_expense', p_source_id
  );
END;
$fn$;
$def$;
  REVOKE ALL ON FUNCTION public.post_production_expense_cash(uuid, numeric, text, text, uuid, uuid) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.post_production_expense_cash(uuid, numeric, text, text, uuid, uuid) TO authenticated, service_role;
END;
$sec2$;

-- 4. Closed to logged-in users ------------------------------------------------------------------

DO $sec2$
DECLARE
  v_sig text;
  v_fn regprocedure;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    -- Internal helpers: only other SECURITY DEFINER functions or triggers call them
    'public._date_change_set_header(text,uuid,date,date,jsonb,jsonb)',
    'public._fifo_consume_for_document(uuid,numeric,text,uuid,numeric)',
    'public._imports_cost_lines(import_cost_lines,import_shipments,numeric,numeric,jsonb,date)',
    'public._imports_log_event(uuid,text,date,text,jsonb)',
    'public._imports_op_put(text,text,uuid,jsonb)',
    'public._imports_set_allocations(import_cost_lines,jsonb)',
    'public._imports_true_up(uuid,uuid,text,text)',
    'public._inventory_count_log(uuid,text,text,uuid,jsonb)',
    'public._inventory_count_set_stock(uuid,uuid,numeric,numeric,jsonb)',
    'public._lot_create(uuid,jsonb)',
    'public._lot_for_inbound_line(jsonb,uuid,numeric,jsonb)',
    'public._lot_link_batch(text,uuid,uuid,uuid)',
    'public._lot_new(uuid,jsonb,numeric)',
    'public._lot_post(uuid,uuid,uuid,numeric,text,text,jsonb,uuid,timestamp with time zone)',
    'public._lot_purchase_ctx(uuid,uuid,numeric)',
    'public._lot_unassigned(uuid)',
    'public._post_payment_lines(text,jsonb,text,text,text,uuid,text)',
    'public._reverse_purchase_invoice_posting(uuid,text,text,boolean)',
    'public._stock_move_doc(uuid,uuid,numeric,boolean)',
    'public._stock_row_for(uuid,uuid)',
    'public._stock_sync_polywood_rows(uuid)',
    'public.chatter_follow(text,uuid,uuid)',
    'public.create_safety_stock_request(uuid)',
    'public.crm_stage_for_code(text,uuid)',
    'public.guard_scheduled_run(text)',
    'public.log_erp_event(text,text,uuid,jsonb,uuid,text,jsonb)',
    'public.next_expense_doc_no(date)',
    'public.next_import_shipment_no(date)',
    'public.next_lot_no(date)',
    'public.next_purchase_doc_no(text)',
    'public.next_sales_doc_no(text)',
    'public.post_cash_transaction(uuid,text,numeric,text,text,uuid,text,uuid)',
    'public.refresh_customer_ar_balance(uuid)',
    'public.refresh_supplier_ap_balance(uuid)',
    'public.reverse_document_cash_transactions(text,uuid,text,text)',
    'public.rollback_mixed_dimensional_sale(uuid)',
    'public.stock_move(uuid,uuid,numeric,boolean)',
    -- Server-only: the app calls them with the service-role client after its own permission check
    'public.adjust_warehouse_stock(uuid,uuid,numeric)',
    'public.cancel_stock_transfer(uuid,text,uuid)',
    'public.create_consignment_dispatch_atomic(jsonb)',
    'public.create_product_with_bom_atomic(jsonb,jsonb,boolean)',
    'public.import_shipment_save_draft(uuid,jsonb,jsonb,jsonb,jsonb,uuid)',
    'public.lot_insert_inbound_pieces(jsonb,jsonb,jsonb)',
    'public.merge_partners(uuid,uuid)',
    'public.next_initial_balance_doc_no(text)',
    'public.next_inventory_count_doc_no()',
    'public.set_consignment_initial_balance_atomic(jsonb)',
    'public.settle_consignment_partner_atomic(jsonb)',
    -- Nothing calls them (dropped by 20261208110000_drop_unused_functions.sql once Del approves)
    'public.apply_invoice_payment_date(uuid,uuid,date)',
    'public.complete_custom_production_delivery_atomic(uuid,uuid)',
    'public.delete_document_cash_transactions(text,uuid,text)',
    'public.post_cash_transaction(jsonb)',
    'public.post_sale(uuid,uuid,uuid,uuid,jsonb,numeric,text)',
    'public.revert_purchase_stock(uuid)',
    'public.void_purchase_invoice(uuid)',
    'public.void_sale_invoice(uuid)'
  ]
  LOOP
    v_fn := to_regprocedure(v_sig);
    IF v_fn IS NULL THEN
      RAISE NOTICE 'SEC-2: % not present, skipped', v_sig;
      CONTINUE;
    END IF;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);
  END LOOP;
END;
$sec2$;
