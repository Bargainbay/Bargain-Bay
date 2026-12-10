// The end-of-day sales picture: what was INVOICED today, and what was PAID today.
//
// Two different questions, and a sale can be in both (raised and settled the
// same afternoon) or only one (a deposit sale raised today, balance on delivery
// next week):
//
//   CREATED  every invoice dated today that is not void
//   PAID     every invoice that became fully paid today
//
// Figures are PRE-TAX (invoice_items.amount is always pre-tax; the HST is the
// CRA's money) with the HST-inclusive total shown beside them, because that is
// the number printed on the invoice. Cost is the cost of the UNIT lines only: a
// delivery or install line has no cost of goods. Net revenue = pre-tax sales
// minus that cost, i.e. what the sale made before overhead.
//
// A unit line with no cost on file is counted as ZERO cost and reported, so net
// revenue is never flattered silently.
//
// Dated in Toronto time. Cash received today (deposits included) is reported
// separately because it is not the same number as "invoices paid".
import { query, hasDb } from './db';
import { round2, torontoToday } from './constants';
import { consignedSkus, preTaxCostSql } from './consignment';
import { repKey } from './rep-match';

const TZ = "AT TIME ZONE 'America/Toronto'";
const n = (v) => Number(v || 0);
// The phone agent raises orders on the owners' authority.
const SARAH = 'sarah@bargainbay.ca';

const ROWS = (where, param) => `
  SELECT i.id, i.number, COALESCE(NULLIF(i.name,''), i.email) AS customer, i.status,
         COALESCE(i.channel,'manual') AS channel, i.brand, i.created_by, i.created_by_name, i.subtotal, i.hst, i.total,
         COALESCE(SUM(${preTaxCostSql('ii.sku', 'COALESCE(ii.cost, p.cost)', param)}) FILTER (WHERE COALESCE(ii.kind,'unit') = 'unit'), 0) AS cost,
         COALESCE(SUM(ii.amount) FILTER (WHERE COALESCE(ii.kind,'unit') = 'unit' AND COALESCE(ii.cost, p.cost) IS NOT NULL), 0) AS costed_sales,
         COALESCE(SUM(ii.amount) FILTER (WHERE COALESCE(ii.kind,'unit') = 'unit' AND COALESCE(ii.cost, p.cost) IS NULL), 0) AS unknown_sales,
         COALESCE(SUM(ii.amount) FILTER (WHERE ii.kind = 'service'), 0) AS service_sales,
         COALESCE(SUM(ii.amount) FILTER (WHERE ii.kind IN ('discount','trade_in')), 0) AS credits,
         COUNT(*) FILTER (WHERE COALESCE(ii.kind,'unit') = 'unit' AND COALESCE(ii.cost, p.cost) IS NULL)::int AS missing
    FROM invoices i
    LEFT JOIN invoice_items ii ON ii.invoice_id = i.id
    LEFT JOIN products p ON p.sku = ii.sku
   WHERE ${where}
   GROUP BY i.id
   ORDER BY i.id`;

const shape = (r) => {
  const sales = round2(n(r.subtotal)), cost = round2(n(r.cost));
  const unknownSales = round2(n(r.unknown_sales)), serviceSales = round2(n(r.service_sales));
  // PRODUCT PROFIT -- the SAME rule as the daily P&L below it: units with a known
  // cost (price less cost), plus discounts and trade-ins. A unit with no cost is
  // not profit and not loss, it is unknown, and is shown on its own line; services
  // (delivery, install) are income of the delivery side, not of the product.
  const profit = round2(n(r.costed_sales) - cost + n(r.credits));
  return {
    id: r.id, number: r.number, customer: r.customer, status: r.status, channel: r.channel,
    brand: r.brand || 'bargain_bay', by: String(r.created_by || '').toLowerCase(), byName: r.created_by_name || '',
    sales, hst: round2(n(r.hst)), total: round2(n(r.total)), cost, net: round2(sales - cost),
    unknownSales, serviceSales, profit, missing: r.missing
  };
};

