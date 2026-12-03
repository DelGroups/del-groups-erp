-- SEC-2, part 2: drop SECURITY DEFINER functions that nothing calls. FOR DEL'S APPROVAL: run this
-- file only after 20261208100000_function_permission_checks.sql, and only with the list below
-- approved. Remove a line to keep that function.
--
-- Evidence for each (checked on 2026-12-03 against the repo and a database built from it):
-- no .rpc() call in src/, control-panel/, scripts/, supabase/functions or .github/; no other SQL
-- function, trigger, view, policy or column default calls it; no pg_cron job. The only mentions
-- left are generated types, docs, old SQL under types/ and the baseline snapshot.
-- Since 20261208100000 logged-in users cannot execute any of them, so keeping them is safe too;
-- dropping removes code that writes money and stock without being maintained.
--
--   create_sale_atomic(jsonb)              old sale path; the app saves and posts through
--                                          save_sales_invoice_draft / post_sales_invoice_draft
--   create_purchase_atomic(jsonb)          old purchase path; replaced by save/post_purchase_invoice_draft
--   void_sale_atomic(uuid,text)            old sale void; the app cancels with cancel_sales_invoice_atomic
--   void_purchase_atomic(uuid,text)        old purchase void; replaced by cancel_purchase_invoice_atomic
--   record_payment_atomic(jsonb)           old payment path; replaced by create_partner_payment and the
--                                          invoice payment event
--   void_sale_invoice(uuid)                older sale void (no caller since the 1C-style invoices)
--   void_purchase_invoice(uuid)            older purchase void
--   post_sale(uuid,uuid,uuid,uuid,jsonb,numeric,text)
--                                          first sale RPC; its only caller (ConsignmentInvoiceForm) was
--                                          deleted in TYPES-2 (#166)
--   complete_custom_production_delivery_atomic(uuid,uuid)
--                                          production delivery now runs through
--                                          process_production_delivery_event
--   apply_invoice_payment_date(uuid,uuid,date)
--                                          never called; invoice payments carry the date in the
--                                          payment event itself
--   post_cash_transaction(jsonb)           the jsonb overload; every caller uses the 8-argument one
--   delete_document_cash_transactions(text,uuid,text)
--                                          called only by void_sale_atomic / void_purchase_atomic above
--   revert_purchase_stock(uuid)            called only by void_purchase_atomic above
--
-- Kept although no app code calls them: purge_expired_audit_logs() (audit retention job for the
-- service role, may be scheduled outside the repo) and _lot_backfill() (LOT-1 backfill, used by
-- the lot tests); both are already closed to logged-in users.
-- Idempotent (DROP ... IF EXISTS).

DROP FUNCTION IF EXISTS public.create_sale_atomic(jsonb);
DROP FUNCTION IF EXISTS public.create_purchase_atomic(jsonb);
DROP FUNCTION IF EXISTS public.void_sale_atomic(uuid, text);
DROP FUNCTION IF EXISTS public.void_purchase_atomic(uuid, text);
DROP FUNCTION IF EXISTS public.record_payment_atomic(jsonb);
DROP FUNCTION IF EXISTS public.void_sale_invoice(uuid);
DROP FUNCTION IF EXISTS public.void_purchase_invoice(uuid);
DROP FUNCTION IF EXISTS public.post_sale(uuid, uuid, uuid, uuid, jsonb, numeric, text);
DROP FUNCTION IF EXISTS public.complete_custom_production_delivery_atomic(uuid, uuid);
DROP FUNCTION IF EXISTS public.apply_invoice_payment_date(uuid, uuid, date);
DROP FUNCTION IF EXISTS public.post_cash_transaction(jsonb);
DROP FUNCTION IF EXISTS public.delete_document_cash_transactions(text, uuid, text);
DROP FUNCTION IF EXISTS public.revert_purchase_stock(uuid);
