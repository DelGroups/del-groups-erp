# Currency (MULTI_CURRENCY): test result and go-live steps

Tested on 2026-12-11 on a local throwaway database, through the app in a browser, with `MULTI_CURRENCY=true`
only there. Nothing was run or changed on production.

## Result: it works, no bug that blocks turning it on

One sale from start to finish, customer, product and rates made up:

| Step | Result |
|---|---|
| Rate by hand: 1 USD = 1.70 AZN | saved, offered as the rate in every form |
| New bank account in USD | balance shown in USD, value in AZN next to it |
| Quotation (CRM), 2 x 26.46 | 52.92 USD = 89.96 AZN |
| Quotation won, "Qaimə yarat" | draft sales invoice in USD at 1.70 with the same line |
| Invoice posted with 18% VAT | 62.45 USD = 106.15 AZN |
| Payment of 62.45 USD at 1.75 | 109.29 AZN received, invoice fully paid, 3.14 AZN exchange gain |
| Revaluation at 1.70 | USD bank from 109.29 to 106.17 AZN, 3.12 AZN exchange loss |

Journal entries:

| Entry | Debit | Credit |
|---|---|---|
| Invoice | 211.01 customers 106.15 | 601.01 sales 106.15 |
| Cost of goods | 701.01 40.00 | 205.01 stock 40.00 |
| Payment | 223.01 USD bank 109.29 | 211.01 customers 106.15, 611.02 exchange gain 3.14 |
| Revaluation | 731.03 exchange loss 3.12 | 223.01 USD bank 3.12 |

After the payment the trial balance showed 2,889.96 on both sides. At the end all journal lines together still
balance. (VAT is inside 601.01 because the VAT split in the ledger, `vat_gl_enabled`, is off in the test database;
this is the same for AZN invoices.)

Not tested by hand: purchases, expenses, contracts and transfers in a currency, cancelling a foreign invoice or
payment, EUR/TRY/RUB/IRR, downloading the rates from the Central Bank, the two scheduled jobs.

## Small things seen (none blocks)

1. **VAT from a quotation.** The quotation had no VAT and the draft was saved without it, but opening the draft shows
   18% and posting adds it. The invoice was 62.45 instead of 52.92 USD. Check the VAT line before posting.
2. **Rounding.** The AZN total is rounded per part, so the same rate on both sides can leave a qəpik or two as an
   exchange difference (0.02 AZN here).
3. The sales invoice page and list show the total in AZN only; the currency is shown, the USD total is not.
4. Labels that still say AZN on a USD document: the invoice's "Yekun endirim (AZN / %)", and the account form's
   opening balance.
5. The payment tab of an invoice also lists the empty 0.00 payment line (not specific to currencies).
6. On Kassa və Bank the AZN value of a foreign account uses the latest rate, while the ledger keeps the rate of the
   payment until a revaluation. The two differ in between; that is expected.

## Steps to turn it on in production

There is no "admins only" setting: step 4 turns it on for every user at once.

### 1. Check that the SQL is there (read only)

In the Supabase SQL editor of the production project:

```sql
select
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='accounts'     and column_name='currency_code')  as cur1_accounts,
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='accounts'     and column_name='balance_fc')     as cur2_payments,
  to_regclass('public.currency_revaluations') is not null                                                                                       as cur3_revaluation,
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='sales'        and column_name='total_fc')       as cur4_documents,
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='transactions' and column_name='settled_amount') as cur5_ledger,
  exists (select 1 from information_schema.columns where table_schema='public' and table_name='expenses'     and column_name='total_fc')       as cur6_other_documents,
  (select count(*) from public.gl_account_roles where role_key in ('fx_gain','fx_loss'))                                                           as fx_roles;
```

The first six must be `true` and `fx_roles` must be 2. If one is `false`, run its file (and nothing else), in this
order, then check again:

1. `20261231170000_currency_accounts.sql`
2. `20261231180000_currency_payments.sql`
3. `20261231190000_currency_revaluation.sql`
4. `20261231200000_currency_documents.sql`
5. `20261231210000_currency_partner_ledger.sql`
6. `20261231220000_currency_other_documents.sql`

### 2. Take a database backup

### 3. Make one secret

A long random text (at least 16 characters, 40 or more is better). It is used twice, under the same name, in steps 4
and 5. Never put it in a chat or in the repository.

### 4. Server: `.env.production` of the ERP

Add two names:

| Name | Value |
|---|---|
| `MULTI_CURRENCY` | `true` |
| `CURRENCY_CRON_SECRET` | the secret of step 3 |

Then, in the ERP folder on the server:

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml up -d
```

### 5. GitHub: Settings, Secrets and variables, Actions

| Kind | Name | Value |
|---|---|---|
| Secret | `CURRENCY_CRON_SECRET` | the same secret |
| Variable | `ERP_BASE_URL` | the ERP's address (other jobs use it, so it may be there already) |
| Variable | `CURRENCY_RATES_ENABLED` | `true`: rates every day at 10:00 Baku |
| Variable | `CURRENCY_REVALUATION_ENABLED` | leave it out at first; `true` later: revaluation on the 2nd of every month |

Then run the `currency-rates` workflow once from the Actions tab. It must end green.

### 6. In the ERP

1. Tənzimləmələr, Valyuta məzənnələri: USD, EUR, TRY and RUB must have today's rate. The rial is written by hand only.
2. Kassa və Bank: create the foreign accounts. The currency of an account cannot change after its first movement.
3. One small real sale in USD: check the AZN total, the payment preview and Tərəddüd-Qalıq (OCB).
4. After the first month end, run "Yenidən qiymətləndir" by hand, look at it, then turn on
   `CURRENCY_REVALUATION_ENABLED`.

### Turning it off

Set `MULTI_CURRENCY=false`, run the command of step 4 again, and remove the two GitHub variables. Posted documents and
balances stay as they are, but a foreign account cannot be used until it is on again. So turn it off before real
foreign documents exist, not after.
