-- KIT-3, read-only: consignment settlements whose sold goods were never costed (no COGS, no FIFO consumption),
-- because before 20270102100000_kit_sale_snapshot.sql the settlement only booked the income and left its invoice a
-- draft. Changes nothing. One row per settlement; estimated_cogs is at today's FIFO average (else the buy price).
WITH cost AS (
  SELECT p.id, COALESCE(
    (SELECT SUM(b.remaining_qty * b.unit_cost) / NULLIF(SUM(b.remaining_qty), 0) FROM public.inventory_batches b
      WHERE b.product_id = p.id AND b.remaining_qty > 0), p.buy_price, 0) AS unit_cost
  FROM public.products p
),
parts AS (
  SELECT si.sale_id, COALESCE(k.component_product_id, si.product_id) AS product_id, si.quantity * COALESCE(k.quantity, 1) AS qty
  FROM public.sale_items si
  LEFT JOIN public.products p ON p.id = si.product_id
  LEFT JOIN public.product_bom k ON COALESCE(p.is_composite, false) AND k.parent_product_id = si.product_id
)
SELECT r.report_no, r.report_period, cp.name AS partner, s.doc_no AS invoice_no, s.status AS invoice_status,
       r.total_amount AS income,
       (SELECT ROUND(SUM(pt.qty * c.unit_cost), 2) FROM parts pt JOIN cost c ON c.id = pt.product_id WHERE pt.sale_id = s.id) AS estimated_cogs,
       (SELECT string_agg(si.product_name || ' × ' || trim(to_char(si.quantity, 'FM999999990.##'), '.'), ', ') FROM public.sale_items si WHERE si.sale_id = s.id) AS goods
FROM public.consignment_monthly_reports r
JOIN public.sales s ON s.id = r.invoice_id
LEFT JOIN public.consignment_partners cp ON cp.id = r.partner_id
WHERE s.status NOT IN ('cancelled', 'void', 'voided')
  AND NOT EXISTS (SELECT 1 FROM public.inventory_batch_consumptions c WHERE c.sale_id = s.id)
  AND NOT EXISTS (SELECT 1 FROM public.journal_entries j WHERE j.document_id = s.id AND j.document_type = 'sale_cogs')
ORDER BY r.report_period, r.report_no;
