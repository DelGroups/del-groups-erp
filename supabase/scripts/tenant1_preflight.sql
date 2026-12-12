-- Tenant #1 cutover (prompt 11), step 1 and step 9: READ-ONLY state of the Del Groups database.
--
-- Run in the Supabase SQL Editor of the ERP project (or psql) before the cutover and again
-- after it, and keep both outputs. It changes nothing: one SELECT, no writes. Tables that do
-- not exist yet show NULL instead of failing.
--
--   section      what
--   history      supabase_migrations.schema_migrations: does it exist, how many rows, newest
--   pending      for each migration newer than supabase/baseline/VERSION: is its effect there?
--   data         row counts and stock total; must not drop between the two runs
--
-- docs/runbooks/tenant-1-cutover.md explains how to read it.

with
counted as (
  -- n(table): row count, or null when the table does not exist.
  select t.name,
         case when to_regclass('public.' || t.name) is not null then
           (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.name), false, true, '')))[1]::text::bigint
         end as n
    from unnest(array[
      'sales', 'sale_items', 'products', 'customers', 'suppliers', 'purchases', 'warehouses',
      'warehouse_stocks', 'transactions', 'journal_entries', 'employees', 'profiles', 'tenant_modules'
    ]) as t(name)
)
select 'history' as section, 'schema_migrations table' as item,
       case when to_regclass('supabase_migrations.schema_migrations') is null then 'missing' else 'present' end as value
union all
select 'history', 'schema_migrations rows',
       case when to_regclass('supabase_migrations.schema_migrations') is not null then
         (xpath('/row/c/text()', query_to_xml('select count(*) as c from supabase_migrations.schema_migrations', false, true, '')))[1]::text
       end
union all
select 'history', 'newest recorded version',
       case when to_regclass('supabase_migrations.schema_migrations') is not null then
         (xpath('/row/v/text()', query_to_xml('select max(version) as v from supabase_migrations.schema_migrations', false, true, '')))[1]::text
       end
union all
select 'pending', '20261011120000_company_profile: table',
       case when to_regclass('public.company_profile') is null then 'missing' else 'present' end
union all
select 'pending', '20261011120000_company_profile: display name',
       case when to_regclass('public.company_profile') is not null then
         coalesce((xpath('/row/d/text()', query_to_xml('select display_name as d from public.company_profile limit 1', false, true, '')))[1]::text, '(empty)')
       end
union all
select 'pending', '20261011130000_tenant_modules: table',
       case when to_regclass('public.tenant_modules') is null then 'missing (app treats every module as on)' else 'present' end
union all
select 'pending', '20261011140000_fix_is_admin_role_column: is_admin() uses user_is_admin()',
       case when exists (
         select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = 'is_admin' and p.prosrc like '%user_is_admin%'
       ) then 'yes' else 'no' end
union all
select 'pending', '20261011150000_enable_rls_on_remaining_tables: tables of that list still without RLS',
       (select count(*)::text
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
           and c.relname in (
             'chart_of_accounts', 'document_expenses', 'erp_events', 'expense_categories',
             'financial_categories', 'inventory_batch_consumptions', 'inventory_batches',
             'inventory_initial_balance_items', 'inventory_initial_balances', 'journal_entries',
             'journal_entry_lines', 'n8n_chat_histories', 'partners', 'payments',
             'polywood_inventory_items', 'polywood_pieces', 'product_bom', 'production_contractors',
             'production_contracts', 'production_expenses', 'production_materials',
             'production_outsourcing', 'purchase_requests', 'sub_categories',
             'supplier_delivery_ratings', 'warehouse_stocks'))
union all
select 'pending', '20261014100000_tenant_limits: table (no row = no limits)',
       case when to_regclass('public.tenant_limits') is null then 'missing' else 'present' end
union all
select 'pending', '20261014110000_view_favorites: table (saved searches of the new UI)',
       case when to_regclass('public.view_favorites') is null then 'missing' else 'present' end
