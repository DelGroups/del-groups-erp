-- PIECES-GENERAL: any product can be "sold with cutting" (cable, hose, pipe, sheets, glass), not only plywood.
--   * products: how it is cut (cut_mode length | area), the name of a full unit, the smallest usable remnant, the
--     cut step. A piece's polywood_pieces.length_m stays its measure in the product's stock unit: metres, or m² for
--     an area product (its sides are then in side_l / side_w), so every stock, count, transfer and FIFO function
--     that adds length_m up keeps working. For an area product full_sheet_length_m is the m² of a full sheet.
--   * a cut takes the piece that leaves least, the oldest among equals, or the piece picked on the line. An area
--     cut leaves one or two rectangles. An off-cut keeps the age of the piece it comes from.
--   * a remainder under the smallest usable remnant is scrap: an inventory_writeoffs document linked to the sale
--     line, out of FIFO, Dt inventory_shortage / Kt inventory_goods. Cancelling the sale undoes it.
--   * pieces can be written off by hand (damaged goods), with the same cost posting.
--   * product_units: an approximate unit (1 kg is about 120 pieces) with the weighed quantity kept on the line,
--     and its own price.
-- No document, stock or journal is changed. Safe to run twice. Run BEFORE the deploy that turns PIECES_GENERAL on.

alter table public.products add column if not exists cut_mode text;
alter table public.products add column if not exists cut_unit_name text;
alter table public.products add column if not exists cut_min_remnant numeric;
alter table public.products add column if not exists cut_step numeric;
alter table public.products add column if not exists weight_tolerance_pct numeric;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'products_cut_mode_check') then
    alter table public.products add constraint products_cut_mode_check check (cut_mode in ('length', 'area'));
    alter table public.products add constraint products_cut_numbers_check
      check (coalesce(cut_min_remnant, 0) >= 0 and coalesce(cut_step, 0.01) > 0 and coalesce(weight_tolerance_pct, 0) between 0 and 100);
  end if;
end $$;
comment on column public.products.cut_mode is 'Sold with cutting: length (metres) or area (m²). Null on an is_dimensional product means length.';
comment on column public.products.cut_min_remnant is 'A remainder shorter than this (m; the shorter side for area) is scrap.';

alter table public.polywood_pieces add column if not exists side_l numeric;
alter table public.polywood_pieces add column if not exists side_w numeric;
comment on column public.polywood_pieces.length_m is 'The piece in the product''s stock unit: metres, or m² when products.cut_mode is area.';

-- cut_piece_id: the piece picked on the line to cut from (null = automatic). sale_item_id: the document is the scrap of
-- cutting that sale line, made and undone with the sale.
do $$
begin
  if to_regclass('public.sale_items') is not null then
    alter table public.sale_items add column if not exists cut_piece_id uuid;
  end if;
  if to_regclass('public.inventory_writeoffs') is not null then
    alter table public.inventory_writeoffs add column if not exists sale_item_id uuid;
    alter table public.inventory_writeoffs add column if not exists total_cost numeric(14,2);
  end if;
end $$;

alter table public.product_units add column if not exists is_approx boolean not null default false;
alter table public.product_units add column if not exists sale_price numeric;
alter table public.product_units add column if not exists purchase_price numeric;
comment on column public.product_units.sale_price is 'The price of one of this unit; null: the product''s price times the factor.';
comment on column public.product_units.is_approx is 'The factor is approximate (1 piece is about 0.0083 kg): the line keeps the weighed quantity.';

update public.products set cut_mode = 'length' where cut_mode is null and is_dimensional and inventory_mode = 'polywood';

create or replace function public.sync_dimensional_product_fields()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  if new.is_dimensional is true then
    if new.inventory_mode is null or new.inventory_mode = 'standard' then
      new.inventory_mode := 'polywood';
    end if;
    if new.cut_mode = 'area' and coalesce(new.base_length, 0) > 0 and coalesce(new.base_width, 0) > 0 then
      -- The stock unit of an area product is m²: a full sheet's measure.
      new.full_sheet_length_m := round(new.base_length * new.base_width, 3);
    elsif new.base_length is not null then
      new.full_sheet_length_m := new.base_length;
    elsif new.full_sheet_length_m is not null then
      new.base_length := new.full_sheet_length_m;
    end if;
  elsif new.inventory_mode = 'polywood' then
    new.is_dimensional := true;
    if new.base_length is null then
      new.base_length := coalesce(new.full_sheet_length_m, 4);
    end if;
    if new.full_sheet_length_m is null then
      new.full_sheet_length_m := new.base_length;
    end if;
  end if;
  return new;
end;
$function$;

