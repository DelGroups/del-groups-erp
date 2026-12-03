# گزارش بررسی عمیق سیستم (فاز B) — ۲۰۲۶-۱۲-۰۳

این گزارش فقط یافته است و هیچ کد یا دیتابیسی تغییر نکرده. قدم بعدی بعد از تصمیم مشترک با Del برداشته می‌شود.

## روش بررسی

- آخرین نسخه‌ی `main` (بعد از PR #158) بررسی شد.
- **اسکیمای کامل فعلی** روی یک Postgres خالی محلی ساخته شد: baseline تولید (۲۰۲۶-۱۰-۰۶) به‌اضافه‌ی ۶۱ مایگریشن بعدی. نتیجه: ۱۵۱ جدول، ۵ view، ۵۳۵ تابع و ۳۹۲ policy امنیتی.
- روی همین اسکیما جدول‌ها، کلیدهای خارجی، توابع، مجوزها و کدهای حساب بررسی شدند.
- روی کد: `npm test`، `eslint` و `tsc` اجرا شد، و تکرار مسیرها، کامپوننت‌ها و متن‌ها شمرده شد.
- **داده‌ی واقعی production بررسی نشد**، چون طبق قانون پروژه روی دیتابیس production هیچ SQLی اجرا نمی‌کنم. بخش «تصمیم‌ها» این را توضیح می‌دهد.

سطح اهمیت:
- 🔴 فوری یا خطرناک
- 🟠 مهم، قبل از فروش باید درست شود
- 🟡 پاک‌سازی

---

## ۱. خلاصه در یک صفحه

| # | یافته | سطح |
|---|---|---|
| 1 | ۹۹ تابع SECURITY DEFINER (غیر تریگر) برای نقش `anon` (کاربر لاگین‌نکرده) قابل اجرا هستند. ۲۲تای آن‌ها **داده را تغییر می‌دهند و هیچ چک مجوزی ندارند** (عدد دقیق‌شده در بررسی دوم؛ قبلاً با تابع‌های تریگر ۱۲۸ و ۳۸ نوشته بودم). مثال: `delete_document_cash_transactions` که تراکنش صندوق را پاک می‌کند. | 🔴 |
| 2 | **ادات (VAT) در دفتر کل جدا نمی‌شود.** فاکتور فروش کل مبلغ را به 4000 (درآمد) می‌برد و فاکتور خرید کل مبلغ را به 1300 (انبار). حساب «ادات پرداختنی» اصلاً در چارت نیست. | 🔴 حسابداری |
| 3 | دفتر کل تک‌ارزی است. سطر سند حسابداری ستون ارز و نرخ ندارد، ولی فاکتور فروش می‌تواند سطر ارزی داشته باشد. | 🟠 |
| 4 | ۳۶ تابع SQL کد حساب ثابت دارند (1100، 1200، 1300، 2100، 4000 و…). | 🟠 |
| 5 | سه جدول برای طرف حساب: `customers`، `suppliers` و `partners`. فروش هم `customer_id` دارد و هم `partner_id`. واردات فقط به `suppliers` وصل است. | 🟠 |
| 6 | مانده‌ها در ۴ تا ۶ جا جدا نگه داشته می‌شوند و حدود ۱۷ تابع هر کدام خودشان آن‌ها را به‌روز می‌کنند. | 🟠 |
| 7 | **۱۰۳۰ خطای TypeScript** پنهان است (`ignoreBuildErrors: true`). فایل تایپ دیتابیس فقط ۴۴ جدول از ۱۵۱ جدول را می‌شناسد. | 🟠 |
| 8 | `eslint` روی main رد می‌شود (۱۶۳ خطا)، از جمله ۸ خطای «rules-of-hooks» که باگ واقعی React هستند. هیچ CIی روی PRهای ERP اجرا نمی‌شود. | 🟠 |
| 9 | دو کتابخانه‌ی کامپوننت هم‌زمان هستند، ۴۹ فایل هر دو را با هم استفاده می‌کنند، و چند صد عنصر خام HTML داریم. | 🟠 UI |
| 10 | حدود ۱۵۰۰ متن آذری ثابت خارج از i18n (در UI و پیام‌های خطا). | 🟠 |
| 11 | جدول‌ها، مسیرها، توابع و فلگ‌های تکراری یا مرده (جزئیات پایین). | 🟡 |
| 12 | خبر خوب: **۱۱۱۶ تست، همه سبز.** هسته‌ی حسابداری دوطرفه، قفل دوره، پاک‌نشدن سند، FIFO و لات درست طراحی شده‌اند. | ✅ |

---

## ۲. امنیت 🔴

### ۲.۱ توابعی که بدون ورود قابل اجرا هستند

> عدد دقیق (بررسی دوم، بدون تابع‌های تریگر): ۲۱۶ تابع در کل برای anon قابل اجرا، ۹۹ تابع SECURITY DEFINER قابل صدا زدن از بیرون، ۲۲ تابع نویسنده بدون چک مجوز.

- Supabase کلید `anon` را در مرورگر به همه می‌دهد. هر تابعی که برای `anon` قابل اجرا باشد، از اینترنت بدون لاگین هم صدا زده می‌شود (`/rest/v1/rpc/<نام>`).
- این توابع SECURITY DEFINER هستند، یعنی RLS را دور می‌زنند.
- در اسکیمای فعلی، ۱۲۸ تابع SECURITY DEFINER برای `anon` قابل اجرا هستند. مجوزها از `11_grants.sql` و برابر snapshot production هستند.
- از این‌ها، حدود ۷۱ تابع هیچ چک `auth.uid()` یا مجوزی در بدنه ندارند (چک با الگو انجام شد و دقیق نیست). حدود ۳۸تا می‌نویسند یا پاک می‌کنند.
- بعضی‌ها تابع تریگر هستند و از بیرون صدا زده نمی‌شوند، پس خطر ندارند.
- خطرناک‌ترین‌ها که از بیرون صدا زده می‌شوند:
  - `delete_document_cash_transactions`: تراکنش‌های صندوق را با شناسه یا با متن یادداشت پاک می‌کند.
  - `create_manual_expense_transaction`، `post_cash_transaction`، `post_sale`
  - `void_sale_invoice`، `void_purchase_invoice`، `revert_purchase_stock`
  - `merge_partners`
  - `process_mixed_dimensional_sale`، `rollback_mixed_dimensional_sale`، `upsert_warehouse_stock_from_product`
  - `create_product_with_bom_atomic`، `complete_custom_production_delivery_atomic`
  - `refresh_customer_ar_balance`، `refresh_supplier_ap_balance`

**پیشنهاد:** یک PR امنیتی جدا و فوری:
1. `REVOKE EXECUTE ... FROM anon, public` برای همه‌ی توابع (به‌جز چند تابع لازم برای صفحه‌ی ورود).
2. فقط `authenticated` اجازه داشته باشد.
3. توابع نویسنده یک چک مجوز بگیرند.
4. اول روی دیتابیس dev تست شود.

این «ویژگی جدید» نیست و اصلاح امنیتی است. ولی چون روی production اجرا می‌شود، **تصمیم با Del است** (بخش ۹).

**یادآوری:** این یافته از snapshot اسکیما است. قبل از اصلاح باید روی پروژه‌ی dev با کلید anon تست شود که واقعاً از بیرون قابل صدا زدن است.

### ۲.۲ بقیه

- ۸ جدول RLS روشن ولی هیچ policy ندارند (`consignments`، `consignment_items`، `monthly_commissions`، `document_number_counters`، `import_operations` و…). یعنی برای کاربر عادی بسته‌اند؛ این امن است ولی نشان می‌دهد این جدول‌ها یا مرده‌اند یا فقط از توابع استفاده می‌شوند.
- ۷ تابع SECURITY DEFINER `search_path` ثابت ندارند (ریسک کم، ولی استاندارد Supabase آن را می‌خواهد).

---

## ۳. حسابداری

### ۳.۱ ادات در دفتر کل جدا نمی‌شود 🔴

- `post_sale_invoice_gl_journal` فقط دو سطر می‌سازد: بدهکار 1200 و بستانکار 4000، هر دو به اندازه‌ی `total_amount`.
- جدول `sales` ستون‌های `vat_total`، `vat_amount` و `vat_mode` دارد، ولی ادات به حساب «ادات پرداختنی» نمی‌رود.
- `post_purchase_bill_gl_journal` هم فقط 1300 و 2100 می‌سازد. ادات ورودی (1410) فقط در هزینه‌ها استفاده می‌شود.
- **نتیجه:** برای شرکتی که ادات‌پرداز است، درآمد و ارزش انبار در ترازنامه و سود و زیان با ادات بزرگ‌تر از واقعی نشان داده می‌شوند، و بدهی ادات به دولت در دفتر کل دیده نمی‌شود.
- باید با حسابدار Del Groups چک شود که فاکتورهای ادات‌دار واقعاً چقدر هستند.

### ۳.۲ چارت حساب

- ۲۶ حساب با کدهای ۴ رقمی خودساخته. این همان چارت ملی آذربایجان (NAS) نیست.
- حساب‌های تکراری:
  - 1000 و 1100 (هر دو صندوق)
  - 4000 و 4100 («کد قدیمی» درآمد)
  - 5000 و 5100 (هر دو بهای تمام‌شده)
  - 3000 و 3100 (هر دو سرمایه)
- حساب‌هایی که برای شرکت عادی لازم است و نیست:
  - ادات پرداختنی
  - حقوق پرداختنی
  - مالیات بر درآمد و DSMF پرداختنی
  - بانک جدا از صندوق
  - دارایی ثابت و استهلاک انباشته
  - پیش‌پرداخت‌ها
  - سود انباشته
  - هزینه‌های تفکیکی (حقوق، اجاره، حمل…)

### ۳.۳ کد حساب ثابت در ۳۶ تابع 🟠

- `post_sale_invoice_gl_journal` (1200، 4000)، `post_purchase_bill_gl_journal` (1300، 2100)، `post_sale_cogs_journal` (1300، 5000)
- `post_cash_transaction` (1100، 1200، 2100)، `_post_payment_lines`، `post_cash_transfer`، `post_owner_transaction`
- `receive_import_shipment`، `confirm_import_shipment`، `_imports_*`
- `inventory_count_post`، `post_initial_balance_journal`، `process_production_*_event`
- `get_gl_pl_summary` (5000، 5100)
- چک‌های گارد

همه باید از یک جدول «نگاشت حساب» بخوانند.

### ۳.۴ چند ارزی 🟠

- `journal_entry_lines` فقط `debit` و `credit` دارد، بدون ارز، مبلغ ارزی و نرخ.
- فرم فاکتور فروش سطر ارزی و «mixed currency» دارد. فقط فاکتور رسمی و ادات‌دار به AZN محدود می‌شود.
- `post_sale_invoice_gl_journal` مبلغ را بدون ضرب در نرخ ثبت می‌کند.
- باید روی داده‌ی واقعی چک شود که آیا فاکتور غیر AZN ثبت شده و دفتر کل را اشتباه کرده یا نه.

### ۳.۵ دفترهای موازی و مانده‌های ذخیره‌شده 🟠

| مانده | جایی که نگه داشته می‌شود | تعداد تابعی که مستقیم تغییرش می‌دهد |
|---|---|---|
| صندوق و بانک | `accounts.balance` + جدول `transactions` + دفتر کل | ۱۷ تابع |
| بدهی مشتری و تأمین‌کننده | `customers.balance`، `suppliers.balance` + `payments` + دفتر کل | ۸ تابع |
| موجودی کالا | `products.stock` + `warehouse_stocks.current_stock` + `stock_lot_balances` + `inventory_batches` + `polywood_inventory_items` و `polywood_pieces` + `consignment_inventory` | ۱۲+ تابع |

هر کدام از این توابع ممکن است یکی را به‌روز کند و دیگری را نه. ابزارهای `stock_integrity_fix`، `reconcile_account_balance_atomic`، `refresh_*_balance` و نگهبان حسابداری برای همین ساخته شده‌اند.

**راه درست:** یک منبع حقیقت. پول از دفتر کل و کالا از حرکت انبار (`stock_movements`). بقیه یا view باشند، یا cache که فقط یک تابع مرکزی آن را می‌سازد.

### ۳.۶ چند مسیر برای یک کار 🟡

- **ثبت فروش:** `post_sale`، `post_sales_invoice_draft` و `process_sales_invoice_event` هر سه از اپ صدا زده می‌شوند. `create_sale_atomic` دیگر استفاده نمی‌شود ولی هنوز هست و برای anon باز است.
- **خرید:** `create_purchase_atomic` استفاده نمی‌شود.
- **ابطال:** `void_sale_invoice`، `void_sale_atomic`، `void_purchase_invoice` و `void_purchase_atomic` استفاده نمی‌شوند. ابطال الان مسیر دیگری دارد.
- **پرداخت:** `record_payment_atomic` استفاده نمی‌شود. `create_partner_payment` و `_post_payment_lines` فعال هستند.
- `post_cash_transaction` دو نسخه (overload) دارد.

### ۳.۷ آن‌چه درست است ✅

- سند نامتوازن رد می‌شود.
- سند ثبت‌شده پاک نمی‌شود.
- برگشت سند هست.
- قفل دوره هست.
- سند حسابداری به سند اصلی لینک دارد.
- FIFO و لات‌ها هستند.
- تراز آزمایشی، ترازنامه، سود و زیان و akt sverki از دفتر کل ساخته می‌شوند.

---

## ۴. دیتابیس: تکرارها و ارتباط‌ها

### ۴.۱ جدول‌های هم‌معنی

| موضوع | جدول‌ها | پیشنهاد |
|---|---|---|
| طرف حساب | `customers`، `suppliers`، `partners`، `consignment_partners`، `production_contractors` | فقط `partners` (با نقش مشتری، تأمین‌کننده، پیمانکار، امانی) |
| دسته‌ی کالا | `categories` (که خودش `parent_id` دارد) + `sub_categories` + ستون متنی `products.category` و `products.subcategory` | فقط `categories` درختی |
| دسته‌ی مالی | `financial_categories`، `expense_categories` | یکی |
| تنظیمات | `settings`، `system_settings`، `company_settings`، `company_profile` | یک جدول تنظیمات + یک پروفایل شرکت |
| فرمول ساخت (BOM) | `product_bom` (کیت فروش)، `production_boms` + `production_bom_items` (تولید) | یک مدل BOM با نوع |
| پورسانت | `commission_rules`، `employee_commission_rules`، `sales_commissions`، `monthly_commissions` + `details` (مرده) | یکی |
| امانی (consignment) | `consignments`، `consignment_items`، `consignment_orders` (مرده، بدون استفاده) + `consignment_partners`، `dispatches`، `returns`، `inventory`، `monthly_reports` (فعال) | حذف نسخه‌ی مرده |
| صندوق | `accounts` (صندوق و بانک) در برابر `chart_of_accounts` | `accounts` فقط زیرمجموعه‌ی «صندوق و بانک» در چارت باشد |
| حداقل موجودی | `products.min_stock`، `products.min_stock_level`، `warehouse_stocks.min_stock_level` | یکی |
| ستون‌های جمع فاکتور | در `sales`: `subtotal` و `subtotal_amount`، `vat_total` و `vat_amount`، `total_amount` و `grand_total` | یک ستون برای هر مقدار |

### ۴.۲ جدول‌های بدون استفاده در کد

- `consignments`، `consignment_items`، `consignment_orders`
- `monthly_commissions`، `monthly_commission_details`
- `n8n_chat_histories`
- `document_expenses`

### ۴.۳ ستون‌هایی که باید کلید خارجی داشته باشند و ندارند

- `stock_lot_movements.product_id` و `warehouse_id`، `stock_lot_balances.product_id`، `stock_lots.supplier_id`
- `sales.seller_id`، `purchases.responsible_id`
- `production_contracts.customer_id`، `production_orders.contractor_id`
- `cash_transfers.journal_entry_id` (و `in_tx_id`، `out_tx_id`)، `owner_transactions.journal_entry_id` و `tx_id`

بقیه‌ی ستون‌های بدون کلید (`res_id`، `document_id`، `source_id`) چندشکلی هستند و طبیعی‌اند.

### ۴.۴ پالی‌وود در دیتابیس

- ۴۹ تابع SQL به «polywood» یا «dimensional» اشاره دارند.
- دو جدول اختصاصی دارد.
- ستون‌های مرتبط در `products`: `is_dimensional`، `full_sheet_length_m`، `base_length`، `base_width`، `buy_price_cut`، `sell_price_cut`.
- ستون‌های مرتبط در `sales` و `sale_items`: `polywood_sale_mode` و `polywood_length_m`.
- ۷۶ فایل خارج از ماژول polywood به آن وابسته‌اند (inventory، products، sales، production).
- نکته‌ی خوب: `products.brand` از قبل هست.

---

## ۵. کیفیت کد

| معیار | نتیجه |
|---|---|
| تست‌ها | ۱۱۱۶ تست، ۱۱۱۶ سبز ✅ |
| ESLint | ❌ ۱۶۳ خطا و ۵۳ هشدار: ۱۱۰ مورد setState داخل effect، ۸ خطای rules-of-hooks در `settings/barcode/page.client.tsx` (باگ واقعی)، ۳۸ متغیر بی‌استفاده |
| TypeScript | ❌ ۱۰۳۰ خطا، پنهان با `ignoreBuildErrors: true` در `next.config.ts`. علت اصلی: `src/types/supabase.generated.ts` فقط ۴۴ جدول از ۱۵۱ را دارد. بیشترین خطا در production.ts (۱۱۷)، initialBalance.ts (۹۹)، crm.ts (۵۱)، consignment.ts (۴۵) |
| `any` در کد | حدود ۶۵۷ مورد |
| فایل‌های خیلی بزرگ | `InvoiceForm.tsx` ۳۳۹۱ خط، `PostingPanel.tsx` ۱۷۶۴، `PurchaseForm.tsx` ۱۶۴۹، `ProductionOrderDetailPage.tsx` ۱۶۴۷ |
| CI | برای ERP هیچ workflowی روی PR تست، lint یا build را اجرا نمی‌کند. فقط `deploy.yml` بعد از merge، و `db-baseline.yml` |
| اندازه | حدود ۲۱۰ هزار خط TS و TSX، ۱۰۶ صفحه |

---

## ۶. مسیرها، فلگ‌ها، کد مرده

- مسیرهای تکراری یا قدیمی:
  - `/comissions` (صفحه‌ی «Legacy») و `/commissions`
  - `/warehouse` (فقط موجودی اول دوره) و `/warehouses`
  - صفحه‌های `/dashboard/*` (partners، payments، inventory/polywood/import، warehouse/slips…) کنار صفحه‌های اصلی
  - `/polywood`
  - `/inventory-audit` کنار شمارش انبار
- ۲۹ متغیر فلگ: `NEW_UI`، `UI_STANDARD`، `UI_UNIFIED`، `NEW_HOME`، `NEW_CRM`، `NEW_IMPORTS`، `LIST_COLUMNS`، `SETTINGS_V2`، `STOCK_TRANSFERS_V2`، `LOT_TRACKING`، `PARTNER_LEDGERS` و…
  - چند فلگ **AUDIENCE** دارند (فقط ادمین‌ها).
  - **مدیران و کارمندان الان دو سیستم متفاوت می‌بینند.** این مستقیم با هدف «یک مدل» در تضاد است.
  - هر فلگ یعنی دو مسیر کد که باید نگهداری شود.

---

## ۷. UI و متن‌ها

| معیار | عدد |
|---|---|
| کتابخانه‌ی کامپوننت | **دو تا:** `src/components/ui` (button، dialog، modal، table، data-table، select، select-box، drawer، page-header…) و `src/design-system/components` (Button، Dialog، DataGrid، Combobox، PageHeader…). بیشترشان در هر دو تکرار شده‌اند. |
| فایل‌هایی که هر دو را با هم استفاده می‌کنند | ۴۹ |
| فایل‌های صفحه و ماژول با عنصر خام | `<button>` در ۱۹۵، `<input>` در ۱۵۳، `<select>` در ۸۴، `<textarea>` در ۵۲، `<table>` در ۱۰۵ |
| رنگ ثابت (hex یا رنگ Tailwind) | ۵۵ فایل |
| CSS هم‌زمان | `ui-standard.css` و `ui-unified.css` و `components.css` |
| فرمت عدد و پول | ۳۲۰ استفاده‌ی مستقیم از `toLocaleString` و `toFixed(2)` به‌جای یک تابع مشترک |
| متن آذری ثابت | حدود ۱۵۰۰ رشته در TS و TSX خارج از i18n، به‌اضافه‌ی پیام‌های خطای SQL |
| Lookup با ساخت سریع | باید فرم به فرم با چک‌لیست موجود (`checklists/lookup-quick-create-test.md`) تست شود. در این مرحله انجام نشد. |

---

## ۸. ترتیب پیشنهادی اصلاح (ورودی فاز C و D)

1. **🔴 امنیت توابع** (یک PR، SQL روی dev و بعد prod با اجازه‌ی Del).
2. **CI**: workflow روی هر PR برای test، lint و build. اول خطاهای فعلی lint صفر شوند، به‌خصوص rules-of-hooks.
3. **تایپ دیتابیس**: تولید دوباره‌ی `supabase.generated.ts` برای همه‌ی ۱۵۱ جدول، رفع خطاها ماژول به ماژول، و در آخر حذف `ignoreBuildErrors`.
4. **🔴 ادات در دفتر کل**: حساب ادات پرداختنی، جدا کردن ادات در فاکتور فروش و خرید، و سند اصلاحی برای گذشته (اول گزارش اثر روی داده‌ی واقعی، بعد تصمیم).
5. **نگاشت حساب و چارت**: جدول نگاشت، حذف کدهای ثابت از ۳۶ تابع، ادغام حساب‌های تکراری (1000/1100، 4000/4100، 5000/5100، 3000/3100) با تست مقایسه‌ای.
6. **یک طرف حساب**: انتقال کامل به `partners`، و حذف `customer_id` و `supplier_id` از سندها در چند مرحله.
7. **یک منبع حقیقت برای مانده‌ها**: پول از دفتر کل، کالا از حرکت انبار.
8. **حذف کد و جدول مرده**: توابع بی‌استفاده، جدول‌های مرده، مسیرهای تکراری، و فلگ‌های همیشه‌روشن (بعد از تأیید Del برای هر فلگ).
9. **پالی‌وود به کالای ابعادی عمومی.**
10. **UI**: یک کتابخانه (پیشنهاد: `design-system`)، قانون ESLint علیه عنصر خام، مهاجرت صفحه به صفحه، و یک تابع فرمت مشترک.
11. **i18n**: انتقال ۱۵۰۰ رشته، و کد خطا به‌جای متن آذری در SQL.

---

## ۹. تصمیم‌هایی که باید با هم بگیریم

1. **امنیت توابع (بند ۱ بالا):** اصلاح فوری قبل از بقیه‌ی کارها؟ (پیشنهاد من: بله، اول.)
2. **ادات:** آیا Del Groups فاکتور ادات‌دار زیادی دارد؟ برای گذشته سند اصلاحی بزنیم، یا فقط از یک تاریخ به بعد درست ثبت شود؟ (پیشنهاد: اول یک گزارش فقط‌خواندنی از اثرش، بعد تصمیم.)
3. **بررسی داده‌ی واقعی:** برای چک کردن مانده‌ها (دفتر کل در برابر جدول‌ها)، فاکتورهای ارزی و موجودی‌ها، یک **کپی** از دیتابیس production روی پروژه‌ی dev بگذاریم و آن‌جا بررسی کنم؟ یا Del چند query فقط‌خواندنی را خودش در SQL Editor اجرا کند؟
4. **چارت حساب:** همین چارت ۴ رقمی بماند و تمیز شود، یا به چارت ملی آذربایجان (NAS) برویم؟ (برای فروش در آذربایجان، چارت ملی خیلی ارزش دارد.)
5. **فلگ‌ها:** همه‌ی UIهای جدید برای همه‌ی کاربران روشن شوند تا قبل از یکپارچه‌سازی، مدیر و کارمند یک سیستم ببینند؟

بعد از این تصمیم‌ها، پرامپت‌های Claude Code برای قدم‌های ۱ تا ۳ (امنیت، CI، تایپ) را در یک فایل می‌نویسم.
