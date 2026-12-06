-- A web order confirmed from the orders board or the bank-deposit match flipped its invoice to paid and
-- recorded NO payment, so the general ledger never saw the bank receipt and the receivable never cleared.
-- Book the missing balance on every paid web invoice, dated to when it was marked paid. Idempotent: it only
-- ever inserts the shortfall, so a second run adds nothing.
INSERT INTO invoice_payments (invoice_id, amount, method, note, paid_at)
SELECT i.id,
       round((i.total - COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0))::numeric, 2),
       COALESCE(NULLIF(i.payment_method, ''), 'E-transfer'),
       'Web order confirmed paid (backfilled 2026-12-05)',
       COALESCE(i.paid_at, i.created_at)
  FROM invoices i
 WHERE i.channel = 'web' AND i.status = 'paid'
   AND i.total - COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0) > 0.005;