-- The way a product is cut cannot change while it has pieces: their measure would mean something else.
create or replace function public._products_cut_mode_guard()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  if (coalesce(new.cut_mode, 'length') is distinct from coalesce(old.cut_mode, 'length')
      or (new.cut_mode = 'area' and (new.base_length is distinct from old.base_length or new.base_width is distinct from old.base_width)))
     and exists (select 1 from public.polywood_pieces where product_id = new.id and status = 'available') then
    raise exception using errcode = '22023', message = format('cut_mode_has_pieces: %s', new.name);
  end if;
  return new;
end;
$function$;
drop trigger if exists trg_products_cut_mode_guard on public.products;
create trigger trg_products_cut_mode_guard before update of cut_mode, base_length, base_width on public.products
  for each row execute function public._products_cut_mode_guard();

-- The sides of an area product's piece, where the caller gives only its m².
create or replace function public._polywood_piece_sides()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
declare
  v_p record;
begin
  select cut_mode, base_length, base_width, full_sheet_length_m into v_p from public.products where id = new.product_id;
  if v_p.cut_mode is distinct from 'area' or coalesce(v_p.base_width, 0) <= 0 then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.length_m = old.length_m then
    return new;
  end if;
  if coalesce(new.side_l, 0) > 0 and coalesce(new.side_w, 0) > 0 and abs(new.side_l * new.side_w - new.length_m) < 0.002 then
    return new;
  end if;
  if abs(new.length_m - v_p.full_sheet_length_m) < 0.001 then
    new.side_l := v_p.base_length;
    new.side_w := v_p.base_width;
  else
    -- Not known: a strip of the full width (or of the width it had).
    new.side_w := coalesce(nullif(new.side_w, 0), v_p.base_width);
    new.side_l := round(new.length_m / new.side_w, 4);
  end if;
  return new;
end;
$function$;
drop trigger if exists trg_polywood_piece_sides on public.polywood_pieces;
create trigger trg_polywood_piece_sides before insert or update of length_m on public.polywood_pieces
  for each row execute function public._polywood_piece_sides();

-- ── Cost of a write-off document's pieces: out of FIFO, Dt inventory_shortage / Kt inventory_goods ──
create or replace function public._writeoff_post_cost(p_doc uuid, p_doc_no text, p_date date, p_product uuid, p_qty numeric)
 returns numeric
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_cost numeric;
  v_prev text := current_setting('app.document_date', true);
begin
  v_cost := public._fifo_consume_for_document(p_product, p_qty, 'inventory_writeoff', p_doc, public.inventory_count_unit_cost(p_product));
  if v_cost > 0 then
    perform public.use_document_date(p_date);
    perform public.create_journal_entry(jsonb_build_object(
      'document_type', 'inventory_writeoff', 'document_id', p_doc, 'source_type', 'inventory_writeoff', 'source_id', p_doc,
      'idempotency_key', 'inventory_writeoff:' || p_doc::text || ':' || gen_random_uuid()::text,
      'description', format('Silinmə — %s', p_doc_no), 'memo', format('Silinmə — %s', p_doc_no),
      'lines', jsonb_build_array(
        jsonb_build_object('account_code', public.gl_account_code_for_role('inventory_shortage'), 'debit', v_cost, 'credit', 0, 'line_memo', 'Silinmə xərci'),
        jsonb_build_object('account_code', public.gl_account_code_for_role('inventory_goods'), 'debit', 0, 'credit', v_cost, 'line_memo', 'Anbar ehtiyatları'))));
    perform set_config('app.document_date', coalesce(v_prev, ''), true);
  end if;
  return v_cost;
end;
$function$;

