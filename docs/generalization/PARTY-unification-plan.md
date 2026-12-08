# PARTY-0: one counterparty model (customers, suppliers, partners, consignment shops)

Design only. This document changes no code and no database.
Inventory taken from `main` at d4ca6da (after #194), checked against a fresh local build of every migration.

## Summary

- **Today, the same company can exist four times.** There are four tables:
  - `customers`;
  - `suppliers`;
  - `partners`: an automatic "unified" copy of each customer and supplier;
  - `consignment_partners`: shops that sell on consignment.
- **Each table has its own copy of the same details** (name, VÖEN, phone and address) and its own screen, lookup and quick-create.
- **Balances are kept in three ways:**
  - stored columns: `customers.balance`, `suppliers.balance` and the two `opening_balance` columns;
  - the partner ledger view (`partner_ledger_movements`);
  - the general ledger lines tagged with a partner (`journal_entry_lines.partner_id`).
- **This is how duplicates such as COMPETO (3 records), UMICO (2) and Lamiye appear.** A company that both buys from us and sells to us is two records. A consignment shop is a third.
- **Proposal: one counterparty ("party"), with roles.**
  - **One record per company or person:** one VÖEN, one phone list, one address, one contact list.
  - **Roles on that record:** customer, supplier, consignee (consignment shop), and optionally owner, carrier or broker.
  - **One balance, derived and never typed in:** it comes from the ledger, split by side (receivable and payable).
  - **One lookup with a role filter, and inline quick-create everywhere.** DUP-1 then offers "add the supplier role to the existing COMPETO" instead of creating a second COMPETO.
- **We build on what exists rather than starting over.** `partners` already is the unified record for customers and suppliers:
  - triggers create it;
  - the ledger, the GL tags, statements, payments and `merge_partners` all use it.
- **The plan grows `partners` into the party table.** Customers and suppliers become role details of a party, and in the end compatibility views with their old names, so old code keeps working.
- **About ten small PRs.** Each one can ship on its own:
  - new behaviour behind a flag that is off by default;
  - data steps with a dry run and an undo log.
- **The duplicates are merged only after Del confirms each group** on a dry-run report.

## 1. What exists today

### 1.1 The four tables

| Table | Columns | What it holds | Extra columns only it has |
|---|---|---|---|
| `customers` | 15 | People and companies we sell to | `default_price_tier`, `director_name`, `custom_fields`, stored `balance` and `opening_balance` |
| `suppliers` | 15 | Companies we buy from (also import carriers, brokers and subcontractors) | `quality_score`, `delivery_speed_score`, `rating_count`, `custom_fields`, stored `balance` and `opening_balance` |
| `partners` | 21 | The unified counterparty: one row per customer and per supplier, made automatically | `is_customer`, `is_supplier`, `customer_id`, `supplier_id`, `email`, `bank_name`, `iban`, `credit_limit`, `payment_terms_days`, soft delete (`is_deleted`, `deleted_at`) |
| `consignment_partners` | 11 | Shops that hold our goods on consignment (module table) | `customer_id`: the customer the settlement invoice is made for; `notes`, `is_active` |

Every table has its own copy of `name` / `full_name` / `company_name`, `phone`, `address`, `voen`, `code` and `entity_type`.

**How `partners` is kept in step today:**
- Triggers `trg_ensure_partner_for_customer` and `trg_ensure_partner_for_supplier` add a partner when a customer or supplier is **created**.
- They do not copy later edits. So a renamed customer keeps the old name on its partner row.
- Nothing links a consignment partner to `partners`. It points at a customer (`consignment_partners.customer_id`), and only for settlement invoices.

### 1.2 Foreign keys into the four tables (27)

| Points at | From |
|---|---|
| `customers` (6) | `sales.customer_id`, `production_orders.customer_id`, `consignments.customer_id`, `deals.client_id`, `consignment_partners.customer_id`, `partners.customer_id` |
| `suppliers` (12) | `purchases.supplier_id`, `expenses.supplier_id`, `import_shipments.supplier_id`, `import_shipments.carrier_id`, `import_cost_lines.partner_id`, `import_payables.partner_id`, `import_prepayments.partner_id`, `production_orders.supplier_id`, `production_orders.subcontractor_id`, `production_outsourcing.supplier_id`, `supplier_delivery_ratings.supplier_id`, `partners.supplier_id` |
| `partners` (6) | `sales.partner_id`, `purchases.partner_id`, `payments.partner_id`, `journal_entry_lines.partner_id`, `owner_transactions.owner_id` (founders), plus `partners.customer_id/supplier_id` (above) |
| `consignment_partners` (4) | `consignment_dispatches`, `consignment_inventory`, `consignment_monthly_reports` and `consignment_returns` (all `partner_id`) |

**Columns without a foreign key (8)**, which a merge must also move:
- `contracts.party_id` (with `party_name`);
- `transactions.counterparty_id`;
- `stock_lots.supplier_id`;
- `stock_lot_movements.counterparty_id` (with `counterparty_type`);
- `production_contracts.customer_id`;
- `document_requests.partner_id`;
- `calendar_attendees.partner_id`;
- `guard_findings.partner_id`.

**Name copies on documents** are printed history and stay as they are:
- `sales.customer_name`;
- `production_orders.customer_name` and `supplier_name`;
- `production_outsourcing.supplier_name`;
- `production_contracts.customer_name`;
- `consignment_orders.customer_name`;
- `document_requests.partner_name`;
- `contracts.party_name`.

`import_*.partner_id` points at **suppliers**, not partners. The name is misleading.

### 1.3 Database functions, views, triggers and policies

**50 functions** mention one of the four tables, and **107** use a `customer_id`, `supplier_id` or `partner_id` column.

**Customers (14):**
- `process_sales_invoice_event`, `save_sales_invoice_draft`, `_vat_unified_sale_apply`;
- `compute_customer_open_ar`, `refresh_customer_ar_balance`, `reconcile_customer_ar_balances`, `check_customer_ar_discrepancies`, `set_customer_opening_balance_atomic`;
- `validate_contract_legal_party`, `find_duplicate_candidates`, `home_top_revenue`, `home_week_over_week`, `chatter_models`, `_coa_national_apply`.

**Suppliers (13):**
- `process_purchase_receipt_event`, `save_purchase_invoice_draft`;
- `compute_supplier_open_ap`, `refresh_supplier_ap_balance`, `set_supplier_opening_balance_atomic`;
- `rate_supplier_delivery`, `expense_memo`, `global_search`, `home_payables_due`, `validate_contract_legal_party`, `find_duplicate_candidates`, `chatter_models`, `_coa_national_apply`.

**Partners (25):**
- the partner ledger family: `_partner_ledger_partner`, `_partner_open_items`, `_partner_report_facts`, `get_partner_balances`, `get_partner_statement`, `get_partner_reconciliation_act`, `check_partner_ledger_integrity`;
- `create_partner_payment`, `merge_partners`, `resolve_unified_partner_id`, `refresh_partner_linked_balances`;
- `ensure_partner_for_customer` / `_supplier`, `sync_sale_partner_id`, `sync_purchase_partner_id`;
- owner funds: `post_owner_transaction`, `cancel_owner_transaction`, the `_1c` variants, `founder_balances`, `owner_fund_balances`;
- `apply_document_date_change`, `_date_change_header`, `global_search`, `find_duplicate_candidates`.

**Consignment partners (4):**
- `create_consignment_dispatch_atomic`, `create_consignment_return_atomic`, `settle_consignment_partner_atomic`, `set_consignment_initial_balance_atomic`.

**Other database objects:**
- **View:** `partner_ledger_movements`, built from customers, suppliers and partners (spec: `docs/ledgers/partner-ledger-spec.md`).
- **Triggers:** the two `ensure_partner_for_*` triggers, and `chatter_track_changes` on customers.
- **RLS:** four policies (select, insert, update, delete) on each of the four tables.
- **GL tag:** `_gl_partner_tag` tags lines on the receivable and payable control accounts with `partner_type = 'partner'` and the `partners.id`.

### 1.4 The app

**Direct table reads and writes:**

| Table | `.from(...)` calls | Files |
|---|---|---|
| `customers` | 30 | 20: customers page, `QuickAddCustomerModal`, `InvoiceForm`, Polywood mixed invoice, production, consignment, contracts, CRM (`pipeline.ts`, `crm/lib/api.ts`), calendar, dashboard, AI context and tools, the assistant's `proposalExecute`, `backup.ts`, `entityDelete.ts`, `partners.ts`, `customerAr.ts` (two), `deliveryAct.ts` |
| `suppliers` | 18 | 13: `suppliers/api.ts`, `QuickAddSupplierModal`, `fetchPurchases`, expenses, imports (`imports.ts`, `posting.ts`), production (two), contracts, calendar, `supplierAp.ts`, `entityDelete.ts`, `partners.ts` |
| `partners` | 9 | 5: `partners.ts`, `fetchPartners.ts`, `glFinancialReports.ts`, `imports/posting.ts`, `InvoiceForm` |
| `consignment_partners` | 8 | 1: `consignment.ts` |

**Lookups** (`src/components/lookups/registry.ts`) have four party entities, each with its own create permission:

| Entity | Table | Create permission | Used in |
|---|---|---|---|
| `customer` | customers | `can_manage_customers` | 7 files (invoice, Polywood, production order and workflow, CRM deal and pipeline, customers page) |
| `supplier` | suppliers | `can_manage_suppliers` | 11 files (suppliers page, purchase, expense, five import screens, production order and detail, quick-add) |
| `partner` | partners | `can_manage_customers` | 5 files (payments, partner form, owner funds (two), partner statement) |
| `consignmentPartner` | consignment_partners | `can_manage_consignments` | 4 files (dispatch, opening balance, return, settlement) |

**Screens:**
- `/customers`, `/suppliers` and `/dashboard/partners` (with `[id]`);
- the consignment partner list inside `/consignments`;
- the partner statement and reconciliation act (accounting);
- the opening balances page.

**Quick-create:** `QuickAddCustomerModal`, `QuickAddSupplierModal`, `QuickCreateDialog` (lookups), `PartnerFormModal`, `SupplierFormDrawer`, and the consignment partner form. DUP-1 (#193) added its warning to most of them, behind `DUPLICATE_WARNING`.

**Calls to the party functions:**
- `create_partner_payment`;
- `merge_partners`;
- `get_partner_statement` (3 places), `get_partner_reconciliation_act`, `get_partner_turnover`;
- `compute_partner_open_receivables`, `compute_partner_open_payables`, `compute_partner_net_balance`;
- `reconcile_customer_ar_balances` (2), `check_customer_ar_discrepancies` (3);
- the three opening-balance setters;
- `find_duplicate_candidates`.

**e-Qaimə:** `fetchPartyVoen(table: "customers" | "suppliers")` in `src/lib/tax/eQaimeDocuments.ts` reads the VÖEN from one table or the other.

**Permissions:**
- `can_view_customers` / `can_manage_customers`;
- `can_view_suppliers` / `can_manage_suppliers`;
- `can_view_consignments` / `can_manage_consignments`.

There is no partner permission of its own: the partner screens and actions use the customer permissions.

**Tests:** 55 files mention `customers`, 37 `suppliers`, 35 `partners` and 3 `consignment_partners` (node + SQL). 86 source files use a `customer_id`, `supplier_id` or `partner_id` field.

### 1.5 Where balances live

| Place | What | Who writes it |
|---|---|---|
| `customers.balance` | stored open receivable | `refresh_customer_ar_balance` (after invoices and payments); `reconcile_customer_ar_balances` repairs it |
| `suppliers.balance` | stored open payable | `refresh_supplier_ap_balance` |
| `customers.opening_balance`, `suppliers.opening_balance` | opening balance, also posted to the GL (customer: 1200/3900; supplier: 3900/2100) | `set_*_opening_balance_atomic` |
| `partner_ledger_movements` (view) | every movement per partner and side, derived from documents, cash and GL | read-only; feeds statements, reconciliation act, debtors/creditors, aging |
| `journal_entry_lines.partner_id` | GL lines on the receivable and payable control accounts tagged with the partner | the posting functions |
| `consignment_inventory` | goods held by a consignment shop (quantity, not money) | the consignment functions |
| `owner_transactions` | founder money in and out (partner = owner) | owner funds |

The stored balances can drift from the ledger: `check_customer_ar_discrepancies` exists because they did. The ledger view and the GL do not drift, because they are computed from what happened.

## 2. The proposed model

### 2.1 One party, with roles

```
partners  (the party: one row per real company or person)
  id, code, entity_type (legal / physical)
  name, company_name, full_name, director_name
  voen                      -- one VÖEN; unique among live legal parties (Del decides: hard rule or warning)
  address, email, bank_name, iban
  is_customer, is_supplier, is_consignee, is_owner, is_carrier, is_broker   -- roles (decision 4)
  credit_limit, payment_terms_days, default_price_tier
  is_active, is_deleted, deleted_at, merged_into_id
  custom_fields, created_at, updated_at

party_contacts            -- many phones / people per party
  party_id, kind (phone / email / person), value, label, is_primary

customers / suppliers / consignment_partners   -- role details, 1:1 with a party, keyed by party_id
  customers:            price tier (moves to party), director (moves to party)
  suppliers:            quality_score, delivery_speed_score, rating_count
  consignment_partners: notes, is_active (shop open or closed)
```

**Why grow `partners` and not start a new `parties` table:**
- `partners` already has the roles (`is_customer`, `is_supplier`), the soft delete and a merge function.
- Every GL tag, payment, statement, owner-fund row and the ledger view already point at `partners.id`.
- A new table would mean moving all of those as well.
- The name can stay `partners` in the database. On screen it reads "Tərəfdaş / Counterparty / Контрагент". (Del decides the screen name, §4.)

**Rules:**
- **One company, one row.** A shop that buys from us, sells to us and holds consignment goods is one party with three roles.
- **Identity lives only on the party:** name, VÖEN, address, phones and contacts. Role tables keep only role data.
- **Documents point at the party.**
  - `sales.partner_id` and `purchases.partner_id` already exist and are filled by `sync_*_partner_id`.
  - The other document tables get a `party_id` next to their old column, filled in the same way.
- **The old customer and supplier ids keep working until the last step.** The role row is still there, linked 1:1 to the party.

### 2.2 One balance, derived

- **Balance = the partner ledger** (`partner_ledger_movements`, which already follows the GL rules) per side:
  - receivable: what they owe us;
  - payable: what we owe them;
  - net: both together.
- **A view `party_balances(party_id, receivable, payable, net, as_of)`** replaces every read of `customers.balance` and `suppliers.balance`.
  - It is the same maths as `get_partner_balances`, which the statements use today.
- **Opening balances stay as they are posted** (GL entries and the ledger's `opening_*` rows). A party that was both a customer and a supplier keeps both openings, one on each side.
- **The stored balance columns are kept, still refreshed, until the screens read the view.**
  - A comparison report lists every party where stored ≠ derived.
  - After a clean run the columns are dropped (last PR).
- **Consignment goods stay quantities** in `consignment_inventory`, keyed by the party. The money comes from the settlement invoices, as today.

### 2.3 Lookups and quick-create (Del's rule: inline create everywhere)

**One lookup entity, `party`, with a role filter.** For example:
- the sales invoice asks for `role: customer`;
- the purchase asks for `role: supplier`;
- payments ask for any role;
- consignment asks for `role: consignee`;
- import carriers and brokers ask for `role: supplier` (or a `carrier` role, §4).

**Results:**
- The list shows the name, VÖEN and phone, plus role chips.
- Parties without the asked role are still found, under "Other counterparties", with an action "Add as supplier". Choosing one adds the role and uses it.
- This is the main fix for duplicates: the user finds COMPETO even when it is "only a customer" so far.

**"+ New" in every lookup** opens one party quick-create form:
- name, legal or physical, VÖEN, phone;
- the role is preset from the lookup;
- the role-specific fields sit in a collapsed "More" section.

**Permission to create** is the permission of the role being added (§2.5).

### 2.4 Duplicate warning (DUP-1) with roles

- `find_duplicate_candidates` searches **parties** instead of four tables. The matching stays the same: normalised name, VÖEN and phone.
- **Each candidate shows its roles.** The buttons depend on the situation:
  - **Same party, role missing:** "Use COMPETO and add the supplier role" (main button) or "Create anyway".
  - **Same party, role present:** "Use this one" or "Create anyway".
- **Same VÖEN on a live legal party:** a refusal or a strong warning (Del decides, §4).
  - Physical persons have no VÖEN, so their phone match stays a warning only.

### 2.5 Permissions

| Action | Permission |
|---|---|
| See the party list and cards | any of `can_view_customers`, `can_view_suppliers` or `can_view_consignments` (the list shows the parties with roles the user may see) |
| Create or edit identity (name, VÖEN, contacts) | `can_manage_customers` or `can_manage_suppliers` |
| Add or remove a role | that role's manage permission: customer → `can_manage_customers`; supplier → `can_manage_suppliers`; consignee → `can_manage_consignments`; owner → the owner-funds permission |
| Merge parties | a new `can_merge_parties` (admin by default) |
| Balances and statements | unchanged (partner ledger permissions) |

No existing permission is removed, so roles that work today keep working.

## 3. Migration plan (small PRs)

**Rules for every PR:**
- **Flags:** new behaviour is behind a flag that is off by default.
- **Migrations:** one self-contained file each, which Del runs in the SQL editor.
- **Data steps:** every data step has:
  - a dry-run function that returns what it would do and writes nothing;
  - a log table (`party_migration_log`: step, row, old value, new value, time);
  - an undo function that replays the log backwards.
- **Old screens keep working until the last PR.**

| # | PR | What it does | Flag | Data change | Undo |
|---|---|---|---|---|---|
| 1 | **PARTY-1 report** | Read-only report `party_unification_report()`. It lists: customers and suppliers without a partner; partners whose name, VÖEN or phone differ from their customer or supplier; consignment partners with no link; and **duplicate groups** (same VÖEN, same normalised name, same phone) with their document counts and balances. This is where COMPETO, UMICO and Lamiye show up, with every record and how much hangs on each. | none (admin-only report) | none | — |
| 2 | **PARTY-2 roles and contacts** | Adds `is_consignee`, `is_owner`, `merged_into_id`, `updated_at` and the identity columns that `partners` lacks (`director_name`, `default_price_tier`, `custom_fields`) to `partners`. New tables `party_contacts` and `party_migration_log`. | none (unused yet) | none | drop the new columns and tables |
| 3 | **PARTY-3 link every role row** | Backfills a partner for every customer and supplier that has none. Adds `consignment_partners.party_id`, filled by: its `customer_id`'s partner, then a match on VÖEN, then a new partner. Sets `is_consignee` and `is_owner` (founders in `owner_transactions`). Triggers keep new rows linked. | none | adds partner rows and link ids | dry run first; log; undo removes the rows it created and clears the links |
| 4 | **PARTY-4 identity sync** | Makes the party the master of name, VÖEN, phone and address. Edits on the old customer, supplier and consignment forms are copied to the party by triggers (one way, guarded against loops). A one-off step copies current values and lists conflicts for Del (two different VÖENs on one party). | none | updates partner identity columns | log + undo |
| 5 | **PARTY-5 merge tool** | `merge_parties(source, target, dry_run)` replaces `merge_partners`. It moves every reference: the 27 foreign keys and the 8 loose columns in §1.2, role rows, contacts, consignment stock (summed per product) and opening balances (posted as GL transfers, not edited). It keeps the source as `is_deleted`, `merged_into_id = target`, so old documents still resolve. The admin screen shows the dry run first. | `PARTY_MERGE` | moves references | every moved row is logged; `unmerge_parties(log id)` puts them back while nothing newer touches them |
| 6 | **Merge the known duplicates** | Using the PARTY-1 report, Del confirms each group (which record survives, which name and VÖEN are right). An admin runs PARTY-5 on each pair, on a branch database first and then on production. | — | as PR 5 | as PR 5 |
| 7 | **PARTY-6 one lookup and quick-create** | Lookup entity `party` with a role filter, "add role" on pick, one quick-create form, and DUP-1 on parties with roles. The forms switch to it one by one: invoice, purchase, payment, expense, imports, production, consignment, CRM, contracts. | `PARTY_LOOKUP` | none | flag off |
| 8 | **PARTY-7 balances from the ledger** | View `party_balances`. The customer, supplier and partner screens and the dashboard read it. A comparison report shows stored vs derived. | `PARTY_BALANCES` | none | flag off |
| 9 | **PARTY-8 one counterparty screen** | `/partners`: a list with role chips and filters, and a card with identity, contacts, roles, balance per side, documents and statement. `/customers` and `/suppliers` become saved filters of it when the flag is on. | `PARTY_SCREEN` | none | flag off |
| 10 | **PARTY-9 documents point at the party** | Adds `party_id` next to `customer_id` / `supplier_id` on expenses, imports, production, deals, contracts and consignment tables. Backfills it, and keeps it filled by triggers like `sync_sale_partner_id`. Reports and e-Qaimə (`fetchPartyVoen`) read the party. | none | fills new columns | clear the columns |
| 11 | **PARTY-10 cut-over** | After a few weeks with all flags on: identity columns are dropped from `customers`, `suppliers` and `consignment_partners`, and **compatibility views** with the old names expose the old columns (joined from the party), with INSTEAD OF triggers for old writers. The stored balance columns are dropped, and their refresh functions become no-ops that return the derived value. The flags are removed. | — | drops columns (after a backup) | restore from the pre-cut-over backup; this one step has no in-database undo, so it waits until Del is sure |

**Order:**
- PRs 1–5 change nothing staff can see.
- PR 6 is the first visible change: fewer duplicate names.
- PRs 7–9 are switched on one by one.
- PR 11 is last and needs Del's go-ahead.

**How each data step is tested:**
- a local Postgres test with seeded duplicates;
- the dry run on a copy of production (a Supabase branch), compared with the PARTY-1 report;
- the real run, with Del running the file himself.

### How the known duplicates get merged

1. PARTY-1 lists each group with its records, VÖEN, phone, roles, number of documents and balance per side. For example: COMPETO (3 records: perhaps 2 customers and 1 supplier), UMICO (2), Lamiye. I do not know their exact records here: I did not look at production data.
2. Del picks the survivor in each group, and the correct name and VÖEN.
3. PARTY-5 dry run for each pair. It shows what moves: documents, payments, GL tags, consignment stock and the opening balances.
4. The real merge for each pair.
5. Afterwards, the statement of the survivor equals the sum of the old statements, and the PARTY-1 report no longer lists the group.
6. Opening balances are not added together by editing. Each merged record's opening stays as posted, on its side. The statement shows them as separate opening lines, which is correct for the audit trail.

## 4. Risks, and what Del must decide

### Risks

- **Size.** 27 foreign keys, 8 loose columns, about 50 database functions, 30 app files that query the tables directly (86 that carry the id fields), and about 90 test files. Small PRs and compatibility views keep each step safe, but the whole plan is weeks of work.
- **Merges move history.** A wrong merge puts a company's invoices on another company.
  - Mitigation: dry run first, Del confirms each group, and an undo from the log.
  - The undo only works while nothing newer touches the moved rows, so merges should be checked soon after.
- **Stored balances vs the ledger.** When screens switch to derived balances, any old drift becomes visible as a "changed" balance.
  - The comparison report in PR 8 must be reviewed before the switch.
- **Two-way edits during the transition** (old forms and the new party form) can loop or overwrite each other.
  - The sync is one way (the role table copies to the party), with a loop guard. The new form writes the party and then the role row.
- **The VÖEN uniqueness rule** may block saving a record that today saves fine (for example a branch of a company with the same VÖEN). Hence a warning first, a hard rule only if Del wants it.
- **Consignment module.** Its tables exist only where the module is installed. Every migration must keep the `to_regclass` guards.
- **Printed documents** keep their saved names. Old invoices still show the old name after a merge or rename, which is the correct behaviour for documents.
- **Reports and exports** that read `customers` or `suppliers` directly (backup, AI tools, dashboard, CRM, calendar) need checking at the cut-over. The compatibility views cover reads; writes go through the INSTEAD OF triggers.

### Decisions for Del

Del's answers of 2026-12-08 are final. Later PRs follow them:

| # | Question | Decision |
|---|---|---|
| 1 | Screen name of the single record | **"Tərəfdaş"** (en "Counterparty", ru "Контрагент") |
| 2 | The same VÖEN on two records | **Warn and allow**, never refuse (branches of one company can share a VÖEN) |
| 3 | A consignment shop that also buys from us | **One counterparty**, with the roles consignee + customer (and supplier if we buy from it) |
| 4 | Founders, carriers, customs brokers | **Roles on the same record**, as in other ERPs: `is_owner`, `is_carrier`, `is_broker` next to customer / supplier / consignee |
| 6 | Physical persons with the same phone | **Warning only**, never treated as the same person automatically |
| 8 | Who may merge | **Admin only** (`can_merge_parties`, given to the admin role) |

Still open:

5. **Each duplicate group** (COMPETO, UMICO, Lamiye and any others): which record survives, with which name, VÖEN and phone. Del decides on the PARTY-1 report (Settings > Tərəfdaş yoxlanışı) before PARTY-5 merges anything.
7. **When to cut over** (PR 11) and drop the old columns: after how many weeks with the flags on. Asked again before PR 11.