union all
select 'pending', '20261015100000_activities_chatter: tables (chatter of the new UI)',
       case when to_regclass('public.mail_messages') is null or to_regclass('public.activities') is null then 'missing' else 'present' end
union all
select 'pending', '20261017100000_inventory_count_add_product: function (add a product to an open count)',
       case when to_regprocedure('public.inventory_count_add_product(uuid,uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20261017110000_inventory_count_start_all_category_products: category count lists every product of the category',
       case when exists (
         select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = 'inventory_count_start' and p.prosrc like '%WITH scope AS%'
       ) then 'yes' else 'no' end
union all
select 'pending', '20261017120000_invoice_payment_date: function (invoice payments keep the chosen date)',
       -- The payment event reads payment_date (apply_invoice_payment_date, also added there, is
       -- removed again by 20261208110000).
       case when coalesce(pg_get_functiondef(to_regprocedure('public.process_invoice_payment_event(jsonb)')), '') like '%payment_date%' then 'present' else 'missing' end
union all
select 'pending', '20261024100000_calendar: tables (calendar of the new UI)',
       case when to_regclass('public.calendar_events') is null or to_regclass('public.calendar_attendees') is null
              or to_regclass('public.calendar_reminders') is null then 'missing' else 'present' end
union all
select 'pending', '20261024110000_todo: tables (to-do of the new UI)',
       case when to_regclass('public.todo_tasks') is null or to_regclass('public.todo_task_members') is null
              or to_regclass('public.todo_stages') is null then 'missing' else 'present' end
union all
select 'pending', '20261024120000_documents: tables (documents of the new UI)',
       case when to_regclass('public.documents') is null or to_regclass('public.document_folders') is null
              or to_regclass('public.document_requests') is null then 'missing' else 'present' end
union all
select 'pending', '20261025100000_crm_pipeline: tables and deals.stage_id (new CRM pipeline)',
       case when to_regclass('public.crm_stages') is null or to_regclass('public.crm_teams') is null
              or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'deals' and column_name = 'stage_id')
            then 'missing' else 'present' end
union all
select 'pending', '20261025110000_home_layouts: tables (widget home)',
       case when to_regclass('public.home_layouts') is null or to_regclass('public.home_layout_defaults') is null then 'missing' else 'present' end
union all
select 'pending', '20261025120000_home_financial_rpcs: functions (widget home figures)',
       case when to_regprocedure('public.can_view_financials()') is null or to_regprocedure('public.home_financial_summary(date,date)') is null then 'missing' else 'present' end
union all
select 'pending', '20261028181000_product_stock_integrity: functions (stock trigger per warehouse, Settings > Stock integrity)',
       case when to_regprocedure('public.adjust_warehouse_stock(uuid,uuid,numeric)') is null or to_regprocedure('public.stock_integrity_report()') is null then 'missing' else 'present' end
union all
select 'pending', '20261028182000_inventory_count_backdate_admin_edit: functions (backdated counts, unpost)',
       case when to_regprocedure('public.inventory_count_today()') is null or to_regprocedure('public.inventory_count_unpost(uuid,text,uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20261029100000_backdated_invoices_payments: invoice date on every record, admin edit of posted invoices',
       case when to_regprocedure('public.document_timestamp()') is null or to_regclass('public.invoice_amendments') is null then 'missing' else 'present' end
union all
select 'pending', '20261028140000_profile_display_names: user names for list columns',
       case when to_regprocedure('public.profile_display_names(uuid[])') is null then 'missing' else 'present' end
union all
select 'pending', '20261028141000_purchases_created_by: purchases.created_by',
       case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'purchases' and column_name = 'created_by') then 'present' else 'missing' end
union all
select 'pending', '20261028142000_inventory_writeoffs_created_by: inventory_writeoffs.created_by',
       case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'inventory_writeoffs' and column_name = 'created_by') then 'present' else 'missing' end
union all
select 'pending', '20261028143000_contracts_created_by: contracts.created_by',
       case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contracts' and column_name = 'created_by') then 'present' else 'missing' end