create or replace function public._writeoff_undo_cost(p_doc uuid, p_reason text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  update public.inventory_batches b set remaining_qty = b.remaining_qty + c.qty
  from (select batch_id, sum(quantity) as qty from public.inventory_batch_consumptions
        where source_type = 'inventory_writeoff' and source_id = p_doc and batch_id is not null group by batch_id) c
  where b.id = c.batch_id;
  delete from public.inventory_batch_consumptions where source_type = 'inventory_writeoff' and source_id = p_doc;
  perform public.reverse_document_journals(p_doc, p_reason);
end;
$function$;

-- The scrap of one cut of a sale line; null when there is nothing to post (the sale is not posted).
create or replace function public._sale_cut_scrap_doc(p_sale_item_id uuid, p_qty numeric)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_line record;
  v_id uuid := gen_random_uuid();
  v_no text;
  v_cost numeric;
begin
  select si.id, si.product_id, si.warehouse_id, s.id as sale_id, s.doc_no, s.doc_date, s.status, s.seller_name,
         p.code, p.name, case when p.cut_mode = 'area' then 'm²' else 'Metr' end as unit
  into v_line
  from public.sale_items si join public.sales s on s.id = si.sale_id join public.products p on p.id = si.product_id
  where si.id = p_sale_item_id;
  if not found or v_line.status is distinct from 'posted' or coalesce(p_qty, 0) <= 0.0005 then
    return null;
  end if;
  select 'DG-' || v_line.doc_no || '-' || (count(*) + 1) into v_no
  from public.inventory_writeoffs w join public.sale_items si on si.id = w.sale_item_id where si.sale_id = v_line.sale_id;
  v_cost := null;
  insert into public.inventory_writeoffs (id, document_number, writeoff_date, warehouse_id, checker_name, items, notes, sale_item_id)
  values (v_id, v_no, v_line.doc_date, v_line.warehouse_id, coalesce(v_line.seller_name, ''), '[]'::jsonb,
          'Kəsim tullantısı — ' || v_line.doc_no, p_sale_item_id);
  v_cost := public._writeoff_post_cost(v_id, v_no, v_line.doc_date, v_line.product_id, p_qty);
  update public.inventory_writeoffs
  set total_cost = v_cost,
      items = jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'product_id', v_line.product_id, 'product_code', v_line.code,
        'product_name', v_line.name, 'quantity', p_qty, 'unit', v_line.unit, 'available_stock', 0, 'cost', v_cost,
        'issue_description', 'Kəsim tullantısı — ' || v_line.doc_no))
  where id = v_id;
  insert into public.stock_movements (product_id, warehouse_id, movement_type, quantity, unit, reference_type, reference_id, source_line_id, description, created_by)
  values (v_line.product_id, v_line.warehouse_id, 'out', p_qty, v_line.unit, 'writeoff', v_id, p_sale_item_id, 'Kəsim tullantısı — ' || v_line.doc_no, auth.uid());
  return v_id;
end;
$function$;

