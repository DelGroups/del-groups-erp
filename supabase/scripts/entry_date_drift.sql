-- FIX-2: read-only. Run it before and after 20261217100000_entry_date_integrity.sql; it changes nothing.
--
-- Until FIX-2, a journal posted between 00:00 and 04:00 Baku time took the UTC date (the day before). FIX-2 fixes
-- new postings only. This shows, by month, the journal entries whose entry_date is not the date of their document,
-- so Del can decide what to do about the old ones:
--   entries          journal entries of the month (by entry_date)
--   doc_date_differs entry_date is not the document's own date (sales / purchases / expenses / cash rows)
--   night_utc_date   entry_date is the UTC date of a posting made 00:00-04:00 Baku (the bug's pattern)
--   report_moves     the GL reports (journal_entry_date) put the entry in another day after FIX-2: they now
--                    use entry_date instead of the UTC date of journal_entries.date
-- Only *_differs rows in a CLOSED month need a decision; an open month can be corrected with the normal storno.
WITH doc AS (
  SELECT je.id,
         je.entry_date,
         je.date,
         CASE
           WHEN je.source_type IN ('invoice', 'sale', 'sale_cogs') THEN (SELECT s.doc_date FROM public.sales s WHERE s.id = je.source_id)
           WHEN je.source_type IN ('bill', 'purchase') THEN (SELECT p.doc_date FROM public.purchases p WHERE p.id = je.source_id)
           WHEN je.source_type = 'expense' THEN (SELECT e.expense_date FROM public.expenses e WHERE e.id = je.source_id)
           WHEN je.source_type = 'cash_transaction' THEN (SELECT (t.transaction_date AT TIME ZONE 'Asia/Baku')::date FROM public.transactions t WHERE t.id = je.source_id)
         END AS doc_date
  FROM public.journal_entries je
)
SELECT date_trunc('month', d.entry_date)::date AS month,
       public.is_accounting_period_closed(date_trunc('month', d.entry_date)::date) AS closed,
       count(*) AS entries,
       count(*) FILTER (WHERE d.doc_date IS NOT NULL AND d.doc_date <> d.entry_date) AS doc_date_differs,
       count(*) FILTER (
         WHERE d.date IS NOT NULL
           AND (d.date AT TIME ZONE 'Asia/Baku')::time < time '04:00'
           AND d.entry_date = (d.date AT TIME ZONE 'UTC')::date
           AND d.entry_date <> (d.date AT TIME ZONE 'Asia/Baku')::date
       ) AS night_utc_date,
       count(*) FILTER (WHERE d.date IS NOT NULL AND d.entry_date <> (d.date AT TIME ZONE 'UTC')::date) AS report_moves
FROM doc d
GROUP BY 1, 2
HAVING count(*) FILTER (WHERE d.doc_date IS NOT NULL AND d.doc_date <> d.entry_date) > 0
    OR count(*) FILTER (WHERE d.date IS NOT NULL AND d.entry_date <> (d.date AT TIME ZONE 'UTC')::date) > 0
    OR count(*) FILTER (
         WHERE d.date IS NOT NULL
           AND (d.date AT TIME ZONE 'Asia/Baku')::time < time '04:00'
           AND d.entry_date = (d.date AT TIME ZONE 'UTC')::date
           AND d.entry_date <> (d.date AT TIME ZONE 'Asia/Baku')::date
       ) > 0
ORDER BY 1;
