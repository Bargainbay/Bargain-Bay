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

/** Fraction of the period's sales that has been paid (0..1). No sales means nothing is outstanding. Pure. */
export function collectedShare(got, worth) {
  const w = n(worth);
  return w > 0 ? Math.min(1, Math.max(0, n(got) / w)) : 1;
}

/** Gross and net on the whole sales, and on the part of them actually received. Pure.
 *  Received basis: gross is scaled by the share of the period's sales that has been paid; the real costs (wages, delivery, overhead)
 *  are not scaled, because they are owed whether or not the customer has paid yet. */
export function profitViews({ gross, cost, share }) {
  const g = round2(gross), s = Math.min(1, Math.max(0, share));
  const gr = round2(g * s);
  return { whole: { gross: g, net: round2(g - cost) }, received: { gross: gr, net: round2(gr - cost) }, share: s };
}

export async function salesMoney({ from, to }) {
  const empty = { sold: { count: 0, preTax: 0, withTax: 0 }, received: foldPayments([]), pending: { amount: 0, count: 0 }, collectedShare: 1 };
  if (!hasDb()) return empty;
  try {
    const NOT_CLIENT = `COALESCE(i.brand,'bargain_bay') <> 'rs_solutions'`;
    const [sold, pays, pend, coll] = await Promise.all([
      query(`SELECT COUNT(*)::int AS c, COALESCE(SUM(i.subtotal),0) AS pre, COALESCE(SUM(i.total),0) AS tot
               FROM invoices i WHERE i.status <> 'void' AND ${NOT_CLIENT} AND (i.created_at ${TZ})::date BETWEEN $1::date AND $2::date`, [from, to]),
      query(`SELECT p.method, SUM(p.amount) AS amount
               FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
              WHERE i.status <> 'void' AND ${NOT_CLIENT} AND (p.paid_at ${TZ})::date BETWEEN $1::date AND $2::date GROUP BY p.method`, [from, to]),
      query(`SELECT COUNT(*)::int AS c, COALESCE(SUM(owing),0) AS owing FROM (
               SELECT GREATEST(0, i.total - COALESCE(i.refund_total,0)
                        - COALESCE((SELECT SUM(amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0)) AS owing
                 FROM invoices i WHERE i.status IN ('open','partial') AND ${NOT_CLIENT}
                  AND (i.created_at ${TZ})::date BETWEEN $1::date AND $2::date) x WHERE owing > 0.004`, [from, to]),
      // Of what these sales are worth (after refunds), how much has actually been paid so far.
      query(`SELECT COALESCE(SUM(LEAST(w, paid)),0) AS got, COALESCE(SUM(w),0) AS worth FROM (
               SELECT GREATEST(0, i.total - COALESCE(i.refund_total,0)) AS w,
                      COALESCE((SELECT SUM(amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0) AS paid
                 FROM invoices i WHERE i.status <> 'void' AND ${NOT_CLIENT}
                  AND (i.created_at ${TZ})::date BETWEEN $1::date AND $2::date) x`, [from, to])
    ]);
    const s = sold.rows[0] || {};
    return {
      sold: { count: s.c || 0, preTax: round2(n(s.pre)), withTax: round2(n(s.tot)) },
      received: foldPayments(pays.rows),
      pending: { amount: round2(n(pend.rows[0]?.owing)), count: pend.rows[0]?.c || 0 },
      collectedShare: collectedShare(coll.rows[0]?.got, coll.rows[0]?.worth)
    };
  } catch (e) {
    console.error('salesMoney failed', e?.message || e);
    return { ...empty, error: true };
  }
}