create or replace function public._sale_cut_scrap_undo(p_doc uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  perform public._writeoff_undo_cost(p_doc, 'Satış sətri ləğv edildi');
  delete from public.stock_movements where reference_type = 'writeoff' and reference_id = p_doc;
  delete from public.inventory_writeoffs where id = p_doc and sale_item_id is not null;
end;
$function$;

-- ── Cutting a rectangle out of a piece: what is left ──
-- Returns the one or two rectangles of the straight-cut layout whose bigger remainder is the biggest; null when it does not fit.
create or replace function public._cut_rectangles(p_side_l numeric, p_side_w numeric, p_l numeric, p_w numeric)
 returns jsonb
 language plpgsql
 immutable
 set search_path to 'public'
as $function$
declare
  v_best jsonb;
  v_big numeric := -1;
  o record;
  c jsonb;
  v_max numeric;
begin
  for o in select * from (values (p_l, p_w), (p_w, p_l)) t(a, b) loop
    continue when o.a > p_side_l + 0.0005 or o.b > p_side_w + 0.0005;
    foreach c in array array[
      jsonb_build_array(jsonb_build_array(p_side_l - o.a, p_side_w), jsonb_build_array(o.a, p_side_w - o.b)),
      jsonb_build_array(jsonb_build_array(p_side_l, p_side_w - o.b), jsonb_build_array(p_side_l - o.a, o.b))] loop
      select max((r->>0)::numeric * (r->>1)::numeric) into v_max from jsonb_array_elements(c) r;
      if v_max > v_big + 0.0000001 then
        v_big := v_max;
        v_best := c;
      end if;
    end loop;
  end loop;
  if v_best is null then
    return null;
  end if;
  return coalesce((select jsonb_agg(r) from jsonb_array_elements(v_best) r
                   where (r->>0)::numeric > 0.0005 and (r->>1)::numeric > 0.0005), '[]'::jsonb);
end;
$function$;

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
  v_pick UUID;
  v_width NUMERIC;
  v_min NUMERIC;
  v_rects JSONB;
  v_rect JSONB;
  v_made JSONB;
  v_measure NUMERIC;
  v_used NUMERIC;
  v_waste NUMERIC;
  v_lost BOOLEAN;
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
  -- PIECES-GENERAL: the piece picked on the line, its width (area products) and the smallest usable remnant.
  SELECT cut_piece_id, polywood_width_m INTO v_pick, v_width FROM sale_items WHERE id = p_sale_item_id;
  v_min := COALESCE(v_product.cut_min_remnant, 0);
  v_base_length := CASE WHEN v_product.cut_mode = 'area' THEN COALESCE(v_product.full_sheet_length_m, 4)
                        ELSE COALESCE(v_product.base_length, v_product.full_sheet_length_m, 4) END;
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
  ELSIF p_sale_mode IN ('meter', 'linear_m') AND v_product.cut_mode = 'area' THEN
    -- A rectangle of p_amount x the line's width (a full-width strip when the line has none).
    v_width := COALESCE(NULLIF(v_width, 0), v_product.base_width);
    IF COALESCE(p_amount, 0) <= 0 OR COALESCE(v_width, 0) <= 0 THEN
      RAISE EXCEPTION 'Length and width must be positive';
    END IF;
    FOR v_i IN 1..GREATEST(COALESCE(p_piece_count, 1), 1) LOOP
      SELECT * INTO v_piece FROM polywood_pieces
      WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id AND status = 'available'
        AND ((side_l >= p_amount - 0.0005 AND side_w >= v_width - 0.0005)
          OR (side_l >= v_width - 0.0005 AND side_w >= p_amount - 0.0005))
      ORDER BY (id IS NOT DISTINCT FROM v_pick) DESC, length_m ASC, created_at ASC, (piece_type = 'cut') DESC
      LIMIT 1
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Insufficient material for "%" (no piece fits % x %)', v_product.name, p_amount, v_width;
      END IF;
      v_rects := public._cut_rectangles(v_piece.side_l, v_piece.side_w, p_amount, v_width);
      UPDATE polywood_pieces
      SET status = CASE WHEN jsonb_array_length(v_rects) = 0 THEN 'sold' ELSE 'consumed' END,
          sale_item_id = p_sale_item_id, updated_at = NOW()
      WHERE id = v_piece.id;
      v_made := '[]'::jsonb;
      v_used := ROUND(p_amount * v_width, 3);
      v_leftover := 0;
      v_lost := false;
      FOR v_rect IN SELECT value FROM jsonb_array_elements(v_rects) LOOP
        v_measure := LEAST(ROUND((v_rect->>0)::numeric * (v_rect->>1)::numeric, 3), v_piece.length_m - v_used - v_leftover);
        IF LEAST((v_rect->>0)::numeric, (v_rect->>1)::numeric) < v_min OR v_measure <= 0 THEN
          v_lost := true;
          CONTINUE;
        END IF;
        -- As old as the piece it comes from, so old stock still leaves first.
        INSERT INTO polywood_pieces (product_id, warehouse_id, length_m, side_l, side_w, piece_type, status, notes, lot_id, parent_piece_id, created_at)
        VALUES (p_product_id, p_warehouse_id, v_measure, GREATEST((v_rect->>0)::numeric, (v_rect->>1)::numeric), LEAST((v_rect->>0)::numeric, (v_rect->>1)::numeric),
                'cut', 'available', 'Auto remnant from sale item ' || COALESCE(p_sale_item_id::text, 'n/a'), v_piece.lot_id, v_piece.id, v_piece.created_at)
        RETURNING id INTO v_new_piece_id;
        v_leftover := v_leftover + v_measure;
        v_made := v_made || jsonb_build_object('piece_id', v_new_piece_id, 'length_m', v_measure);
      END LOOP;
      v_waste := CASE WHEN v_lost THEN GREATEST(v_piece.length_m - v_used - v_leftover, 0) ELSE 0 END;
      v_steps := v_steps || jsonb_build_object('piece_id', v_piece.id, 'action', 'split_area', 'side_l', p_amount, 'side_w', v_width,
        'used_length', v_piece.length_m - v_leftover - v_waste, 'made', v_made, 'waste_length', v_waste,
        'writeoff_id', CASE WHEN v_waste > 0.0005 THEN public._sale_cut_scrap_doc(p_sale_item_id, v_waste) END);
    END LOOP;
  ELSIF p_sale_mode IN ('meter', 'linear_m') THEN
    IF p_amount IS NULL OR p_amount <= 0 THEN
      RAISE EXCEPTION 'Length must be positive';
    END IF;
    FOR v_i IN 1..GREATEST(COALESCE(p_piece_count, 1), 1) LOOP
      v_remaining := ROUND(p_amount, 3);
      -- 0) Longer than every piece there is (6 m of 4 m sheets): whole sheets first, then the rest is cut.
      WHILE v_remaining > 0.001 AND NOT EXISTS (
        SELECT 1 FROM polywood_pieces
        WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id
          AND status = 'available' AND length_m > v_remaining - 0.001
      ) LOOP
        SELECT * INTO v_piece FROM polywood_pieces
        WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id
          AND status = 'available' AND piece_type = 'full' AND length_m > v_base_length - 0.001
        ORDER BY length_m DESC, created_at ASC
        LIMIT 1
        FOR UPDATE;
        EXIT WHEN NOT FOUND;
        UPDATE polywood_pieces
        SET status = 'sold', sale_item_id = p_sale_item_id, updated_at = NOW()
        WHERE id = v_piece.id;
        v_steps := v_steps || jsonb_build_object(
          'piece_id', v_piece.id, 'action', 'consume', 'used_length', v_piece.length_m
        );
        v_remaining := ROUND(v_remaining - v_piece.length_m, 3);
      END LOOP;
      CONTINUE WHEN v_remaining <= 0.001;
      -- The piece picked on the line, else the one that leaves least: the exact length, then the shortest longer
      -- off-cut, then the shortest longer full sheet; the oldest of equals.
      SELECT * INTO v_piece FROM polywood_pieces
      WHERE product_id = p_product_id AND warehouse_id = p_warehouse_id
        AND status = 'available' AND length_m > v_remaining - 0.001
      ORDER BY (id IS NOT DISTINCT FROM v_pick) DESC, (ABS(length_m - v_remaining) < 0.001) DESC,
               (piece_type = 'cut') DESC, length_m ASC, created_at ASC
      LIMIT 1
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Insufficient material for "%" (need %m more)', v_product.name, v_remaining;
      END IF;
      v_leftover := ROUND(v_piece.length_m - v_remaining, 3);
      IF v_leftover <= 0.001 THEN
        UPDATE polywood_pieces
        SET status = 'sold', sale_item_id = p_sale_item_id, updated_at = NOW()
        WHERE id = v_piece.id;
        v_steps := v_steps || jsonb_build_object(
          'piece_id', v_piece.id, 'action', 'consume', 'used_length', v_remaining
        );
      ELSIF v_leftover < v_min - 0.0005 THEN
        -- Too short to keep: the whole piece leaves, the rest is scrap.
        UPDATE polywood_pieces
        SET status = 'consumed', sale_item_id = p_sale_item_id, updated_at = NOW()
        WHERE id = v_piece.id;
        v_steps := v_steps || jsonb_build_object(
          'piece_id', v_piece.id, 'action', 'consume', 'used_length', v_remaining, 'waste_length', v_leftover,
          'writeoff_id', public._sale_cut_scrap_doc(p_sale_item_id, v_leftover)
        );
      ELSIF v_piece.piece_type = 'full' THEN
        -- Full sheet is consumed as raw material; remnant becomes a new off-cut.
        UPDATE polywood_pieces
        SET status = 'consumed', sale_item_id = p_sale_item_id, updated_at = NOW()
        WHERE id = v_piece.id;
        v_steps := v_steps || jsonb_build_object(
          'piece_id', v_piece.id, 'action', 'split_full',
          'used_length', v_remaining, 'scrap_length', v_leftover
        );
        INSERT INTO polywood_pieces (product_id, warehouse_id, length_m, piece_type, status, notes, lot_id, parent_piece_id, created_at)
        VALUES (
          p_product_id, p_warehouse_id, v_leftover, 'cut', 'available',
          'Auto remnant from sale item ' || COALESCE(p_sale_item_id::text, 'n/a'), v_piece.lot_id, v_piece.id, v_piece.created_at
        )
        RETURNING id INTO v_new_piece_id;
        v_scrap := v_scrap || jsonb_build_object('piece_id', v_new_piece_id, 'length_m', v_leftover);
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
    WHERE product_id = p_product_id AND status = 'available'
  )
  WHERE id = p_product_id;
  -- FIX-4: the metres just cut leave the FIFO layers and post their COGS (Dt cogs / Kt inventory_goods).
  IF p_sale_item_id IS NOT NULL THEN
    PERFORM public._sale_polywood_line_cogs(p_sale_item_id);
  END IF;
  PERFORM public.lot_ctx_end();
  RETURN jsonb_build_object('ok', true, 'item_type', 'dimensional', 'steps', v_steps, 'scrap_created', v_scrap);