union all
select 'pending', '20261029200000_stock_per_warehouse: functions (every stock exit per warehouse)',
       case when to_regprocedure('public.stock_move(uuid,uuid,numeric,boolean)') is null then 'missing' else 'present' end
union all
select 'pending', '20261029300000_duplicate_product_names: duplicate_name in the stock integrity report',
       case when coalesce(pg_get_functiondef(to_regprocedure('public.stock_integrity_report()')), '') like '%duplicate_name%'
            then 'present' else 'missing' end
union all
select 'pending', '20261030100000_imports_core: Imports module tables (import_shipments ...)',
       case when to_regclass('public.import_shipments') is null then 'missing' else 'present' end
union all
select 'pending', '20261030110000_imports_posting: Imports posting (import_payables, confirm_import_shipment ...)',
       case when to_regprocedure('public.confirm_import_shipment(uuid,date,text)') is null then 'missing' else 'present' end
union all
select 'pending', '20261030120000_imports_fx: Imports exchange differences and prepayments',
       case when to_regprocedure('public.prepay_import_supplier(uuid,date,text,numeric,numeric,jsonb,text)') is null then 'missing' else 'present' end
union all
select 'pending', '20261103100000_imports_delete_draft: Delete a draft import (nothing posted)',
       case when to_regprocedure('public.delete_import_draft(uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20261104100000_imports_line_warehouses: Warehouse split of import lines',
       case when to_regclass('public.import_shipment_line_warehouses') is null then 'missing' else 'present' end
union all
select 'pending', '20261105100000_imports_stages_pay: Payment lines, Pay on import costs, import stages',
       case when to_regclass('public.import_shipment_events') is null then 'missing' else 'present' end
union all
select 'pending', '20261106100000_imports_duty_override: Customs duty typed from the declaration',
       case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'import_cost_lines' and column_name = 'amount_typed') then 'present' else 'missing' end
union all
select 'pending', '20261107100000_gl_partner_cash_account: Partner payments on the cash account''s own ledger',
       case when to_regprocedure('public.gl_coa_for_cash_account(uuid, text)') is null then 'missing' else 'present' end
