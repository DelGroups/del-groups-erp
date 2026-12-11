-- DELI-PRICE-2: the assistant compares per the product's stock unit (a metre, an m², a kg), also with history.
--   * base_quantity(sale_items): a sales line's quantity in the product's stock unit, the same numbers stock and the
--     cut plan use (the browser's saleLineBaseQuantity): the line's stock_quantity when it has one (another unit,
--     a weighed line), a sheet product's metres (polywood_length_m; a whole sheet = its full measure), else the
--     quantity when the line is in the product's unit; NULL when it cannot be told. As a function of the row it is
--     also a PostgREST computed field: select("..., base_quantity") on sale_items (the assistant's analytics use it).
--   * assistant_watch_context: this customer's usual price and quantity are per that unit (they mixed sheets and
--     metres: 190 a sheet and 60 a metre averaged to 125 "a metre").
-- Functions only: no table or stored row changes. Safe to run again.

create or replace function public.base_quantity(si public.sale_items)
returns numeric
language sql
stable
set search_path = public
as $$
  select case
    when coalesce(si.stock_quantity, 0) > 0 then si.stock_quantity
    when p.id is null then si.quantity
    when coalesce(p.is_dimensional, false) or p.inventory_mode = 'polywood' then
      case
        -- Cut by area: stock in m²; a whole one is its area.
        when p.cut_mode = 'area' then
          case
            when si.polywood_sale_mode = 'full_sheet' or si.unit in ('Vərəq', 'Şət', 'Ədəd') or si.unit = nullif(btrim(p.cut_unit_name), '')
              then round(si.quantity * coalesce(nullif(p.full_sheet_length_m, 0), coalesce(p.base_length, 0) * coalesce(p.base_width, 0)), 3)
            when si.unit = 'm²' then si.quantity
          end
        -- Cut by length: stock in metres. The line keeps its metres (a whole sheet line too).
        when coalesce(si.polywood_length_m, 0) > 0 then si.polywood_length_m
        when si.polywood_sale_mode = 'full_sheet' or si.unit in ('Vərəq', 'Şət', 'Ədəd') or si.unit = nullif(btrim(p.cut_unit_name), '')
          then round(si.quantity * coalesce(nullif(p.base_length, 0), nullif(p.full_sheet_length_m, 0), 4), 3)
        when si.unit = 'm²' then case when coalesce(p.base_width, 0) > 0 then round(si.quantity / p.base_width, 3) end
        when si.unit is null or btrim(si.unit) = '' or si.unit = 'Metr' then si.quantity
      end
    when si.unit is null or btrim(si.unit) = '' or lower(btrim(si.unit)) = lower(btrim(coalesce(p.unit, 'Ədəd'))) then si.quantity
  end
  from (select 1) one
  left join public.products p on p.id = si.product_id
$$;

comment on function public.base_quantity(public.sale_items) is
  'DELI-PRICE-2: the sales line''s quantity in the product''s stock unit (NULL when it cannot be told).';
revoke all on function public.base_quantity(public.sale_items) from public, anon;
grant execute on function public.base_quantity(public.sale_items) to authenticated, service_role;

-- --- assistant_watch_context (20261231230000 + usual price and quantity per stock unit) ---

CREATE OR REPLACE FUNCTION public.assistant_watch_context(p_doc_type text, p_partner_id uuid DEFAULT NULL::uuid, p_product_ids uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_params   JSONB := '{}'::jsonb;
  v_closed   JSONB := '[]'::jsonb;
  v_products JSONB := '{}'::jsonb;
  v_partner  JSONB := NULL;
  v_cost_ok  BOOLEAN;
  v_ids      UUID[] := COALESCE(p_product_ids[1:100], '{}');
BEGIN
  IF p_doc_type NOT IN ('sale', 'purchase') THEN
    RAISE EXCEPTION 'invalid_doc_type' USING ERRCODE = '22023';
  END IF;
  IF NOT public._assistant_watch_allowed(CASE p_doc_type WHEN 'sale' THEN 'can_create_invoice' ELSE 'can_create_purchase' END) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  v_cost_ok := public._assistant_watch_allowed('can_view_products');
  -- The guard's thresholds, so "before save" and "after save" agree.
  IF to_regclass('public.guard_rules') IS NOT NULL THEN
    SELECT COALESCE(jsonb_object_agg(code, jsonb_build_object('enabled', enabled, 'params', params)), '{}'::jsonb)
    INTO v_params FROM public.guard_rules WHERE code IN ('B1', 'B2', 'B4', 'B6', 'B7');
  END IF;
  -- Closed months (accounting periods), as "YYYY-MM".
  IF to_regclass('public.accounting_periods') IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(format('%s-%s', period_year, lpad(period_month::text, 2, '0')) ORDER BY period_year, period_month), '[]'::jsonb)
    INTO v_closed FROM public.accounting_periods WHERE status = 'closed';
  END IF;
  -- Each product: unit, sale price, cost (buy price, only with the products permission) and this partner's
  -- usual price and quantity over their last 10 posted lines.
  IF cardinality(v_ids) > 0 THEN
    IF p_doc_type = 'sale' THEN
      SELECT COALESCE(jsonb_object_agg(p.id, jsonb_build_object(
               'unit', p.unit,
               'sell_price', p.sell_price,
               'cost', CASE WHEN v_cost_ok THEN p.buy_price END,
               'usual_price', u.price,
               'usual_qty', u.qty,
               'times', COALESCE(u.n, 0))), '{}'::jsonb)
      INTO v_products
      FROM public.products p
      LEFT JOIN LATERAL (
        SELECT round(avg(x.unit_price), 2) AS price, round(avg(x.quantity), 3) AS qty, count(*) AS n
        FROM (
          -- DELI-PRICE-2: per the product's stock unit (a sheet sold for 190 is 47.50 a metre), so metres and sheets
          -- of one product average together; a line whose unit cannot be turned into it is left out.
          SELECT si.unit_price * si.quantity / public.base_quantity(si) * public._line_rate(si.currency, si.exchange_rate) AS unit_price,
                 public.base_quantity(si) AS quantity
          FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
          WHERE p_partner_id IS NOT NULL AND s.status = 'posted' AND s.customer_id = p_partner_id AND si.product_id = p.id
            AND COALESCE(public.base_quantity(si), 0) > 0
          ORDER BY s.doc_date DESC NULLS LAST, s.created_at DESC
          LIMIT 10
        ) x
      ) u ON TRUE
      WHERE p.id = ANY (v_ids);
    -- Purchases is a module: a tenant without it has no purchase tables (and no purchase form).
    ELSIF to_regclass('public.purchase_items') IS NOT NULL AND to_regclass('public.purchases') IS NOT NULL THEN
      SELECT COALESCE(jsonb_object_agg(p.id, jsonb_build_object(
               'unit', p.unit,
               'sell_price', p.sell_price,
               'cost', CASE WHEN v_cost_ok THEN p.buy_price END,
               'usual_price', u.price,
               'usual_qty', u.qty,
               'times', COALESCE(u.n, 0))), '{}'::jsonb)
      INTO v_products
      FROM public.products p
      LEFT JOIN LATERAL (
        SELECT round(avg(x.unit_price), 2) AS price, round(avg(x.quantity), 3) AS qty, count(*) AS n
        FROM (
          SELECT CASE WHEN pi.stock_quantity IS NULL THEN pi.unit_price ELSE pi.unit_price * pi.quantity / pi.stock_quantity END
                   * public._line_rate(pi.currency, pi.exchange_rate) AS unit_price,
                 COALESCE(pi.stock_quantity, pi.quantity) AS quantity
          FROM public.purchase_items pi JOIN public.purchases pu ON pu.id = pi.purchase_id
          WHERE p_partner_id IS NOT NULL AND pu.status = 'posted' AND pu.supplier_id = p_partner_id AND pi.product_id = p.id
          ORDER BY pu.doc_date DESC NULLS LAST, pu.created_at DESC
          LIMIT 10
        ) x
      ) u ON TRUE
      WHERE p.id = ANY (v_ids);
    END IF;
  END IF;
  -- This partner's posted documents: how many, the median total, the last 30 days (possible duplicates).
  IF p_partner_id IS NOT NULL THEN
    IF p_doc_type = 'sale' THEN
      SELECT jsonb_build_object(
               'documents', count(*),
               'median_total', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY s.total_amount))::numeric, 2),
               'recent', COALESCE(jsonb_agg(jsonb_build_object('doc_no', COALESCE(s.doc_no, s.invoice_number), 'doc_date', s.doc_date, 'total', round(s.total_amount, 2)))
                                    FILTER (WHERE s.doc_date >= CURRENT_DATE - 30), '[]'::jsonb))
      INTO v_partner
      FROM public.sales s
      WHERE s.status = 'posted' AND s.customer_id = p_partner_id AND COALESCE(s.total_amount, 0) > 0;
    ELSIF to_regclass('public.purchases') IS NOT NULL THEN
      SELECT jsonb_build_object(
               'documents', count(*),
               'median_total', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY pu.total_amount))::numeric, 2),
               'recent', COALESCE(jsonb_agg(jsonb_build_object('doc_no', pu.invoice_number, 'doc_date', pu.doc_date, 'total', round(pu.total_amount, 2)))
                                    FILTER (WHERE pu.doc_date >= CURRENT_DATE - 30), '[]'::jsonb))
      INTO v_partner
      FROM public.purchases pu
      WHERE pu.status = 'posted' AND pu.supplier_id = p_partner_id AND COALESCE(pu.total_amount, 0) > 0;
    END IF;
  END IF;
  RETURN jsonb_build_object('rules', v_params, 'closed_months', v_closed, 'products', v_products, 'partner', v_partner);
END;
$function$;


notify pgrst, 'reload schema';
select 'deli_unit_price: done' as result;