END;
$function$;

-- Cancelling: the same as before, plus the rectangles of an area cut and the scrap documents.
create or replace function public._rollback_area_cut(p_sale_item_id uuid, p_step jsonb)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_piece public.polywood_pieces%rowtype;
  v_made jsonb;
  v_left public.polywood_pieces%rowtype;
  v_whole boolean := true;
begin
  select * into v_piece from public.polywood_pieces where id = (p_step->>'piece_id')::uuid for update;
  if not found then
    return;
  end if;
  for v_made in select value from jsonb_array_elements(coalesce(p_step->'made', '[]'::jsonb)) loop
    select * into v_left from public.polywood_pieces where id = (v_made->>'piece_id')::uuid for update;
    if not found or v_left.status <> 'available' or v_left.warehouse_id is distinct from v_piece.warehouse_id
       or abs(v_left.length_m - (v_made->>'length_m')::numeric) >= 0.001 then
      v_whole := false;
    end if;
  end loop;
  if v_whole then
    delete from public.polywood_pieces where id in (select (value->>'piece_id')::uuid from jsonb_array_elements(coalesce(p_step->'made', '[]'::jsonb)));
    update public.polywood_pieces set status = 'available', sale_item_id = null, updated_at = now() where id = v_piece.id;
    if p_step->>'writeoff_id' is not null then
      perform public._sale_cut_scrap_undo((p_step->>'writeoff_id')::uuid);
    end if;
  else
    -- An off-cut was sold since: only the sold rectangle comes back, the scrap stays scrap.
    insert into public.polywood_pieces (product_id, warehouse_id, length_m, side_l, side_w, piece_type, status, notes, lot_id, parent_piece_id, created_at)
    values (v_piece.product_id, v_piece.warehouse_id, (p_step->>'used_length')::numeric, (p_step->>'side_l')::numeric, (p_step->>'side_w')::numeric,
            'cut', 'available', 'Returned from cancelled sale item ' || p_sale_item_id::text, v_piece.lot_id, v_piece.id, v_piece.created_at);
  end if;