union all
select 'pending', '20261110100000_inventory_count_responsibles: Inventory count responsible people (employees)',
       case when to_regprocedure('public.inventory_count_set_responsibles(uuid, uuid[], uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20261111100000_partner_ledger: Partner ledger (read-only view and reports)',
       case when to_regprocedure('public.get_partner_statement(uuid, date, date, text)') is null then 'missing' else 'present' end
union all
select 'pending', '20261111200000_journal_entry_no_sequence: Journal entry numbers from a sequence (no collisions)',
       case when to_regclass('public.journal_entry_no_seq') is null then 'missing' else 'present' end
union all
select 'pending', '20261112100000_gl_partner_tags: Partner on every GL line on 1200 / 2100',
       case when to_regprocedure('public._gl_partner_for_source(text, uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20261113100000_partner_statement_details: Partner statement: contact fields, document and author per line',
       case when position('created_by_name' in coalesce(pg_get_functiondef(to_regprocedure('public.get_partner_statement(uuid, date, date, text)')), '')) = 0 then 'missing' else 'present' end
union all
select 'pending', '20261114100000_partner_debtor_reports: Debtor / creditor reports and turnover per partner',
       case when to_regprocedure('public.get_debtor_creditor_report(date, text, jsonb, text, text, integer, integer)') is null then 'missing' else 'present' end
union all
select 'pending', '20261110150000_document_date_change_core: change the date of a posted invoice in place (DATE-1)',
       case when to_regclass('public.document_date_changes') is null or to_regprocedure('public.apply_document_date_change(text, uuid, date, text, jsonb, text[])') is null then 'missing' else 'present' end
union all
select 'pending', '20261110151000_document_date_change_cash: change the date of payments, cash rows and expenses in place (DATE-2)',
       case when to_regprocedure('public.resolve_date_change_document(uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20261110152000_document_date_change_inventory: change the date of inventory and import documents in place (DATE-3)',
       case when to_regprocedure('public._date_change_extra_warnings(text, uuid, date, date)') is null then 'missing' else 'present' end
union all
select 'pending', '20261115100000_lot_core: lot tracking core, backfill and integrity (LOT-1)',
       case when to_regclass('public.stock_lots') is null or to_regprocedure('public.lot_integrity_report(integer)') is null then 'missing' else 'present' end
union all
select 'pending', '20261115110000_lot_inbound: inbound documents create named lots (LOT-2)',
       case when to_regprocedure('public.lot_post_inbound_line(jsonb, uuid, uuid, numeric, jsonb)') is null then 'missing' else 'present' end
union all
select 'pending', '20261115120000_lot_outbound: outbound and moving documents record their lots (LOT-3)',
       case when to_regprocedure('public._lot_check_choice(uuid, uuid, numeric, jsonb, uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20261115130000_lot_ui: reads of the lot screens (LOT-4)',
       case when to_regprocedure('public.lot_movements_page(uuid, integer, integer)') is null then 'missing' else 'present' end
union all
select 'pending', '20261120100000_accounting_guard_core: Accounting Guard rule engine and findings (GUARD-1)',
       case when to_regclass('public.guard_findings') is null or to_regprocedure('public.guard_scan(text[], text, timestamp with time zone)') is null then 'missing' else 'present' end
union all
select 'pending', '20261120110000_accounting_guard_products: product data and stock rules of the Accounting Guard (GUARD-2)',
       case when to_regprocedure('public.guard_normalize_name(text)') is null or to_regprocedure('public.guard_check_f2(jsonb, timestamp with time zone)') is null then 'missing' else 'present' end
union all
select 'pending', '20261120120000_accounting_guard_ui: Accounting Guard section, reports and bell (GUARD-3)',
       case when to_regclass('public.guard_reports') is null or to_regprocedure('public.guard_dashboard()') is null then 'missing' else 'present' end
union all
select 'pending', '20261120130000_accounting_guard_cron: Accounting Guard automatic scan (GUARD-4)',
       case when to_regprocedure('public.guard_scheduled_run(text)') is null or to_regprocedure('public.guard_set_schedule(boolean, integer, integer, integer)') is null then 'missing' else 'present' end
union all
select 'pending', '20261120140000_accounting_guard_agent: Accounting Guard accountant agent memory and usage (GUARD-5)',
       case when to_regclass('public.guard_agent_memory') is null or to_regprocedure('public.guard_set_agent_suggestion(uuid, jsonb)') is null then 'missing' else 'present' end
union all
select 'pending', '20261121100000_assistant_core: Del Assistant conversation context and monthly cost (AST-1)',
       case when to_regprocedure('public.assistant_month_cost()') is null then 'missing' else 'present' end
union all
select 'pending', '20261121110000_assistant_memory: Del Assistant memory, admins only (AST-3)',
       case when to_regclass('public.assistant_memory') is null or to_regprocedure('public.assistant_memory_for_turn(text, uuid, integer)') is null then 'missing' else 'present' end
union all
select 'pending', '20261121120000_assistant_actions: Del Assistant proposals and drafts (AST-4)',
       case when to_regclass('public.assistant_proposals') is null or to_regprocedure('public.assistant_proposal_claim(uuid, text, boolean)') is null then 'missing' else 'present' end
union all
select 'pending', '20261121130000_assistant_watch: Del Assistant active watch on sales and purchase forms (AST-5)',
       case when to_regclass('public.assistant_watch_events') is null or to_regprocedure('public.assistant_watch_context(text, uuid, uuid[])') is null then 'missing' else 'present' end
union all
select 'pending', '20261121140000_assistant_briefings: Del Assistant morning briefing (AST-6)',
       case when to_regclass('public.assistant_briefings') is null or to_regprocedure('public.assistant_briefing_seen(uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20261121150000_delivery_act_directors: director names for the delivery act',
       case when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'customers' and column_name = 'director_name') then 'missing' else 'present' end
union all
select 'pending', '20261201100000_cash_transfers: transfers between cash and bank accounts (TR-1)',
       case when to_regclass('public.cash_transfers') is null or to_regprocedure('public.post_cash_transfer(jsonb)') is null then 'missing' else 'present' end
union all
select 'pending', '20261201120000_owner_funds: owner / founder capital, loans and drawings (OWN-1)',
       case when to_regclass('public.owner_transactions') is null or to_regprocedure('public.post_owner_transaction(jsonb)') is null then 'missing' else 'present' end
union all
select 'pending', '20261201110000_stock_transfers_atomic: stock transfers numbered, cancellable (STK-1)',
       case when to_regprocedure('public.cancel_stock_transfer(uuid, text, uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20261201130000_stock_transfer_plain_lines: transfer keeps lines without chosen lots (STK-3)',
       case when coalesce(pg_get_functiondef(to_regprocedure('public.post_stock_transfer(jsonb)')), '') like '%NOT COALESCE(jsonb_typeof(value -> ''lots'')%' then 'present' else 'missing' end
union all
select 'pending', '20261205100000_revoke_anon_function_execute: no function in public executable by anon (SEC-1)',
       case when exists (
              select 1 from pg_proc p
               where p.pronamespace = 'public'::regnamespace
                 and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
                 and has_function_privilege('anon', p.oid, 'EXECUTE'))
            then 'missing' else 'present' end
union all
select 'pending', '20261207100000_payroll_rate_sets: dated payroll rate sets, medical insurance on payrolls (PAY-FIX-1)',
       case when to_regclass('public.payroll_rate_sets') is null or to_regprocedure('public.payroll_calc(numeric, jsonb)') is null then 'missing' else 'present' end
union all
select 'pending', '20261208100000_function_permission_checks: writer functions check the caller or are closed to logged-in users (SEC-2)',
       case when to_regprocedure('public._require_any_permission(text[])') is null
              or has_function_privilege('authenticated', to_regprocedure('public.stock_move(uuid,uuid,numeric,boolean)'), 'EXECUTE')
            then 'missing' else 'present' end
union all
select 'pending', '20261208110000_drop_unused_functions: unused old sale, purchase and payment functions removed (SEC-2, Del approves the list)',
       case when to_regprocedure('public.void_sale_atomic(uuid,text)') is not null
              or to_regprocedure('public.post_sale(uuid,uuid,uuid,uuid,jsonb,numeric,text)') is not null
            then 'missing' else 'present' end
union all
select 'pending', '20261209100000_coa_structure_roles: ledger account roles and the AZ-NAS chart template (COA-1)',
       case when to_regclass('public.gl_account_roles') is null or to_regclass('public.coa_template_accounts') is null
              or to_regprocedure('public.gl_account_for_role(text)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261210100000_coa_roles_wiring: posting and report functions read their accounts from roles (COA-2)',
       case when to_regprocedure('public.gl_account_for_role(text)') is null
              or (select p.prosrc from pg_proc p where p.oid = to_regprocedure('public.post_sale_invoice_gl_journal(uuid,text,numeric,uuid,text)')) !~ 'gl_account_code_for_role'
            then 'missing' else 'present' end
union all
select 'pending', '20261211100000_coa_national_chart: live chart moved to the national chart, cash split per account (COA-3)',
       case when to_regclass('public.coa_migration_map') is null or to_regprocedure('public.coa_remap_account(uuid,uuid,text)') is null
              or to_regprocedure('public.coa_national_active()') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261212100000_founder_1c_model: founder operations the 1C way (COA-5)',
       case when to_regclass('public.owner_transaction_lines') is null or to_regprocedure('public.founder_balances()') is null
              or to_regprocedure('public._post_owner_transaction_1c(jsonb)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261213100000_vat_gl_split: VAT split in the ledger, off by default (VAT-1)',
       case when to_regprocedure('public.vat_gl_enabled()') is null or to_regprocedure('public.vat_gl_history_gap()') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261214100000_coa_settings: chart of accounts settings page, sub-accounts and role moves (COA-4)',
       case when to_regprocedure('public.coa_settings_chart(date)') is null or to_regprocedure('public.coa_add_subaccount(uuid,jsonb)') is null
              or to_regprocedure('public.coa_set_role_account(text,uuid,text)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261215100000_purchase_layer_fixes: purchase FIFO layer at the weighted price, expenses in the layers, paid expenses booked once (FIX-1)',
       case when to_regprocedure('public._purchase_layer_unit_cost(numeric,numeric,numeric,numeric)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261216100000_vat_settlement: VAT offset and VAT paid to the budget (VAT-2)',
       case when to_regclass('public.vat_settlements') is null or to_regprocedure('public.vat_settlement_post(jsonb)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261217100000_entry_date_integrity: Baku "today" for journals, real RPC errors, official sale fields saved with the draft (FIX-2)',
       case when (select p.prosrc from pg_proc p where p.oid = to_regprocedure('public.create_journal_entry(jsonb)')) !~ 'document_today'
              or (select p.prosrc from pg_proc p where p.oid = to_regprocedure('public.reverse_journal_entry(uuid,text,date)')) ~ 'RAISE EXCEPTION ''entry_not_found'
            then 'missing' else 'present' end
union all
select 'pending', '20261218100000_purchase_immediate_fields: the immediate purchase stores its official / VAT fields, Baku today, real RPC errors (FIX-3)',
       case when position('is_official' in coalesce((select prosrc from pg_proc where oid = to_regprocedure('public.process_purchase_receipt_event(jsonb)')), '')) = 0
            then 'missing' else 'present' end
union all
select 'pending', '20261219100000_fix4_polywood_fifo: polywood counts and cut sale lines move the FIFO layers and post COGS (FIX-4)',
       case when position('_sale_polywood_line_cogs' in coalesce((select prosrc from pg_proc where oid = to_regprocedure('public.process_mixed_dimensional_sale(uuid,uuid,text,text,numeric,integer,uuid)')), '')) = 0
            then 'missing' else 'present' end
union all
select 'pending', '20261220100000_vat_unified_sales: sales invoice totals from the lines, VAT inside the price (VAT-U1)',
       case when to_regprocedure('public._vat_unified_sale_apply(uuid,jsonb)') is null then 'missing' else 'present' end
union all
select 'pending', '20261221100000_global_search: documents, partners and products in the command palette (SEARCH-1)',
       case when to_regprocedure('public.global_search(text,integer)') is null then 'missing' else 'present' end
union all
select 'pending', '20261222100000_vat_unified_purchases: purchase invoice totals from the lines, input VAT (VAT-U2)',
       case when to_regprocedure('public._vat_unified_purchase_apply(uuid,jsonb,jsonb)') is null then 'missing' else 'present' end
union all
select 'pending', '20261223100000_vat_unified_contract: a sales invoice keeps its contract without official fields (VAT-U4)',
       case when coalesce((select position('contract_party_mismatch' in p.prosrc) from pg_proc p
                           where p.oid = to_regprocedure('public._vat_unified_sale_apply(uuid,jsonb)')), 0) = 0
            then 'missing' else 'present' end
union all
select 'pending', '20261224100000_vat_invoice_level: one VAT rate per invoice, prices without VAT by default (VAT-U5)',
       case when coalesce((select position('v_hrate' in p.prosrc) from pg_proc p
                           where p.oid = to_regprocedure('public._vat_unified_purchase_apply(uuid,jsonb,jsonb)')), 0) = 0
            then 'missing' else 'present' end
union all
select 'pending', '20261225100000_kit_component_movements: kit sales move the components, fifo_mismatch check, opening balance on existing stock (KIT-1)',
       case when to_regprocedure('public.inventory_initial_balance_conflicts(uuid)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261226100000_duplicate_warning: similar products / customers / suppliers / partners before create (DUP-1)',
       case when to_regprocedure('public.find_duplicate_candidates(text,text,text,text,uuid,integer)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261227100000_kit_other_paths: stock_move refuses a kit, consignment moves its components (KIT-2)',
       case when to_regprocedure('public._stock_parts(uuid,numeric)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20270102100000_kit_sale_snapshot: a posted kit sale keeps its composition, consignment settlements book their cost (KIT-3)',
       case when to_regclass('public.sale_item_components') is null
            then 'missing' else 'present' end
union all
select 'pending', '20270103100000_product_units: the units each product is bought and sold in (PRODUCT-UNITS)',
       case when to_regclass('public.product_units') is null
            then 'missing' else 'present' end
union all
select 'pending', '20270104100000_sheet_pieces: sheet products, sales longer than one sheet, piece lengths of purchase drafts',
       case when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'purchase_items' and column_name = 'piece_lengths')
            then 'missing' else 'present' end
union all
select 'pending', '20270105100000_pieces_general: any product sold with cutting, scrap documents, approximate units (PIECES-GENERAL)',
       case when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'products' and column_name = 'cut_mode')
            then 'missing' else 'present' end
union all
select 'pending', '20270106100000_deli_unit_price: sales line quantity in the stock unit, usual price per stock unit (DELI-PRICE-2)',
       case when to_regprocedure('public.base_quantity(public.sale_items)') is null
             then 'missing' else 'present' end
union all
select 'pending', '20270108100000_org_structure: organisation chart (units nest, positions, heads, history) (ORG-1)',
       case when to_regclass('public.org_changes') is null then 'missing' else 'present' end
union all
select 'pending', '20270109100000_org_scope: dated org changes, unit-head scope, approver, employee unit and position (ORG-2)',
       case when to_regprocedure('public.org_apply_due_changes()') is null then 'missing' else 'present' end
union all
select 'pending', '20270110100000_cost_centers: Şöbə / Layihə on journal lines, projects, split rules, warehouse Şöbə (CC-1)',
       case when to_regprocedure('public.cc_resolve_department(uuid,uuid,uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20270111100000_cost_centers_posting: Şöbə / Layihə on documents, posted to journal lines, split rules (CC-2)',
       case when to_regprocedure('public._cc_stamp_entry(uuid,uuid,uuid,uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20270112100000_cost_centers_pl: profit and loss by Şöbə / Layihə with drill-down (CC-3)',
       case when to_regprocedure('public.cc_pl_by_dimension(date,date,text,uuid,uuid)') is null then 'missing' else 'present' end
union all
select 'pending', '20270113100000_cost_centers_assign: bulk Şöbə / Layihə for old posted documents, audit log and undo (CC-4)',
       case when to_regprocedure('public.cc_assign_documents(jsonb,uuid,uuid,uuid,boolean)') is null then 'missing' else 'present' end
union all
select 'pending', '20270114100000_budget_cycle: yearly budget cycles, unit requests, CEO approval, control settings (B1)',
       case when to_regclass('public.budget_requests') is null then 'missing' else 'present' end
union all
select 'pending', '20270107100000_pieces_count: stock counts of cut pieces with their sides (PIECES-COUNT)',
       case when to_regclass('public.inventory_count_items') is null then 'present'
            when not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'inventory_count_items' and column_name = 'actual_cut_sides')
            then 'missing' else 'present' end
union all
select 'pending', '20261228100000_consignment_return_atomic: consignment return in one transaction, stock function closed to users (CONS-1)',
       case when to_regprocedure('public.create_consignment_return_atomic(jsonb)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261229100000_party_unification_report: duplicate and unlinked counterparties report (PARTY-1)',
       case when to_regprocedure('public.party_unification_report()') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261229110000_party_report_own_company: counterparty report ignores our own company and placeholder names (PARTY-1b)',
       case when to_regprocedure('public.party_unification_report()') is null then 'missing'
            when position('v_skip_names' in pg_get_functiondef(to_regprocedure('public.party_unification_report()'))) = 0
            then 'missing' else 'present' end
union all
select 'pending', '20261230100000_party_roles_contacts: partner roles, party_contacts, party_migration_log (PARTY-2)',
       case when to_regclass('public.party_contacts') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231100000_party_link_roles: link every customer, supplier, consignment shop and founder to a partner (PARTY-3)',
       case when to_regprocedure('public.party_link_roles(boolean)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231110000_party_identity_sync: partners take the current identity of their customer / supplier / shop (PARTY-4)',
       case when to_regprocedure('public.party_sync_identity(boolean)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231120000_party_merge: merge two counterparties with a preview and an undo (PARTY-5)',
       case when to_regprocedure('public.merge_parties(uuid,uuid,boolean)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231130000_party_lookup: customer / supplier lookups find other counterparties and add the role (PARTY-7)',
       case when to_regprocedure('public.party_add_role(uuid,text)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231140000_party_balances: counterparty balances from the partner ledger + stored-vs-ledger report (PARTY-8)',
       case when to_regprocedure('public.party_balances(date)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231170000_currency_accounts: the currency of cash and bank accounts (CUR-1)',
       case when to_regprocedure('public.create_account_currency(text,text,text,text)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231180000_currency_payments: payments, transfers and opening balances on foreign-currency accounts (CUR-2)',
       case when to_regprocedure('public.post_cash_transfer_fc(jsonb)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231190000_currency_revaluation: revaluation of foreign-currency accounts (CUR-3)',
       case when to_regprocedure('public.post_revaluation(date, numeric)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231200000_currency_documents: the currency of sales and purchase invoices (CUR-4)',
       case when to_regprocedure('public._document_total_fc(text, numeric, numeric, text, integer)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231210000_currency_partner_ledger: partner balances per currency and the exchange difference of payments (CUR-5)',
       case when to_regprocedure('public.party_currency_balances(uuid, date)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20270101100000_global_search_docs: quotations, contracts, expenses, payments and journal entries in the search (GLOBAL_SEARCH_DOCS)',
       case when coalesce((select position('journal_entry' in p.prosrc) from pg_proc p
                           where p.oid = to_regprocedure('public.global_search(text,integer)')), 0) = 0
            then 'missing' else 'present' end
union all
select 'pending', '20261231230000_purchase_line_unit: the unit of a purchase line (PURCHASE-UNIT)',
       case when to_regclass('public.purchase_items') is not null
              and not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'purchase_items' and column_name = 'stock_quantity')
            then 'missing' else 'present' end
union all
select 'pending', '20261231220000_currency_other_documents: currency and rate of expenses, contracts and quotations (CUR-6)',
       case when to_regprocedure('public._document_currency_fields()') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231150000_party_documents: expenses, imports, production, deals, contracts and consignment documents point at their counterparty (PARTY-9)',
       case when to_regprocedure('public.party_fill_documents(boolean)') is null
            then 'missing' else 'present' end
union all
select 'pending', '20261231160000_vat_inclusive_lines: "prices include VAT" keeps net lines and the exact total (VAT-INCL-1)',
       case when coalesce((select position('v_given' in p.prosrc) from pg_proc p
                           where p.oid = to_regprocedure('public._vat_unified_purchase_apply(uuid,jsonb,jsonb)')), 0) = 0
            then 'missing' else 'present' end
union all
select 'data', 'rows in ' || name, n::text from counted
union all
select 'data', 'auth users', (select count(*)::text from auth.users)
union all
select 'data', 'stock total (sum of warehouse_stocks.current_stock)',
       case when to_regclass('public.warehouse_stocks') is not null then
         (xpath('/row/s/text()', query_to_xml('select coalesce(sum(current_stock), 0) as s from public.warehouse_stocks', false, true, '')))[1]::text
       end
union all
select 'data', 'newest sale',
       case when to_regclass('public.sales') is not null then
         (xpath('/row/s/text()', query_to_xml(
           'select coalesce(invoice_number, id::text) || '' at '' || created_at::text as s from public.sales order by created_at desc nulls last limit 1',
           false, true, '')))[1]::text
       end;