const totalsOf = (rows) => {
  const sum = (k) => round2(rows.reduce((a, r) => a + r[k], 0));
  return { count: rows.length, sales: sum('sales'), withTax: sum('total'), cost: sum('cost'), net: sum('net'),
    unknownSales: sum('unknownSales'), serviceSales: sum('serviceSales'), profit: sum('profit'),
    missingCost: rows.reduce((a, r) => a + r.missing, 0) };
};

export async function daySales(date) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : torontoToday();
  const empty = { day, created: { rows: [], ...totalsOf([]) }, paid: { rows: [], ...totalsOf([]) }, cashReceived: 0, cashPayments: 0 };
  if (!hasDb()) return empty;
  const consigned = [...(await consignedSkus())];
  const [created, paid, cash] = await Promise.all([
    query(ROWS(`(i.created_at ${TZ})::date = $1::date AND i.status <> 'void'`, '$2'), [day, consigned]),
    query(ROWS(`i.status = 'paid' AND (i.paid_at ${TZ})::date = $1::date`, '$2'), [day, consigned]),
    query(`SELECT COALESCE(SUM(p.amount),0) AS amt, COUNT(*)::int AS c
             FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
            WHERE i.status <> 'void' AND (p.paid_at ${TZ})::date = $1::date`, [day])
  ]);
  const c = created.rows.map(shape), p = paid.rows.map(shape);
  return {
    day,
    created: { rows: c, ...totalsOf(c) },
    paid: { rows: p, ...totalsOf(p) },
    cashReceived: round2(n(cash.rows[0]?.amt)), cashPayments: cash.rows[0]?.c || 0
  };
}

// WHO RAISED IT: the sales team against us (RS Solutions, i.e. the owners).
// Grouped on who raised the invoice. Website orders nobody raised, and delivery
// billing to client companies, get their own lines so the parts always add up to
// the totals above them. `isOwner(email)` is passed in by the page.
export function splitByWho(ds, isOwner = () => false) {
  const people = new Map();
  const who = (r) => {
    if (r.brand === 'rs_solutions') return { key: 'client', name: 'Delivery billing to client companies', side: 'other' };
    if (!r.by && !r.byName) return { key: 'none', name: r.channel === 'web' ? 'Website orders' : 'No name recorded', side: 'other' };
    if (repKey(r.byName) === 'rs solutions' || (r.by && isOwner(r.by)) || r.by === SARAH) return { key: 'us', name: 'RS Solutions', side: 'us' };
    return { key: r.by || repKey(r.byName), name: r.byName || r.by.split('@')[0], email: r.by, side: 'team' };
  };
  const add = (r, col) => {
    const w = who(r);
    const p = people.get(w.key) || { ...w, createdCount: 0, created: 0, createdWithTax: 0, paidCount: 0, paid: 0, paidWithTax: 0 };
    p[`${col}Count`] += 1;
    p[col] = round2(p[col] + r.sales);
    p[`${col}WithTax`] = round2(p[`${col}WithTax`] + r.total);
    people.set(w.key, p);
  };
  ds.created.rows.forEach((r) => add(r, 'created'));
  ds.paid.rows.forEach((r) => add(r, 'paid'));
  const all = [...people.values()].sort((a, b) => b.created - a.created || b.paid - a.paid);
  const total = (rows) => ['createdCount', 'created', 'createdWithTax', 'paidCount', 'paid', 'paidWithTax']
    .reduce((t, k) => ({ ...t, [k]: round2(rows.reduce((a, r) => a + r[k], 0)) }), {});
  const side = (s) => all.filter((p) => p.side === s);
  return { team: side('team'), teamTotal: total(side('team')), us: side('us'), usTotal: total(side('us')), other: side('other'), total: total(all) };
}
