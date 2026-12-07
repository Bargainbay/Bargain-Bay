// Is the bank reconciled? One screen that answers it, by month and by supplier.
//
// A bank line is RECONCILED when it is tied to the thing it was for:
//   money in   an e-transfer deposit matched to an order, an invoice, or a payment already recorded (bank_deposits)
//   money out  a sent transfer / card line that a person has sorted into a category (expenses, reviewed)
//   suppliers  what we were invoiced vs what the bank shows we paid them, per supplier
// Nothing here changes any record; it only counts what is still unmatched so "reconciled" means ZERO, not "looks fine".
import { hasDb, query } from './db';
import { getLedgerStart } from './finance';
import { consignmentOwed } from './consignment';

const c2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export async function bankReconciliation({ from } = {}) {
  if (!hasDb()) return null;
  const start = from || (await getLedgerStart().catch(() => '2026-08-01')) || '2026-08-01';
  const safe = async (sql, p = []) => { try { return (await query(sql, p)).rows; } catch { return null; } };

  const deposits = await safe(
    `SELECT to_char(received_on,'YYYY-MM') AS m, status, count(*)::int AS n, COALESCE(SUM(amount_cents),0)::numeric / 100 AS amt
       FROM bank_deposits WHERE received_on >= $1::date GROUP BY 1,2`, [start]);
  const otherIn = await safe(
    `SELECT to_char(activity_date,'YYYY-MM') AS m, count(*)::int AS n, COALESCE(SUM(amount),0) AS amt
       FROM bank_activity WHERE amount > 0 AND pending = false AND activity_date >= $1::date GROUP BY 1`, [start]);
  const unsortedOut = await safe(
    `SELECT to_char(activity_date,'YYYY-MM') AS m, count(*)::int AS n, COALESCE(SUM(-amount),0) AS amt
       FROM bank_activity WHERE amount < 0 AND pending = false AND activity_date >= $1::date GROUP BY 1`, [start]);
  const sortedOut = await safe(
    `SELECT to_char(incurred_on,'YYYY-MM') AS m,
            count(*) FILTER (WHERE reviewed_at IS NOT NULL)::int AS done_n,
            COALESCE(SUM(amount + COALESCE(tax,0)) FILTER (WHERE reviewed_at IS NOT NULL), 0) AS done_amt,
            count(*) FILTER (WHERE reviewed_at IS NULL)::int AS guess_n,
            COALESCE(SUM(amount + COALESCE(tax,0)) FILTER (WHERE reviewed_at IS NULL), 0) AS guess_amt
       FROM expenses WHERE source = 'plaid' AND incurred_on >= $1::date GROUP BY 1`, [start]);

  const months = new Set();
  [deposits, otherIn, unsortedOut, sortedOut].forEach((rs) => (rs || []).forEach((r) => months.add(r.m)));
  const rows = [...months].sort().reverse().map((m) => {
    const dep = (st) => (deposits || []).find((r) => r.m === m && r.status === st) || { n: 0, amt: 0 };
    const oi = (otherIn || []).find((r) => r.m === m) || { n: 0, amt: 0 };
    const uo = (unsortedOut || []).find((r) => r.m === m) || { n: 0, amt: 0 };
    const so = (sortedOut || []).find((r) => r.m === m) || { done_n: 0, done_amt: 0, guess_n: 0, guess_amt: 0 };
    return {
      month: m,
      inMatched: { n: dep('matched').n, amt: c2(dep('matched').amt) },
      inSetAside: { n: dep('ignored').n, amt: c2(dep('ignored').amt) },
      inUnmatched: { n: dep('new').n, amt: c2(dep('new').amt) },
      otherIn: { n: oi.n, amt: c2(oi.amt) },
      outSorted: { n: so.done_n, amt: c2(so.done_amt) },
      outGuessed: { n: so.guess_n, amt: c2(so.guess_amt) },
      outUnsorted: { n: uo.n, amt: c2(uo.amt) }
    };
  });
  const open = rows.reduce((a, r) => a + r.inUnmatched.n + r.outUnsorted.n + r.outGuessed.n, 0);
  const openAmt = c2(rows.reduce((a, r) => a + r.inUnmatched.amt + r.outUnsorted.amt + r.outGuessed.amt, 0));

  // Suppliers: invoiced vs paid, per supplier, from the same start date.
  const inv = await safe(
    `SELECT vendor, count(*)::int AS n, COALESCE(SUM(total),0) AS total,
            COALESCE(SUM(total) FILTER (WHERE paid_at IS NULL),0) AS unpaid, count(*) FILTER (WHERE paid_at IS NULL)::int AS unpaid_n
       FROM purchase_invoices WHERE invoice_date >= $1::date GROUP BY 1`, [start]);
  const pays = await safe(
    `SELECT category, count(*)::int AS n, COALESCE(SUM(amount + COALESCE(tax,0)),0) AS amt
       FROM expenses WHERE source = 'plaid' AND incurred_on >= $1::date AND category ~* '^\\s*supplier payment' GROUP BY 1`, [start]);
  const owed = await consignmentOwed().catch(() => []);
  const paidBy = new Map();
  for (const p of pays || []) {
    const name = String(p.category).replace(/^\s*supplier payment[\s-]*/i, '').trim() || 'Other / not named';
    const k = key(name);
    const cur = paidBy.get(k) || { name, n: 0, amt: 0 };
    cur.n += p.n; cur.amt = c2(cur.amt + Number(p.amt));
    paidBy.set(k, cur);
  }
  const suppliers = (inv || []).map((r) => {
    const k = key(r.vendor); const pd = paidBy.get(k) || { n: 0, amt: 0 };
    return { vendor: r.vendor || '(no name)', invoices: r.n, invoiced: c2(r.total), unpaidMarked: c2(r.unpaid), unpaidCount: r.unpaid_n,
      bankPaid: c2(pd.amt), bankPayments: pd.n, gap: c2(Number(r.total) - pd.amt) };
  }).sort((a, b) => b.invoiced - a.invoiced);
  const cons = new Map();
  for (const u of owed) {
    const k = key(u.vendor) || 'unnamed';
    const cur = cons.get(k) || { vendor: u.vendor || '(no vendor)', units: 0, owed: 0 };
    cur.units += 1; cur.owed = c2(cur.owed + u.cost);
    cons.set(k, cur);
  }
  const consignment = [...cons.entries()].map(([k, v]) => ({ ...v, bankPaid: c2((paidBy.get(k) || { amt: 0 }).amt), bankPayments: (paidBy.get(k) || { n: 0 }).n }))
    .sort((a, b) => b.owed - a.owed);
  const unnamedSupplierPaid = paidBy.get(key('Other / not named')) || paidBy.get(key('Other')) || null;
  return { start, rows, open, openAmt, suppliers, consignment, unnamedSupplierPaid };
}