end;
$function$;

do $patch$
declare
  v_def text := replace(pg_get_functiondef(to_regprocedure('public.rollback_mixed_dimensional_sale(uuid)')), E'\r', '');
  v_new text;
begin
  -- Nothing to change where the module is not installed.
  if v_def is null then
    return;
  end if;
  if position('_rollback_area_cut' in v_def) > 0 then
    return;
  end if;
  v_new := replace(v_def, 'SELECT * INTO v_piece FROM polywood_pieces WHERE id = (v_step ->> ''piece_id'')::uuid FOR UPDATE;',
    'IF v_step ->> ''action'' = ''split_area'' THEN
      PERFORM public._rollback_area_cut(p_sale_item_id, v_step);
      CONTINUE;
    END IF;
    IF v_step ->> ''action'' = ''consume'' AND v_step ->> ''writeoff_id'' IS NOT NULL THEN
      PERFORM public._sale_cut_scrap_undo((v_step ->> ''writeoff_id'')::uuid);
    END IF;
    SELECT * INTO v_piece FROM polywood_pieces WHERE id = (v_step ->> ''piece_id'')::uuid FOR UPDATE;');
  if v_new = v_def then
    raise exception 'rollback_mixed_dimensional_sale is not the version of 20270104100000_sheet_pieces: run that file first';
  end if;
  execute v_new;
end $patch$;

-- ── Writing pieces off by hand ──
do $patch$
declare
  v_def text := replace(pg_get_functiondef(to_regprocedure('public._inventory_writeoff_apply(uuid,text,uuid,jsonb)')), E'\r', '');
  v_new text;
begin
  -- Nothing to change where the module is not installed.
  if v_def is null then
    return;
  end if;
  if position('_writeoff_pieces_out' in v_def) = 0 then
    v_new := regexp_replace(v_def, '(IF v_product IS NULL OR v_qty <= 0 THEN\s+CONTINUE;\s+END IF;)', '\1
      IF EXISTS (SELECT 1 FROM public.products WHERE id = v_product AND inventory_mode = ''polywood'') THEN
        PERFORM public._writeoff_pieces_out(p_id, p_doc_no, p_warehouse_id, v_item);
        CONTINUE;
      END IF;');
    if v_new = v_def then
      raise exception '_inventory_writeoff_apply: text not found';
    end if;
    execute v_new;
  end if;
  v_def := replace(pg_get_functiondef(to_regprocedure('public.update_inventory_writeoff(uuid,jsonb)')), E'\r', '');
  if position('_writeoff_pieces_back' in v_def) = 0 then
    v_new := replace(v_def, 'v_items := public._inventory_writeoff_lines(p_payload);',
      'IF v_doc.sale_item_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = ''22023'', MESSAGE = ''writeoff_of_sale: '' || v_doc.document_number;
    END IF;
    v_items := public._inventory_writeoff_lines(p_payload);
    PERFORM public._writeoff_pieces_back(p_id);');
    v_new := replace(v_new, 'IF NULLIF(v_item->>''product_id'', '''') IS NOT NULL AND COALESCE(NULLIF(v_item->>''quantity'', '''')::numeric, 0) > 0 THEN',
      'IF NULLIF(v_item->>''product_id'', '''') IS NOT NULL AND COALESCE(NULLIF(v_item->>''quantity'', '''')::numeric, 0) > 0
         AND NOT EXISTS (SELECT 1 FROM public.products WHERE id = (v_item->>''product_id'')::uuid AND inventory_mode = ''polywood'') THEN');
    if position('_writeoff_pieces_back' in v_new) = 0 or position('AND NOT EXISTS (SELECT 1 FROM public.products' in v_new) = 0 then
      raise exception 'update_inventory_writeoff: text not found';
    end if;
    execute v_new;
  end if;
end $patch$;

create or replace function public._writeoff_pieces_out(p_doc uuid, p_doc_no text, p_warehouse uuid, p_item jsonb)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_product uuid := (p_item->>'product_id')::uuid;
  v_ids uuid[];
  v_n integer;
  v_qty numeric;
  v_cost numeric;
begin
  select array_agg(distinct value::uuid) into v_ids
  from jsonb_array_elements_text(case when jsonb_typeof(p_item->'piece_ids') = 'array' then p_item->'piece_ids' else '[]'::jsonb end);
  if v_ids is null then
    raise exception using errcode = '22023', message = format('pieces_required: %s', coalesce(p_item->>'product_name', ''));
  end if;
  perform 1 from public.products where id = v_product for update;
  select count(*), round(sum(length_m), 3) into v_n, v_qty from public.polywood_pieces
  where id = any(v_ids) and product_id = v_product and warehouse_id = p_warehouse and status = 'available';
  if v_n <> cardinality(v_ids) then
    raise exception using errcode = '22023', message = format('pieces_gone: %s', coalesce(p_item->>'product_name', ''));
  end if;
  update public.polywood_pieces set status = 'consumed', consumed_by_document_id = p_doc, updated_at = now() where id = any(v_ids);
  update public.products set stock = (select coalesce(sum(length_m), 0) from public.polywood_pieces where product_id = v_product and status = 'available') where id = v_product;
  perform public._stock_sync_polywood_rows(v_product);
  v_cost := public._writeoff_post_cost(p_doc, p_doc_no, (select writeoff_date from public.inventory_writeoffs where id = p_doc), v_product, v_qty);
  update public.inventory_writeoffs w
  set total_cost = coalesce(total_cost, 0) + v_cost,
      items = (select jsonb_agg(case when e.value->>'id' = p_item->>'id' then e.value || jsonb_build_object('quantity', v_qty, 'cost', v_cost) else e.value end order by e.ord)
               from jsonb_array_elements(w.items) with ordinality e(value, ord))
  where w.id = p_doc;
  insert into public.stock_movements (product_id, warehouse_id, movement_type, quantity, unit, reference_type, reference_id, description, created_by)
  values (v_product, p_warehouse, 'out', v_qty, coalesce(nullif(p_item->>'unit', ''), 'Metr'), 'writeoff', p_doc, 'Zədələnmiş mal — ' || coalesce(p_doc_no, ''), auth.uid());
end;
$function$;

create or replace function public._writeoff_pieces_back(p_doc uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_product uuid;
begin
  perform public._writeoff_undo_cost(p_doc, 'Silinmə sənədi dəyişdirildi');
  update public.inventory_writeoffs set total_cost = null where id = p_doc;
  for v_product in select distinct product_id from public.polywood_pieces where consumed_by_document_id = p_doc loop
    update public.polywood_pieces set status = 'available', consumed_by_document_id = null, updated_at = now()
    where consumed_by_document_id = p_doc and product_id = v_product;
    update public.products set stock = (select coalesce(sum(length_m), 0) from public.polywood_pieces where product_id = v_product and status = 'available') where id = v_product;
    perform public._stock_sync_polywood_rows(v_product);
  end loop;
end;
$function$;

-- ── The weighed quantity of a line sold in an approximate unit (500 pieces weighing 4.1 kg) ──
create or replace function public._line_stock_actual(p_product_id uuid, p_unit text, p_quantity numeric, p_side text, p_actual text)
 returns numeric
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_nominal numeric := public._line_stock_quantity(p_product_id, p_unit, p_quantity, p_side);
  v_actual numeric := nullif(btrim(p_actual), '')::numeric;
begin
  if v_nominal is null or coalesce(v_actual, 0) <= 0 or not exists (
    select 1 from public.product_units u where u.product_id = p_product_id and u.is_approx and public._unit_key(u.unit) = public._unit_key(p_unit)) then
    return v_nominal;
  end if;
  return nullif(round(v_actual, 2), 0);
end;
$function$;

do $patch$
declare
  f record;
  v_def text;
  v_new text;
  v_done int := 0;
begin
  for f in select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prokind = 'f' and p.prosrc ~ 'public\._line_stock_quantity\(NULLIF\(v_item' loop
    v_def := replace(pg_get_functiondef(f.oid), E'\r', '');
    v_new := regexp_replace(v_def,
      'public\._line_stock_quantity\((NULLIF\(v_item->>''product_id'', ''''\)::uuid, v_item->>''unit'', NULLIF\(v_item->>''quantity'', ''''\)::numeric, ''(sale|purchase)'')\)',
      'public._line_stock_actual(\1, v_item->>''actual_quantity'')', 'g');
    if v_new ~ 'exchange_rate, lots, stock_quantity' then
      v_new := replace(v_new, 'exchange_rate, lots, stock_quantity', 'exchange_rate, lots, polywood_width_m, polywood_pieces, cut_piece_id, stock_quantity');
      v_new := regexp_replace(v_new, '(public\._line_stock_actual\(NULLIF\(v_item->>''product_id'', ''''\)::uuid, v_item->>''unit'', NULLIF\(v_item->>''quantity'', ''''\)::numeric, ''sale'')',
        'NULLIF(v_item->>''polywood_width_m'', '''')::numeric, NULLIF(v_item->>''polywood_pieces'', '''')::numeric::integer, NULLIF(v_item->>''cut_piece_id'', '''')::uuid,
      \1');
    end if;
    if v_new = v_def then
      raise exception '%: text not found', f.proname;
    end if;
    execute v_new;
    v_done := v_done + 1;
  end loop;
  if to_regprocedure('public.save_sales_invoice_draft(jsonb)') is not null
     and not exists (select 1 from pg_proc where proname = 'save_sales_invoice_draft' and prosrc ~ 'cut_piece_id' and prosrc ~ '_line_stock_actual') then
    raise exception 'save_sales_invoice_draft is not the version of 20270103100000_product_units: run that file first';
  end if;
end $patch$;

-- Pieces received with their sides (an area product).
do $patch$
declare
  v_def text := replace(pg_get_functiondef(to_regprocedure('public.lot_insert_inbound_pieces(jsonb,jsonb,jsonb)')), E'\r', '');
  v_new text;
begin
  -- Nothing to change where the module is not installed.
  if v_def is null then
    return;
  end if;
  if position('side_l' in v_def) = 0 then
    v_new := replace(v_def, 'updated_at, lot_id)', 'updated_at, lot_id, side_l, side_w)');
    v_new := replace(v_new, 'NOW(), v_lot', 'NOW(), v_lot, x.side_l, x.side_w');
    v_new := replace(v_new, 'barcode TEXT, qr_code TEXT)', 'barcode TEXT, qr_code TEXT, side_l NUMERIC, side_w NUMERIC)');
    if position('x.side_l' in v_new) = 0 or position('side_l NUMERIC' in v_new) = 0 then
      raise exception 'lot_insert_inbound_pieces: text not found';
    end if;
    execute v_new;
  end if;
end $patch$;

-- A piece that moves to another warehouse (a transfer of chosen pieces) moves its stock too:
-- the warehouse rows of the product are rebuilt from its pieces.
create or replace function public._pieces_moved_sync()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if new.warehouse_id is distinct from old.warehouse_id and coalesce(new.status, 'available') = 'available' then
    perform public._stock_sync_polywood_rows(new.product_id);
  end if;
  return null;
end $$;

drop trigger if exists trg_pieces_moved_sync on public.polywood_pieces;
create trigger trg_pieces_moved_sync after update of warehouse_id on public.polywood_pieces
  for each row execute function public._pieces_moved_sync();

revoke all on function public._pieces_moved_sync() from public, anon, authenticated;
revoke all on function public._products_cut_mode_guard() from public, anon, authenticated;
revoke all on function public._polywood_piece_sides() from public, anon, authenticated;
revoke all on function public._writeoff_post_cost(uuid, text, date, uuid, numeric) from public, anon, authenticated;
revoke all on function public._writeoff_undo_cost(uuid, text) from public, anon, authenticated;
revoke all on function public._sale_cut_scrap_doc(uuid, numeric) from public, anon, authenticated;
revoke all on function public._sale_cut_scrap_undo(uuid) from public, anon, authenticated;
revoke all on function public._cut_rectangles(numeric, numeric, numeric, numeric) from public, anon, authenticated;
revoke all on function public._rollback_area_cut(uuid, jsonb) from public, anon, authenticated;
revoke all on function public._writeoff_pieces_out(uuid, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public._writeoff_pieces_back(uuid) from public, anon, authenticated;
revoke all on function public._line_stock_actual(uuid, text, numeric, text, text) from public, anon, authenticated;

notify pgrst, 'reload schema';
select 'pieces_general: done' as result;
