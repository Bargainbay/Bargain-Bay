// The money side of the daily / weekend / weekly reports: what was SOLD, how it was PAID (cash / e-transfer / card),
// what has come in and what is still pending. Read from invoices + invoice_payments, the same tables the books use.
//
//   Sold      invoices dated in the period, not void, not an RS client invoice (those are counted by dispatch). Pre-tax and with HST.
//   Received  payments whose paid_at falls in the period, by method. A payment can belong to an earlier sale (a balance paid on delivery).
//   Pending   what is still owing on the invoices dated in the period (total less refunds less everything paid so far).
//   Card      a card payment is "received" the day it is taken, but the processor deposits it in the bank a day or two later, so
//             the bank figure lags it. It is reported as its own line for that reason.
import { query, hasDb } from './db';
import { round2 } from './constants';

const TZ = "AT TIME ZONE 'America/Toronto'";
const n = (v) => Number(v || 0);

/** Which bucket a payment method belongs to. Pure. */
export function methodBucket(method) {
  const m = String(method || '').toLowerCase();
  if (/store credit/.test(m)) return 'credit';
  if (/cash/.test(m)) return 'cash';
  if (/e-?\s?transfer|interac|etransfer/.test(m)) return 'etransfer';
  if (/card|stripe|visa|master|debit|credit|clover|moneris|tap/.test(m)) return 'card';
  return 'other';
}

export const BUCKETS = [['cash', 'Cash'], ['etransfer', 'E-transfer'], ['card', 'Card'], ['other', 'Cheque / other'], ['credit', 'Store credit used']];

/** Fold payment rows [{method, amount}] into bucket totals. Pure. */
export function foldPayments(rows) {
  const out = { cash: 0, etransfer: 0, card: 0, other: 0, credit: 0 };
  for (const r of rows) out[methodBucket(r.method)] = round2(out[methodBucket(r.method)] + n(r.amount));
  out.money = round2(out.cash + out.etransfer + out.card + out.other); // real money in, store credit left out
  return out;
}

export async function salesMoney({ from, to }) {
  const empty = { sold: { count: 0, preTax: 0, withTax: 0 }, received: foldPayments([]), pending: { amount: 0, count: 0 } };
  if (!hasDb()) return empty;
  try {
    const NOT_CLIENT = `COALESCE(i.brand,'bargain_bay') <> 'rs_solutions'`;
    const [sold, pays, pend] = await Promise.all([
      query(`SELECT COUNT(*)::int AS c, COALESCE(SUM(i.subtotal),0) AS pre, COALESCE(SUM(i.total),0) AS tot
               FROM invoices i WHERE i.status <> 'void' AND ${NOT_CLIENT} AND (i.created_at ${TZ})::date BETWEEN $1::date AND $2::date`, [from, to]),
      query(`SELECT p.method, SUM(p.amount) AS amount
               FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
              WHERE i.status <> 'void' AND ${NOT_CLIENT} AND (p.paid_at ${TZ})::date BETWEEN $1::date AND $2::date GROUP BY p.method`, [from, to]),
      query(`SELECT COUNT(*)::int AS c, COALESCE(SUM(owing),0) AS owing FROM (
               SELECT GREATEST(0, i.total - COALESCE(i.refund_total,0)
                        - COALESCE((SELECT SUM(amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0)) AS owing
                 FROM invoices i WHERE i.status IN ('open','partial') AND ${NOT_CLIENT}
                  AND (i.created_at ${TZ})::date BETWEEN $1::date AND $2::date) x WHERE owing > 0.004`, [from, to])
    ]);
    const s = sold.rows[0] || {};
    return {
      sold: { count: s.c || 0, preTax: round2(n(s.pre)), withTax: round2(n(s.tot)) },
      received: foldPayments(pays.rows),
      pending: { amount: round2(n(pend.rows[0]?.owing)), count: pend.rows[0]?.c || 0 }
    };
  } catch (e) {
    console.error('salesMoney failed', e?.message || e);
    return { ...empty, error: true };
  }
}
