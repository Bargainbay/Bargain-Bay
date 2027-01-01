// Owner CRM / sales-tracker dashboard data — all derived from Postgres
// (orders, order_items, users). Read-only; safe no-op without a database.
import { query, hasDb } from './db';
import { marketplaceRevenueBetween } from './marketplace-revenue';
import { round2, HST_RATE, LEAD_SOURCES, leadSourceLabel } from './constants';
import { loadUnits } from './inventory';
import { repKey, isOwnLead, leadOwner, standing } from './rep-match';
import { quotasFor, firstOfMonth } from './quotas';
import { listReps, ensureRepColumns } from './reps';
import { flatReps, flatKeyFor } from './flat-plan';
import { repCommission, REP_COMMISSION_PCT, REP_COMMISSION_THRESHOLD } from './commission-rules';
import { consignedSkus, preTaxCostSql } from './consignment';
import { notMoneyOnlySql } from './supplier-payments';
import { isRent } from './rent-spread';
import { costBook, incomeBook, notOperatingCost } from './profit';
import { profitNotes } from './profit-notes';
import { profitSteps, dividendCheck } from './monthly-pnl-math';
import { ensureBankActivitySchema } from './bank-activity';

// Orders that count as a real sale on the dashboards.
//
// Two kinds qualify:
//   * a settled order — confirmed / ready / out_for_delivery / delivered; and
//   * an order raised by a LIVE invoice that hasn't been settled yet.
//
// The second is what makes a deposit sale count. An invoice raises its
// fulfilment order the moment it's written, dated to the invoice, and parks it
// in 'pending_payment' until the money is in. Without this clause a unit sold on
// a deposit today with the balance due on delivery would be invisible on the
// dashboard for however long that took, and would then land on the wrong day.
// Cancelling, voiding or refunding the invoice cancels that order, so the money
// drops back out on its own.
//
// Scoped deliberately to invoice-bridged orders: a plain pending_payment row is
// an unfinished web checkout, which is NOT a sale until it settles. And scoped to
// this file — lib/finance-report.js keeps its own cash-basis SALE so the books
// still report money actually collected.
export const SALE = (t = 'orders') => `(
  ${t}.status IN ('confirmed','ready','out_for_delivery','delivered')
  OR (${t}.status = 'pending_payment'
      AND EXISTS (SELECT 1 FROM invoices bi
                   WHERE bi.order_id = ${t}.id AND bi.status IN ('open','partial')))
)`;

// Headline KPIs + chart series + leaderboards for the dashboard home.
export async function dashboardData() {
  if (!hasDb()) return null;

  const kpi = (await query(`
    SELECT
      (SELECT COALESCE(SUM(total - COALESCE(vendor_subtotal,0) - COALESCE(vendor_hst,0)),0) FROM orders WHERE ${SALE('orders')})                                   AS revenue,
      (SELECT COUNT(*)              FROM orders WHERE ${SALE('orders')})                                     AS orders,
      -- Appliances only. Services, discounts and trade-in credits are lines on
      -- an order, not units that left the building. Legacy rows have no kind
      -- and stay counted, so history doesn't move under anyone.
      (SELECT COUNT(*) FROM order_items oi JOIN orders o ON o.id=oi.order_id
        WHERE ${SALE('o')} AND oi.vendor_id IS NULL AND COALESCE(oi.kind,'unit') = 'unit')                                    AS units_sold,
      (SELECT COUNT(*) FROM users)                                                                          AS customers,
      (SELECT COUNT(*) FROM users WHERE role='member' AND member_status='approved')                         AS members,
      (SELECT COUNT(*) FROM users WHERE member_status='pending')                                            AS pending_members,
      (SELECT COUNT(*) FROM orders WHERE status='pending_payment')                                          AS pending_orders
  `)).rows[0] || {};

  const revenue = Number(kpi.revenue || 0);
  const orders = Number(kpi.orders || 0);

  const revRows = (await query(`
    SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
           COALESCE(SUM(total - COALESCE(vendor_subtotal,0) - COALESCE(vendor_hst,0)),0) AS revenue, COUNT(*) AS orders
      FROM orders WHERE ${SALE('orders')}
     GROUP BY 1 ORDER BY 1 DESC LIMIT 12
  `)).rows;
  const revenueByMonth = revRows
    .map((r) => ({ month: r.month, revenue: Number(r.revenue), orders: Number(r.orders) }))
    .reverse();

  const topRows = (await query(`
    SELECT COALESCE(NULLIF(name,''), email) AS name, lower(email) AS email,
           COUNT(*) AS orders, COALESCE(SUM(total - COALESCE(vendor_subtotal,0) - COALESCE(vendor_hst,0)),0) AS spent
      FROM orders WHERE ${SALE('orders')}
     GROUP BY COALESCE(NULLIF(name,''), email), lower(email)
     ORDER BY spent DESC LIMIT 8
  `)).rows;
  const topCustomers = topRows.map((r) => ({ name: r.name, email: r.email, orders: Number(r.orders), spent: Number(r.spent) }));

  const statusBreakdown = (await query(
    `SELECT status, COUNT(*) AS c, COALESCE(SUM(total),0) AS total FROM orders GROUP BY status ORDER BY c DESC`
  )).rows.map((r) => ({ status: r.status, count: Number(r.c), total: Number(r.total) }));

  const recentOrders = (await query(`
    SELECT order_number, name, email, total, status, created_at
      FROM orders ORDER BY created_at DESC LIMIT 10
  `)).rows.map((r) => ({
    orderNumber: r.order_number, name: r.name, email: r.email,
    total: Number(r.total), status: r.status, createdAt: r.created_at ? r.created_at.toISOString() : null
  }));

  return {
    kpis: {
      revenue, orders, unitsSold: Number(kpi.units_sold || 0),
      avgOrder: orders ? revenue / orders : 0,
      customers: Number(kpi.customers || 0), members: Number(kpi.members || 0),
      pendingMembers: Number(kpi.pending_members || 0), pendingOrders: Number(kpi.pending_orders || 0)
    },
    revenueByMonth, topCustomers, statusBreakdown, recentOrders
  };
}

// Inventory financials from live inventory (in-stock units). `cost` is the
// tracker's Total Cost; populated by the inventory sync.
export async function inventoryFinancials() {
  const units = (await loadUnits()).filter((u) => u && u.id);
  let cost = 0, suggested = 0, retail = 0, withCost = 0;
  const cats = new Map();
  for (const u of units) {
    const c = Number(u.cost) || 0;
    const p = Number(u.price) || 0;
    const r = Number(u.compareAt) || 0;
    cost += c; suggested += p; retail += r;
    if (c > 0) withCost++;
    const key = u.category || 'Other';
    const b = cats.get(key) || { category: key, units: 0, cost: 0, suggested: 0 };
    b.units++; b.cost += c; b.suggested += p;
    cats.set(key, b);
  }
  const potentialProfit = suggested - cost;
  return {
    units: units.length,
    unitsWithCost: withCost,
    inventoryCost: cost,
    suggestedValue: suggested,
    retailValue: retail,
    potentialProfit,
    marginPct: suggested > 0 ? (potentialProfit / suggested) * 100 : 0,
    byCategory: [...cats.values()]
      .map((b) => ({ ...b, profit: b.suggested - b.cost, margin: b.suggested > 0 ? ((b.suggested - b.cost) / b.suggested) * 100 : 0 }))
      .sort((a, b) => b.profit - a.profit)
  };
}

// ── Revenue dashboard (period-aware) ────────────────────────────────────────
// Everything keyed to a selected time window with a comparison against the
// previous comparable period. All bucketing is in America/Toronto local time so
// a late-evening sale lands on the right day. `period` comes from a fixed
// allowlist (never user free-text), so the SQL window expressions below are safe
// to template.
export const DASH_PERIODS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'This week' },
  { key: 'last_week', label: 'Last week' },
  { key: 'month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'year', label: 'This year' },
  { key: 'all', label: 'All time' }
];
const TZ = "AT TIME ZONE 'America/Toronto'";
const NOW = `(now() ${TZ})`;
const LT = (col) => `(${col} ${TZ})`; // local-time expression for a timestamp col

// SQL window expressions for the current + previous comparable period, plus the
// chart bucket unit/label format. `prev` is null for "all time".
function dashWindow(period) {
  switch (period) {
    case 'today': return {
      cur: [`date_trunc('day',${NOW})`, `date_trunc('day',${NOW}) + interval '1 day'`],
      prev: [`date_trunc('day',${NOW}) - interval '1 day'`, `date_trunc('day',${NOW})`],
      unit: 'hour', fmt: 'HH24:00', prevLabel: 'yesterday' };
    case 'yesterday': return {
      cur: [`date_trunc('day',${NOW}) - interval '1 day'`, `date_trunc('day',${NOW})`],
      prev: [`date_trunc('day',${NOW}) - interval '2 days'`, `date_trunc('day',${NOW}) - interval '1 day'`],
      unit: 'hour', fmt: 'HH24:00', prevLabel: 'the day before' };
    // Calendar weeks, Monday-based (date_trunc('week') is ISO Monday) — the same
    // week the payroll runs on, so labor and the P&L line up.
    case 'week': return {
      cur: [`date_trunc('week',${NOW})`, `date_trunc('week',${NOW}) + interval '7 days'`],
      prev: [`date_trunc('week',${NOW}) - interval '7 days'`, `date_trunc('week',${NOW})`],
      unit: 'day', fmt: 'Dy DD', prevLabel: 'last week' };
    case 'last_week': return {
      cur: [`date_trunc('week',${NOW}) - interval '7 days'`, `date_trunc('week',${NOW})`],
      prev: [`date_trunc('week',${NOW}) - interval '14 days'`, `date_trunc('week',${NOW}) - interval '7 days'`],
      unit: 'day', fmt: 'Dy DD', prevLabel: 'week before' };
    case 'last_month': return {
      cur: [`date_trunc('month',${NOW}) - interval '1 month'`, `date_trunc('month',${NOW})`],
      prev: [`date_trunc('month',${NOW}) - interval '2 months'`, `date_trunc('month',${NOW}) - interval '1 month'`],
      unit: 'day', fmt: 'DD', prevLabel: 'month before' };
    case 'year': return {
      cur: [`date_trunc('year',${NOW})`, `date_trunc('year',${NOW}) + interval '1 year'`],
      prev: [`date_trunc('year',${NOW}) - interval '1 year'`, `date_trunc('year',${NOW})`],
      unit: 'month', fmt: 'Mon', prevLabel: 'last year' };
    case 'all': return {
      cur: [`COALESCE((SELECT date_trunc('month', min(${LT('created_at')})) FROM orders WHERE ${SALE('orders')}), date_trunc('year',${NOW}))`,
            `date_trunc('month',${NOW}) + interval '1 month'`],
      prev: null, unit: 'month', fmt: 'Mon YY', prevLabel: null };
    case 'month':
    default: return {
      cur: [`date_trunc('month',${NOW})`, `date_trunc('month',${NOW}) + interval '1 month'`],
      prev: [`date_trunc('month',${NOW}) - interval '1 month'`, `date_trunc('month',${NOW})`],
      unit: 'day', fmt: 'DD', prevLabel: 'last month' };
  }
}

const num = (v) => Number(v || 0);
// % change vs the comparison period; null when there's nothing to compare to.
function delta(cur, prev, hasPrev) {
  if (!hasPrev) return null;
  if (prev === 0) return cur > 0 ? { isNew: true, dir: 'up' } : { pct: 0, dir: 'flat' };
  const pct = ((cur - prev) / prev) * 100;
  return { pct, dir: pct > 0.5 ? 'up' : pct < -0.5 ? 'down' : 'flat' };
}

export async function revenueDashboard(period = 'month') {
  if (!hasDb()) return null;
  if (!DASH_PERIODS.some((p) => p.key === period)) period = 'month';
  const w = dashWindow(period);
  const [cs, ce] = w.cur;
  const hasPrev = !!w.prev;
  const [ps, pe] = w.prev || ['', ''];
  const inCur = (lt) => `${lt} >= ${cs} AND ${lt} < ${ce}`;
  const inPrev = (lt) => `${lt} >= ${ps} AND ${lt} < ${pe}`;

  // Revenue (PRE-TAX — what you charged, excluding HST), HST collected separately,
  // and order count, current vs previous window. Revenue excludes the HST you remit
  // to the CRA so it reads as true sales (not inflated by tax).
  const ro = (await query(`
    SELECT
      COALESCE(SUM(total - COALESCE(hst,0) - COALESCE(vendor_subtotal,0)) FILTER (WHERE ${inCur('lt')}),0) AS rev,
      COALESCE(SUM(COALESCE(hst,0) - COALESCE(vendor_hst,0)) FILTER (WHERE ${inCur('lt')}),0) AS hst,
      COUNT(*)                              FILTER (WHERE ${inCur('lt')})    AS ord
      ${hasPrev ? `, COALESCE(SUM(total - COALESCE(hst,0) - COALESCE(vendor_subtotal,0)) FILTER (WHERE ${inPrev('lt')}),0) AS prev_rev,
                     COUNT(*) FILTER (WHERE ${inPrev('lt')}) AS prev_ord`
                : `, 0 AS prev_rev, 0 AS prev_ord`}
    FROM (SELECT total, hst, vendor_subtotal, vendor_hst, ${LT('created_at')} AS lt FROM orders WHERE ${SALE('orders')}) o
  `)).rows[0] || {};

  // Units sold + realized item margin (oi.price vs products.cost), cur vs prev.
  // Profit/margin are computed ONLY over lines whose cost is known (costed_value),
  // so units with no cost on file don't get counted as 100% profit. sold_value is
  // the full total, used to report cost-coverage.
  const up = (await query(`
    SELECT
      COUNT(*)            FILTER (WHERE ${inCur('lt')}) AS units,
      COALESCE(SUM(price) FILTER (WHERE ${inCur('lt')}),0) AS sold_value,
      COALESCE(SUM(price) FILTER (WHERE ${inCur('lt')} AND cost IS NOT NULL),0) AS costed_value,
      COALESCE(SUM(cost)  FILTER (WHERE ${inCur('lt')}),0) AS cost,
      COUNT(cost)         FILTER (WHERE ${inCur('lt')}) AS units_with_cost
      ${hasPrev ? `, COALESCE(SUM(price) FILTER (WHERE ${inPrev('lt')} AND cost IS NOT NULL),0) AS prev_sold,
                     COALESCE(SUM(cost)  FILTER (WHERE ${inPrev('lt')}),0) AS prev_cost`
                : `, 0 AS prev_sold, 0 AS prev_cost`}
    FROM (
      SELECT oi.price, COALESCE(oi.cost, p.cost) AS cost, ${LT('o.created_at')} AS lt
        FROM order_items oi JOIN orders o ON o.id = oi.order_id
        LEFT JOIN products p ON p.sku = oi.sku
       WHERE ${SALE('o')} AND oi.vendor_id IS NULL
    ) li
  `)).rows[0] || {};

  // Continuous trend buckets — generate_series fills empty hours/days/months so
  // the chart always has context (never a single full-height bar).
  const series = (await query(`
    SELECT to_char(g, '${w.fmt}') AS label,
           COALESCE(SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0) AS revenue,
           COUNT(o.id) AS orders
      FROM generate_series(${cs}, ${ce} - interval '1 ${w.unit}', interval '1 ${w.unit}') g
      LEFT JOIN orders o
        ON ${SALE('o')}
       AND date_trunc('${w.unit}', ${LT('o.created_at')}) = g
     GROUP BY g ORDER BY g
  `)).rows.map((r) => ({ label: r.label, revenue: num(r.revenue), orders: num(r.orders) }));

  // What's selling, scoped to the window.
  const byCategory = (await query(`
    SELECT CASE WHEN oi.kind = 'service' THEN 'Delivery and services'
                WHEN oi.kind IN ('discount','trade_in') THEN 'Discounts and trade-ins'
                ELSE COALESCE(NULLIF(p.category,''),'Appliance not on the stock list') END AS category, COUNT(*) AS units,
           COALESCE(SUM(oi.price),0) AS revenue, COALESCE(SUM(COALESCE(oi.cost, p.cost)),0) AS cost
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
      LEFT JOIN products p ON p.sku = oi.sku
     WHERE ${SALE('o')} AND oi.vendor_id IS NULL AND ${inCur(LT('o.created_at'))}
     GROUP BY 1 ORDER BY revenue DESC LIMIT 12
  `)).rows.map((r) => ({ category: r.category, units: num(r.units), revenue: num(r.revenue), cost: num(r.cost), profit: num(r.revenue) - num(r.cost) }));

  const topModels = (await query(`
    SELECT oi.title, COUNT(*) AS qty, COALESCE(SUM(oi.price),0) AS revenue
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
     WHERE ${SALE('o')} AND oi.vendor_id IS NULL AND ${inCur(LT('o.created_at'))}
     GROUP BY oi.title ORDER BY qty DESC, revenue DESC LIMIT 8
  `)).rows.map((r) => ({ title: r.title, qty: num(r.qty), revenue: num(r.revenue) }));

  const topCustomers = (await query(`
    SELECT COALESCE(NULLIF(name,''), email) AS name, lower(email) AS email,
           COUNT(*) AS orders, COALESCE(SUM(total - COALESCE(vendor_subtotal,0) - COALESCE(vendor_hst,0)),0) AS spent
      FROM orders
     WHERE ${SALE('orders')} AND ${inCur(LT('created_at'))}
     GROUP BY COALESCE(NULLIF(name,''), email), lower(email)
     ORDER BY spent DESC LIMIT 8
  `)).rows.map((r) => ({ name: r.name, email: r.email, orders: num(r.orders), spent: num(r.spent) }));

  const recentOrders = (await query(`
    SELECT order_number, name, total, status, created_at
      FROM orders ORDER BY created_at DESC LIMIT 8
  `)).rows.map((r) => ({ orderNumber: r.order_number, name: r.name, total: num(r.total), status: r.status, createdAt: r.created_at ? r.created_at.toISOString() : null }));

  // Pipeline = current outstanding money, independent of the date filter. Each
  // table self-provisions elsewhere; tolerate it not existing yet.
  let invoicesOpen = { total: 0, count: 0, overdueTotal: 0, overdueCount: 0 };
  let quotesOpen = { total: 0, count: 0 };
  try {
    // Outstanding = unpaid balances: whole total for open invoices, the remaining
    // balance for partially-paid ones (deposits already received don't count as owed).
    const i = (await query(`
      SELECT COALESCE(SUM(i.total - pay.paid),0) AS total, COUNT(*) AS count,
             COALESCE(SUM(i.total - pay.paid) FILTER (WHERE i.due_date < now()),0) AS overdue_total,
             COUNT(*) FILTER (WHERE i.due_date < now()) AS overdue_count
        FROM invoices i
        LEFT JOIN LATERAL (SELECT COALESCE(SUM(amount),0) AS paid FROM invoice_payments p WHERE p.invoice_id = i.id) pay ON true
       WHERE i.status IN ('open','partial')`)).rows[0] || {};
    invoicesOpen = { total: num(i.total), count: num(i.count), overdueTotal: num(i.overdue_total), overdueCount: num(i.overdue_count) };
  } catch { /* invoices table not created yet */ }
  try {
    const q = (await query(`SELECT COALESCE(SUM(total),0) AS total, COUNT(*) AS count FROM quotes WHERE status IN ('open','accepted')`)).rows[0] || {};
    quotesOpen = { total: num(q.total), count: num(q.count) };
  } catch { /* quotes table not created yet */ }

  // Deals won/lost from quotes created in the period (won = accepted/converted,
  // lost = void/expired, open = still live).
  let deals = { total: 0, won: 0, lost: 0, open: 0, wonValue: 0, winRate: 0 };
  try {
    const d = (await query(`
      SELECT COUNT(*) AS total,
             COUNT(*) FILTER (WHERE status IN ('accepted','converted')) AS won,
             COUNT(*) FILTER (WHERE status IN ('void','expired')) AS lost,
             COUNT(*) FILTER (WHERE status = 'open') AS open,
             COALESCE(SUM(total) FILTER (WHERE status IN ('accepted','converted')),0) AS won_value
        FROM quotes WHERE ${inCur(LT('created_at'))}
    `)).rows[0] || {};
    const won = num(d.won), lost = num(d.lost), decided = won + lost;
    deals = { total: num(d.total), won, lost, open: num(d.open), wonValue: num(d.won_value), winRate: decided ? (won / decided) * 100 : 0 };
  } catch { /* quotes table not created yet */ }

  // Sales funnel for the period: quotes created → converted → invoices paid →
  // orders delivered. Each stage tolerant of a missing table.
  const funnel = { quotes: 0, converted: 0, invoicesPaid: 0, paidValue: 0, delivered: 0 };
  try {
    const q = (await query(`SELECT COUNT(*) AS quotes, COUNT(*) FILTER (WHERE status='converted') AS converted FROM quotes WHERE ${inCur(LT('created_at'))}`)).rows[0] || {};
    funnel.quotes = num(q.quotes); funnel.converted = num(q.converted);
  } catch { /* no quotes table */ }
  try {
    const iv = (await query(`SELECT COUNT(*) FILTER (WHERE status='paid') AS paid, COALESCE(SUM(total) FILTER (WHERE status='paid'),0) AS paid_value FROM invoices WHERE ${inCur(LT('created_at'))}`)).rows[0] || {};
    funnel.invoicesPaid = num(iv.paid); funnel.paidValue = num(iv.paid_value);
  } catch { /* no invoices table */ }
  try {
    funnel.delivered = num((await query(`SELECT COUNT(*) AS delivered FROM orders WHERE status='delivered' AND ${inCur(LT('created_at'))}`)).rows[0]?.delivered);
  } catch { /* ignore */ }

  // Per-salesperson revenue (period). Empty until orders carry a sales_rep.
  let reps = [];
  try {
    reps = (await query(`
      SELECT sales_rep AS rep, COUNT(*) AS orders, COALESCE(SUM(total - COALESCE(vendor_subtotal,0) - COALESCE(vendor_hst,0)),0) AS revenue
        FROM orders
       WHERE ${SALE('orders')} AND sales_rep IS NOT NULL AND sales_rep <> '' AND ${inCur(LT('created_at'))}
       GROUP BY sales_rep ORDER BY revenue DESC`)).rows.map((r) => ({ rep: r.rep, orders: num(r.orders), revenue: num(r.revenue) }));
  } catch { /* sales_rep column not added yet */ }

  // Salvage / parts-unit revenue (all-time realized) — the one figure the old
  // Reports tab had that the dashboard didn't.
  let salvage = { disposed: 0, revenue: 0 };
  try {
    const s = (await query(`SELECT COUNT(*) AS disposed, COALESCE(SUM(sale_price),0) AS revenue FROM salvage_units WHERE status='disposed'`)).rows[0] || {};
    salvage = { disposed: num(s.disposed), revenue: num(s.revenue) };
  } catch { /* salvage_units table not created yet */ }

  // Of the revenue booked in this window, how much is still to be collected —
  // the unpaid balance of any live invoice behind it. Pro-rated onto the pre-tax
  // basis (× the order's ex-HST share) so it's comparable with `rev`, which is
  // pre-tax. Booked = collected + owing, so the dashboard can show what was sold
  // and what has actually landed without the two being read as separate money.
  let owing = 0;
  try {
    owing = num((await query(`
      SELECT COALESCE(SUM(
               (i.total - pay.paid) * (o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)) / NULLIF(o.total,0)
             ),0) AS owing
        FROM orders o
        JOIN invoices i ON i.order_id = o.id AND i.status IN ('open','partial')
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(amount),0) AS paid FROM invoice_payments p WHERE p.invoice_id = i.id
        ) pay ON true
       WHERE ${SALE('o')} AND ${inCur(LT('o.created_at'))}
    `)).rows[0]?.owing);
  } catch { /* invoice_payments provisions on first write */ }

  const rev = num(ro.rev), ord = num(ro.ord), prevRev = num(ro.prev_rev), prevOrd = num(ro.prev_ord);
  const soldValue = num(up.sold_value), costedValue = num(up.costed_value), cost = num(up.cost);
  const prevSold = num(up.prev_sold), prevCost = num(up.prev_cost); // prev_sold is the costed value
  // Profit/margin only over sales whose cost is known, so missing-cost units
  // aren't booked as pure profit. costCoverage = % of sales $ that have a cost.
  const profit = costedValue - cost, prevProfit = prevSold - prevCost;
  const costCoverage = soldValue > 0 ? (costedValue / soldValue) * 100 : 0;
  const units = num(up.units), avg = ord ? rev / ord : 0, prevAvg = prevOrd ? prevRev / prevOrd : 0;

  return {
    period, prevLabel: w.prevLabel, unit: w.unit, hasPrev,
    kpis: {
      revenue: rev, revenueDelta: delta(rev, prevRev, hasPrev),
      // Split of the booked figure: what's in the bank vs what's still owed on it.
      owing: Math.max(0, Math.min(owing, rev)),
      collected: Math.max(0, rev - Math.max(0, Math.min(owing, rev))),
      hstCollected: num(ro.hst),
      orders: ord, ordersDelta: delta(ord, prevOrd, hasPrev),
      units,
      avgOrder: avg, avgDelta: delta(avg, prevAvg, hasPrev),
      profit, profitDelta: delta(profit, prevProfit, hasPrev),
      marginPct: costedValue > 0 ? (profit / costedValue) * 100 : 0,
      soldValue, costedValue, costCoverage, unitsWithCost: num(up.units_with_cost)
    },
    pipeline: { invoices: invoicesOpen, quotes: quotesOpen },
    // What the marketplace earned us (commission + fees) and what sellers sold. NOT in `revenue` above:
    // a seller's sale is theirs; only our share is ours.
    marketplace: await marketplaceRevenueBetween(cs, ce),
    salvage, deals, funnel, reps,
    series, byCategory, topModels, topCustomers, recentOrders
  };
}

// ── Fulfilment & supply-chain dashboard ──────────────────────────────────────
export async function fulfilmentDashboard(period = 'month') {
  if (!hasDb()) return null;
  if (!DASH_PERIODS.some((p) => p.key === period)) period = 'month';
  const w = dashWindow(period);
  const [cs, ce] = w.cur;
  const inDel = `${LT('o.delivered_at')} >= ${cs} AND ${LT('o.delivered_at')} < ${ce}`;

  // Current open pipeline by active stage (snapshot, not period-bound).
  const st = (await query(`SELECT status, COUNT(*) AS c FROM orders GROUP BY status`)).rows
    .reduce((m, r) => { m[r.status] = num(r.c); return m; }, {});
  const activeStages = [
    { stage: 'Confirmed', count: st.confirmed || 0 },
    { stage: 'Ready', count: st.ready || 0 },
    { stage: 'Out for delivery', count: st.out_for_delivery || 0 }
  ];

  // Completions in the period (by delivered_at).
  const f = (await query(`
    SELECT COUNT(*) AS delivered,
      COUNT(*) FILTER (WHERE o.delivery_method='delivery') AS deliveries,
      COUNT(*) FILTER (WHERE o.delivery_method='pickup') AS pickups,
      COUNT(*) FILTER (WHERE o.delivered_at IS NOT NULL AND o.delivery_date IS NOT NULL AND (${LT('o.delivered_at')})::date <= o.delivery_date) AS on_time,
      COUNT(*) FILTER (WHERE o.delivered_at IS NOT NULL AND o.delivery_date IS NOT NULL AND (${LT('o.delivered_at')})::date >  o.delivery_date) AS late,
      AVG(EXTRACT(EPOCH FROM (o.delivered_at - o.created_at))/86400.0) AS avg_days,
      COUNT(*) FILTER (WHERE o.pod_signature IS NOT NULL OR EXISTS (SELECT 1 FROM pod_photos p WHERE p.order_id = o.id)) AS with_pod
    FROM orders o WHERE o.status='delivered' AND ${inDel}`)).rows[0] || {};

  const series = (await query(`
    SELECT to_char(g, '${w.fmt}') AS label, COUNT(o.id) AS value
      FROM generate_series(${cs}, ${ce} - interval '1 ${w.unit}', interval '1 ${w.unit}') g
      LEFT JOIN orders o ON o.status='delivered' AND date_trunc('${w.unit}', ${LT('o.delivered_at')}) = g
     GROUP BY g ORDER BY g`)).rows.map((r) => ({ label: r.label, value: num(r.value) }));

  const drivers = (await query(`
    SELECT COALESCE(u.name, u.email, 'Unassigned') AS driver, COUNT(*) AS stops
      FROM orders o LEFT JOIN users u ON u.id = o.driver_id
     WHERE o.status='delivered' AND ${inDel}
     GROUP BY 1 ORDER BY stops DESC LIMIT 10`)).rows.map((r) => ({ driver: r.driver, stops: num(r.stops) }));

  const upcoming = (await query(`
    SELECT o.order_number, o.name, o.city, o.delivery_date, COALESCE(u.name, u.email) AS driver, o.status
      FROM orders o LEFT JOIN users u ON u.id = o.driver_id
     WHERE o.status IN ('confirmed','ready','out_for_delivery') AND o.delivery_method='delivery'
     ORDER BY o.delivery_date NULLS LAST, o.created_at LIMIT 10`)).rows.map((r) => ({
    orderNumber: r.order_number, name: r.name, city: r.city,
    deliveryDate: r.delivery_date ? new Date(r.delivery_date).toISOString().slice(0, 10) : null,
    driver: r.driver, status: r.status
  }));

  const delivered = num(f.delivered), onTime = num(f.on_time), late = num(f.late);
  const scheduled = onTime + late;
  return {
    period, unit: w.unit,
    kpis: {
      delivered, deliveries: num(f.deliveries), pickups: num(f.pickups),
      onTime, late, onTimePct: scheduled ? (onTime / scheduled) * 100 : 0,
      avgDays: num(f.avg_days), withPod: num(f.with_pod),
      podPct: delivered ? (num(f.with_pod) / delivered) * 100 : 0
    },
    activeStages, series, drivers, upcoming
  };
}

// ── Customer insights dashboard ──────────────────────────────────────────────
export async function customersDashboard(period = 'month') {
  if (!hasDb()) return null;
  if (!DASH_PERIODS.some((p) => p.key === period)) period = 'month';
  const w = dashWindow(period);
  const [cs, ce] = w.cur;
  const inCur = (lt) => `${lt} >= ${cs} AND ${lt} < ${ce}`;

  const signups = num((await query(`SELECT COUNT(*) AS c FROM users WHERE ${inCur(LT('created_at'))}`)).rows[0]?.c);

  const bx = (await query(`
    WITH pb AS (SELECT DISTINCT lower(email) AS em FROM orders WHERE ${SALE('orders')} AND ${inCur(LT('created_at'))})
    SELECT COUNT(*) AS total,
      COUNT(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM orders o2 WHERE lower(o2.email)=pb.em AND ${SALE('o2')} AND ${LT('o2.created_at')} < ${cs}
      )) AS returning
    FROM pb`)).rows[0] || {};
  const buyers = num(bx.total), returning = num(bx.returning), newBuyers = buyers - returning;

  const rep = (await query(`
    SELECT COUNT(*) AS buyers, COUNT(*) FILTER (WHERE cnt > 1) AS repeat
      FROM (SELECT lower(email) AS em, COUNT(*) AS cnt FROM orders WHERE ${SALE('orders')} GROUP BY 1) t`)).rows[0] || {};
  const repeatRate = num(rep.buyers) ? (num(rep.repeat) / num(rep.buyers)) * 100 : 0;

  const clv = num((await query(`
    SELECT COALESCE(AVG(spent),0) AS clv FROM (
      SELECT lower(email) AS em, SUM(total) AS spent FROM orders WHERE ${SALE('orders')} GROUP BY 1) t`)).rows[0]?.clv);

  const segments = (await query(`
    SELECT CASE WHEN u.role='member' THEN 'Members' ELSE 'Retail' END AS segment,
           COUNT(DISTINCT o.id) AS orders, COALESCE(SUM(o.total - COALESCE(o.vendor_subtotal,0) - COALESCE(o.vendor_hst,0)),0) AS revenue
      FROM orders o LEFT JOIN users u ON u.id = o.user_id
     WHERE ${SALE('o')} AND ${inCur(LT('o.created_at'))}
     GROUP BY 1 ORDER BY revenue DESC`)).rows.map((r) => ({ segment: r.segment, orders: num(r.orders), revenue: num(r.revenue) }));

  const geography = (await query(`
    SELECT COALESCE(NULLIF(city,''),'—') AS city, COUNT(*) AS orders, COALESCE(SUM(total - COALESCE(vendor_subtotal,0) - COALESCE(vendor_hst,0)),0) AS revenue
      FROM orders WHERE ${SALE('orders')} AND ${inCur(LT('created_at'))}
     GROUP BY 1 ORDER BY revenue DESC LIMIT 12`)).rows.map((r) => ({ city: r.city, orders: num(r.orders), revenue: num(r.revenue) }));

  return {
    period,
    kpis: { signups, buyers, newBuyers, returning, repeatRate, clv },
    segments, geography
  };
}

// ── Financial health dashboard ───────────────────────────────────────────────
// Cost coverage on sold units: a full ledger of every sold SKU'd unit with its
// sale price vs. recorded cost, plus the subset that has NO meaningful cost
// (products.cost is NULL or <= 0). Service/fee lines (no SKU) are excluded — they
// legitimately have no cost. No customer PII — order #, unit, price, cost only.
export async function soldUnitsMissingCost() {
  if (!hasDb()) return { count: 0, uncostedValue: 0, byOrder: [], ledger: [], totals: { soldValue: 0, cost: 0 } };
  const { rows } = await query(`
    SELECT o.order_number, o.created_at, oi.sku, oi.title, oi.price,
           COALESCE(oi.cost, p.cost) AS cost,
           p.make, p.model, (p.sku IS NULL) AS not_in_catalog
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN products p ON p.sku = oi.sku
     WHERE ${SALE('o')} AND oi.vendor_id IS NULL AND oi.sku IS NOT NULL
     ORDER BY o.created_at DESC, oi.id`);
  const r2 = (n) => Math.round(n * 100) / 100;
  const ledger = rows.map((r) => {
    const price = num(r.price), cost = r.cost == null ? null : num(r.cost);
    const noCost = cost == null || cost <= 0;
    return {
      order: r.order_number || '(no order #)',
      date: r.created_at ? r.created_at.toISOString().slice(0, 10) : null,
      sku: r.sku, title: r.title, price, cost,
      marginPct: !noCost ? r2((1 - cost / price) * 100) : null,
      noCost, notInCatalog: r.not_in_catalog
    };
  });
  const missing = ledger.filter((u) => u.noCost);
  const byOrderMap = new Map();
  for (const u of missing) {
    if (!byOrderMap.has(u.order)) byOrderMap.set(u.order, { order: u.order, date: u.date, units: [] });
    byOrderMap.get(u.order).units.push({ sku: u.sku, title: u.title, price: u.price, cost: u.cost, notInCatalog: u.notInCatalog });
  }
  const soldValue = ledger.reduce((s, u) => s + u.price, 0);
  const cost = ledger.reduce((s, u) => s + (u.cost || 0), 0);
  return {
    count: missing.length,
    uncostedValue: r2(missing.reduce((s, u) => s + u.price, 0)),
    byOrder: [...byOrderMap.values()],
    totals: { soldValue: r2(soldValue), cost: r2(cost), units: ledger.length },
    ledger
  };
}

export { notOperatingCost };

// Wages paid are a ledger category (bank feed, or a cash payment on the Payroll page). They are shown on the
// Labor line, not buried in running expenses. Moving them between the two lines never changes net profit.
export function isWageCategory(category) {
  return /wage|payroll|subcontract/i.test(String(category || ''));
}
// The SQL window of a dashboard period, for the figures that live in other files.
export function dashWindowSql(period) {
  return dashWindow(DASH_PERIODS.some((p) => p.key === period) ? period : 'month').cur;
}

// Profit 2 and Profit 3 for the Sales dashboard: the Financial page's income and cost books for the same window,
// so Profit 3 is that page's net profit. Admin figures only.
export async function profitStepsFor(period = 'month') {
  if (!hasDb()) return null;
  if (!DASH_PERIODS.some((p) => p.key === period)) period = 'month';
  const [cs, ce] = dashWindow(period).cur;
  await ensureBankActivitySchema().catch(() => {});
  const win = (await query(`SELECT to_char(${cs}, 'YYYY-MM-DD') AS f, to_char(${ce} - interval '1 day', 'YYYY-MM-DD') AS t, to_char(${NOW}, 'YYYY-MM-DD') AS today`)).rows[0];
  const upTo = win.t < win.today ? win.t : win.today;
  const [income, book] = await Promise.all([incomeBook(win.f, upTo), costBook(win.f, win.t, { today: win.today })]);
  // A day or a week leaves a carrier's bill to the month it is in, as the Financial page does.
  const short = ['today', 'yesterday', 'week', 'last_week'].includes(period);
  const inc = [...income.values()];
  const steps = profitSteps(inc, book.lines.filter((l) => !(short && l.carrier)));
  let unsorted = { v: 0, c: 0 };
  try {
    unsorted = (await query(`SELECT COALESCE(SUM(-amount),0) AS v, COUNT(*)::int AS c FROM bank_activity
      WHERE amount < 0 AND pending = false AND activity_date BETWEEN $1::date AND $2::date`, [win.f, upTo])).rows[0];
  } catch { /* no bank feed */ }
  // Vendor tax is a note on the method, not something to go and fix.
  const gaps = profitNotes({ meta: book.meta, income: inc, unsorted: num(unsorted.v), unsortedCount: unsorted.c }).filter((g) => g.key !== 'vendorTax');
  const days = Math.max(0, Math.round((Date.parse(upTo) - Date.parse(win.f)) / 86400000) + 1);
  return { ...steps, short, gaps, dividend: dividendCheck(steps.profit3, days) };
}

export async function financialDashboard(period = 'month') {
  if (!hasDb()) return null;
  if (!DASH_PERIODS.some((p) => p.key === period)) period = 'month';
  const w = dashWindow(period);
  const [cs, ce] = w.cur;
  const inCur = (lt) => `${lt} >= ${cs} AND ${lt} < ${ce}`;

  // Revenue, cost, running costs and labour come from the one profit calculation (lib/profit.js).
  await ensureBankActivitySchema().catch(() => {});
  const win = (await query(`SELECT to_char(${cs}, 'YYYY-MM-DD') AS f, to_char(${ce} - interval '1 day', 'YYYY-MM-DD') AS t, to_char(${NOW}, 'YYYY-MM-DD') AS today`)).rows[0];
  const upTo = win.t < win.today ? win.t : win.today;
  const income = await incomeBook(win.f, upTo);
  const inc = [...income.values()];
  const add = (k) => Math.round(inc.reduce((s, d) => s + d[k], 0) * 100) / 100;
  const rev = add('sales'), cogs = add('cogs'), otherIncome = add('otherIncome');
  const grossProfit = rev - cogs;

  // Gross-profit trend (item revenue − item cost) per bucket.
  const series = (await query(`
    SELECT to_char(g, '${w.fmt}') AS label,
           COALESCE(SUM(oi.price - COALESCE(oi.cost, p.cost, 0)),0) AS value
      FROM generate_series(${cs}, ${ce} - interval '1 ${w.unit}', interval '1 ${w.unit}') g
      LEFT JOIN orders o ON ${SALE('o')} AND date_trunc('${w.unit}', ${LT('o.created_at')}) = g
      LEFT JOIN order_items oi ON oi.order_id = o.id AND oi.vendor_id IS NULL
      LEFT JOIN products p ON p.sku = oi.sku
     GROUP BY g ORDER BY g`)).rows.map((r) => ({ label: r.label, value: num(r.value) }));

  // AR aging — open invoices by overdue bucket.
  let aging = { current: 0, d30: 0, d60: 0, d90: 0, total: 0 };
  try {
    const a = (await query(`
      SELECT
        COALESCE(SUM(i.total - pay.paid) FILTER (WHERE due_date IS NULL OR due_date >= now()::date),0) AS current,
        COALESCE(SUM(i.total - pay.paid) FILTER (WHERE due_date < now()::date AND due_date >= now()::date - 30),0) AS d30,
        COALESCE(SUM(i.total - pay.paid) FILTER (WHERE due_date < now()::date - 30 AND due_date >= now()::date - 60),0) AS d60,
        COALESCE(SUM(i.total - pay.paid) FILTER (WHERE due_date < now()::date - 60),0) AS d90,
        COALESCE(SUM(i.total - pay.paid),0) AS total
      FROM invoices i
      LEFT JOIN LATERAL (SELECT COALESCE(SUM(amount),0) AS paid FROM invoice_payments p WHERE p.invoice_id = i.id) pay ON true
      WHERE i.status IN ('open','partial')`)).rows[0] || {};
    aging = { current: num(a.current), d30: num(a.d30), d60: num(a.d60), d90: num(a.d90), total: num(a.total) };
  } catch { /* no invoices table */ }

  // Collections by method in the period (paid invoices + confirmed orders).
  let collections = [];
  try {
    collections = (await query(`
      SELECT method, SUM(amount) AS amount FROM (
        SELECT COALESCE(NULLIF(payment_method,''),'unspecified') AS method, total AS amount
          FROM invoices WHERE status='paid' AND ${inCur(LT('paid_at'))}
        UNION ALL
        SELECT COALESCE(NULLIF(payment_method,''),'unspecified') AS method, total AS amount
          FROM orders WHERE ${SALE('orders')} AND order_number IS NOT NULL AND ${inCur(LT('created_at'))}
            AND id NOT IN (SELECT order_id FROM invoices WHERE order_id IS NOT NULL)
      ) t GROUP BY method ORDER BY amount DESC`)).rows.map((r) => ({ method: r.method, amount: num(r.amount) }));
  } catch { /* ignore */ }

  // A day or a week leaves a carrier's bill to the month it is in.
  const short = ['today', 'yesterday', 'week', 'last_week'].includes(period);
  const book = await costBook(win.f, win.t, { today: win.today });
  const counted = book.lines.filter((l) => !(short && l.carrier));
  const total = (list) => Math.round(list.reduce((s, l) => s + l.amount, 0) * 100) / 100;
  const cats = new Map();
  for (const l of counted) if (!l.labour) cats.set(l.category, Math.round(((cats.get(l.category) || 0) + l.amount) * 100) / 100);
  const expenses = { total: total(counted.filter((l) => !l.labour)), byCategory: [...cats].map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount) };
  const labor = total(counted.filter((l) => l.labour));
  const wagesPaid = book.meta.wagesSent;
  const pieceLabor = total(counted.filter((l) => l.category === 'Piece work'));
  const monthOnly = { wages: wagesPaid, carriers: short ? total(book.lines.filter((l) => l.carrier)) : 0 };
  const rent = { counted: total(counted.filter((l) => isRent(l.category))), paid: book.meta.rentPaid };
  const leftOut = [...book.meta.leftOut].map(([category, amount]) => ({ category, amount }));
  const adSpend = 0; // Ads are paid from the bank and counted there. Adding the ad platforms' figures would count them twice.

  const opex = expenses.total + labor;
  const netProfit = grossProfit + otherIncome - opex;
  let unsorted = { v: 0, c: 0 };
  try {
    unsorted = (await query(`SELECT COALESCE(SUM(-amount),0) AS v, COUNT(*)::int AS c FROM bank_activity
      WHERE amount < 0 AND pending = false AND activity_date BETWEEN $1::date AND $2::date`, [win.f, upTo])).rows[0];
  } catch { /* no bank feed */ }
  const notes = profitNotes({ meta: book.meta, income: inc, unsorted: num(unsorted.v), unsortedCount: unsorted.c });
  const inv = await inventoryFinancials();
  const collected = collections.reduce((s, c) => s + c.amount, 0);

  // ── Drill-down rows behind each card (capped; the totals above are the truth) ──
  const detail = { orders: [], lines: [], expenseRows: [], adRows: [] };
  try {
    detail.orders = (await query(`
      SELECT order_number, to_char(${LT('created_at')}, 'Mon DD') AS day, status,
             COALESCE(NULLIF(name,''), email, '') AS who,
             (total - COALESCE(hst,0) - COALESCE(vendor_subtotal,0)) AS amount
        FROM orders WHERE ${SALE('orders')} AND ${inCur(LT('created_at'))}
       ORDER BY created_at DESC LIMIT 300`)).rows
      .map((r) => ({ ref: r.order_number, day: r.day, status: r.status, who: r.who, amount: num(r.amount) }));
  } catch { /* column set differs: leave the list empty, totals still show */ }
  try {
    detail.lines = (await query(`
      SELECT o.order_number, oi.sku, oi.title, oi.price,
             COALESCE(oi.cost, p.cost) AS cost
        FROM order_items oi JOIN orders o ON o.id = oi.order_id
        LEFT JOIN products p ON p.sku = oi.sku
       WHERE ${SALE('o')} AND oi.vendor_id IS NULL AND ${inCur(LT('o.created_at'))}
       ORDER BY o.created_at DESC, oi.id LIMIT 400`)).rows
      .map((r) => ({ ref: r.order_number, sku: r.sku, title: r.title, price: num(r.price), cost: r.cost == null ? null : num(r.cost) }));
  } catch { /* ignore */ }
  // The lines that make up the cost figures, so a breakdown always adds to its card.
  const monthDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-CA', { timeZone: 'UTC', month: 'short', day: 'numeric' });
  detail.expenseRows = [...counted].sort((a, b) => b.amount - a.amount).slice(0, 400).map((l) => ({
    day: monthDay(l.day), category: l.category, vendor: l.vendor, amount: l.amount, isWage: l.labour,
    note: l.paidDay !== l.day ? `paid ${monthDay(l.paidDay)}` : ''
  }));
  // Wage money that left in the period: shown for reference, not what is counted.
  detail.wagePayments = book.meta.sent.sort((a, b) => b.amount - a.amount).map((l) => ({ day: monthDay(l.day), vendor: l.vendor, amount: l.amount }));
  // Sales by company: which letterhead the invoice went out on. Costs are not split by company.
  let brands = [];
  try {
    brands = (await query(`
      SELECT COALESCE(i.brand,'bargain_bay') AS brand, SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)) AS sales
        FROM orders o LEFT JOIN LATERAL (SELECT brand FROM invoices WHERE order_id = o.id ORDER BY id DESC LIMIT 1) i ON true
       WHERE ${SALE('o')} AND ${inCur(LT('o.created_at'))} GROUP BY 1 ORDER BY 2 DESC`)).rows
      .map((r) => ({ brand: r.brand, sales: num(r.sales) }));
  } catch { /* no brand column */ }
  try {
    detail.adRows = (await query(`
      SELECT to_char(spent_on, 'Mon DD') AS day, channel, campaign, amount
        FROM ad_spend WHERE ${inCur('spent_on')} ORDER BY amount DESC LIMIT 100`)).rows
      .map((r) => ({ day: r.day, channel: r.channel, campaign: r.campaign || '', amount: num(r.amount) }));
  } catch { /* ignore */ }
  const notCosts = leftOut.reduce((s, e) => s + e.amount, 0);

  return {
    period, unit: w.unit,
    kpis: {
      revenue: rev, cogs, grossProfit, marginPct: rev > 0 ? (grossProfit / rev) * 100 : 0,
      opex, adSpend, expenses: expenses.total, labor, wagesPaid, pieceLabor, otherIncome, netProfit,
      collected, inventoryCost: inv.inventoryCost
    },
    series, aging, collections, expensesByCategory: expenses.byCategory, inventory: inv,
    detail, notCosts, leftOut, rent, short, monthOnly, notes, brands, wages: book.meta.people, from: win.f, to: upTo
  };
}

// ── Marketing & leads dashboard ──────────────────────────────────────────────
export async function marketingDashboard(period = 'month') {
  if (!hasDb()) return null;
  if (!DASH_PERIODS.some((p) => p.key === period)) period = 'month';
  const w = dashWindow(period);
  const [cs, ce] = w.cur;
  const inCur = (lt) => `${lt} >= ${cs} AND ${lt} < ${ce}`;

  const signups = num((await query(`SELECT COUNT(*) AS c FROM users WHERE ${inCur(LT('created_at'))}`)).rows[0]?.c);

  let quoteRequests = 0, quotes = 0, converted = 0;
  try {
    const q = (await query(`
      SELECT COUNT(*) FILTER (WHERE source='customer') AS requests,
             COUNT(*) AS quotes,
             COUNT(*) FILTER (WHERE status='converted') AS converted
        FROM quotes WHERE ${inCur(LT('created_at'))}`)).rows[0] || {};
    quoteRequests = num(q.requests); quotes = num(q.quotes); converted = num(q.converted);
  } catch { /* no quotes table */ }

  let invoicesPaid = 0, revenue = 0;
  try {
    invoicesPaid = num((await query(`SELECT COUNT(*) AS c FROM invoices WHERE status='paid' AND ${inCur(LT('paid_at'))}`)).rows[0]?.c);
  } catch { /* ignore */ }
  revenue = num((await query(`SELECT COALESCE(SUM(total - COALESCE(hst,0) - COALESCE(vendor_subtotal,0)),0) AS r FROM orders WHERE ${SALE('orders')} AND ${inCur(LT('created_at'))}`)).rows[0]?.r);

  let adSpend = 0, byChannel = [];
  try {
    adSpend = num((await query(`SELECT COALESCE(SUM(amount),0) AS a FROM ad_spend WHERE ${inCur('spent_on')}`)).rows[0]?.a);
    byChannel = (await query(`SELECT channel, COALESCE(SUM(amount),0) AS amount FROM ad_spend WHERE ${inCur('spent_on')} GROUP BY 1 ORDER BY amount DESC`)).rows.map((r) => ({ channel: r.channel, amount: num(r.amount) }));
  } catch { /* no ad_spend table */ }

  // Spend by business x channel. Unassigned is a row, not a gap.
  let byBrand = [];
  try {
    byBrand = (await query(`SELECT COALESCE(brand,'unassigned') AS brand, channel, COALESCE(SUM(amount),0) AS amount
      FROM ad_spend WHERE ${inCur('spent_on')} GROUP BY 1,2 ORDER BY 1, amount DESC`)).rows
      .map((r) => ({ brand: r.brand, channel: r.channel, amount: num(r.amount) }));
  } catch { /* brand column not there yet */ }

  // Leads trend — quote requests + signups per bucket.
  let leadSeries = [];
  try {
    leadSeries = (await query(`
      SELECT to_char(g, '${w.fmt}') AS label,
        (SELECT COUNT(*) FROM quotes q WHERE q.source='customer' AND date_trunc('${w.unit}', ${LT('q.created_at')}) = g) AS value
      FROM generate_series(${cs}, ${ce} - interval '1 ${w.unit}', interval '1 ${w.unit}') g
      ORDER BY g`)).rows.map((r) => ({ label: r.label, value: num(r.value) }));
  } catch {
    leadSeries = [];
  }

  let campaigns = [];
  try {
    campaigns = (await query(`SELECT channel, segment, subject, recipients, sent, created_at FROM campaign_log WHERE ${inCur('created_at')} ORDER BY created_at DESC LIMIT 10`)).rows.map((r) => ({ channel: r.channel, segment: r.segment, subject: r.subject, recipients: num(r.recipients), sent: num(r.sent), createdAt: r.created_at ? r.created_at.toISOString() : null }));
  } catch { /* no campaign_log table */ }

  // Revenue by channel (first-touch attribution on orders) → per-channel ROAS.
  let revByChannel = [];
  try {
    revByChannel = (await query(`
      SELECT COALESCE(NULLIF(source,''),'Direct') AS channel, COALESCE(SUM(total - COALESCE(hst,0) - COALESCE(vendor_subtotal,0)),0) AS revenue, COUNT(*) AS orders
        FROM orders WHERE ${SALE('orders')} AND ${inCur(LT('created_at'))}
       GROUP BY 1 ORDER BY revenue DESC`)).rows.map((r) => ({ channel: r.channel, revenue: num(r.revenue), orders: num(r.orders) }));
  } catch { /* source column not added yet */ }

  // Merge spend + revenue per channel for a ROAS table.
  const chMap = new Map();
  for (const c of byChannel) chMap.set(c.channel, { channel: c.channel, spend: c.amount, revenue: 0, orders: 0 });
  for (const r of revByChannel) {
    const e = chMap.get(r.channel) || { channel: r.channel, spend: 0, revenue: 0, orders: 0 };
    e.revenue = r.revenue; e.orders = r.orders; chMap.set(r.channel, e);
  }
  const channels = [...chMap.values()]
    .map((c) => ({ ...c, roas: c.spend > 0 ? c.revenue / c.spend : null }))
    .sort((a, b) => b.revenue - a.revenue || b.spend - a.spend);

  const leads = quoteRequests + signups;
  return {
    period, unit: w.unit,
    kpis: {
      leads, quoteRequests, signups, quotes, converted, invoicesPaid, adSpend, revenue,
      cpl: leads ? adSpend / leads : 0,
      cpa: invoicesPaid ? adSpend / invoicesPaid : 0,
      roas: adSpend > 0 ? revenue / adSpend : 0
    },
    byChannel, byBrand, revByChannel, channels, leadSeries, campaigns
  };
}

// ---- HST remittance ------------------------------------------------------
//
// HST charged on sales, less the input tax credits recorded against it — what is
// actually owed. Answers "how much of this money is not mine".
//
// BASIS. HST is charged on the SALE, so every figure here is dated to the order
// (`orders.created_at`, which for an invoice-raised sale is the invoice date) —
// not to when the money landed. That is what an accrual filer reports, and it is
// the same basis as the Revenue KPI beside it, so the two agree. The
// collected/owing split is shown because the cash position is a different
// question from the liability: tax is owed on a deposit sale from the day it was
// written, even though most of the money arrives on delivery.
//
// REFUNDS need no line of their own. A refund shrinks its order's `hst` in
// place, in the month of the original sale (see the refund model), so every
// total here is already net of anything handed back.
//
// CREDITS come from three places, all dated to the document (accrual, the same
// basis as the sales side): the tax on a supplier stock invoice, on an operating
// expense, and on ad spend. A credit counts only where somebody actually
// recorded one — `expenses.tax` is NULL until then, and null is not zero.
//
// `coverage` reports how much recorded spending still has no tax figure against
// it. Without that, a remittance that silently treats unreviewed spending as
// tax-free overstates what's owed and nothing on the screen would say so.
export async function hstRemittance(period = 'month') {
  if (!hasDb()) return null;
  if (!DASH_PERIODS.some((p) => p.key === period)) period = 'month';
  const w = dashWindow(period);
  const [cs, ce] = w.cur;

  // The unpaid share of an order's HST: the outstanding balance on its live
  // invoice times the order's tax fraction. An order with no live invoice behind
  // it has been settled, and contributes nothing.
  //
  // ONE invoice, not a SUM over them: one live invoice per order is the rule, and
  // if history ever left two, the newest wins rather than the two being added
  // together — same guard as balancesForOrders in lib/jobs.js. Summing would
  // report tax as uncollected twice over. GREATEST pins an overpaid invoice at
  // zero instead of letting it credit tax back.
  const OWING_HST = `
    GREATEST(COALESCE((
      SELECT (i.total - COALESCE((
                SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id
              ), 0)) * COALESCE(o.hst,0) / NULLIF(o.total,0)
        FROM invoices i
       WHERE i.order_id = o.id AND i.status IN ('open','partial')
       ORDER BY i.id DESC LIMIT 1
    ), 0), 0)`;

  const COLS = `
    COALESCE(SUM(COALESCE(o.hst,0) - COALESCE(o.vendor_hst,0)),0) AS charged,
    COALESCE(SUM(${OWING_HST}),0)                AS owing,
    COALESCE(SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0) AS sales,
    COUNT(*)                                     AS orders`;

  // The HST on OUR marketplace fees (commission and delivery service) is tax we collect from sellers by
  // deducting it at settlement, and it is ours to remit. A seller's own HST never appears here at all.
  const shape = (r, extraCharged = 0) => {
    const charged = num(r?.charged) + extraCharged;
    const owing = Math.min(charged, Math.max(0, num(r?.owing)));
    return {
      charged: round2(charged),
      owing: round2(owing),
      collected: round2(charged - owing),
      sales: round2(num(r?.sales)),
      orders: num(r?.orders)
    };
  };

  const YEAR_START = `date_trunc('year',${NOW})`;
  const YEAR_END = `${YEAR_START} + interval '1 year'`;

  // Two queries: the chosen window, and the calendar year broken into quarters.
  // The year-to-date figure is the quarters added up rather than a third query —
  // they cover exactly the same rows, so they cannot disagree.
  // Every input tax credit on record, whatever it was paid on. Unioned rather
  // than queried source by source, so a bucket can't gain one and lose another.
  // invoice_date / incurred_on / spent_on are DATE columns — unlike the sales
  // side there is no timezone to convert.
  const CREDITS = `
    SELECT invoice_date AS d, tax, 'stock' AS src FROM purchase_invoices
    UNION ALL SELECT incurred_on, tax, 'expenses' FROM expenses
      WHERE tax IS NOT NULL AND ${notMoneyOnlySql('expenses')}
    UNION ALL SELECT spent_on,    tax, 'ads'      FROM ad_spend WHERE tax IS NOT NULL`;
  const CREDIT_COLS = `
    COALESCE(SUM(tax) FILTER (WHERE src = 'stock'),0)    AS stock,
    COALESCE(SUM(tax) FILTER (WHERE src = 'expenses'),0) AS expenses,
    COALESCE(SUM(tax) FILTER (WHERE src = 'ads'),0)      AS ads`;

  // The finance tables self-provision on first write, so a shop that has never
  // recorded a credit has no tables to read. That has to look like "no credits
  // yet", not like a broken dashboard.
  const none = () => ({ rows: [] });
  const [cur, qs, curCredits, qCredits, cov, ms, mCredits] = await Promise.all([
    query(`SELECT ${COLS} FROM orders o
            WHERE ${SALE('o')} AND ${LT('o.created_at')} >= ${cs} AND ${LT('o.created_at')} < ${ce}`),
    query(`SELECT EXTRACT(QUARTER FROM ${LT('o.created_at')})::int AS q, ${COLS}
             FROM orders o
            WHERE ${SALE('o')} AND ${LT('o.created_at')} >= ${YEAR_START} AND ${LT('o.created_at')} < ${YEAR_END}
            GROUP BY 1 ORDER BY 1`),
    query(`SELECT ${CREDIT_COLS} FROM (${CREDITS}) c WHERE d >= ${cs} AND d < ${ce}`).catch(none),
    query(`SELECT EXTRACT(QUARTER FROM d)::int AS q, ${CREDIT_COLS}
             FROM (${CREDITS}) c WHERE d >= ${YEAR_START} AND d < ${YEAR_END}
            GROUP BY 1 ORDER BY 1`).catch(none),
    // How much of the year's recorded spending has had its tax looked at. Stock
    // invoices are always reviewed (the tax is confirmed at intake), so only the
    // two ledgers that can hold a NULL are counted.
    query(`SELECT
             COALESCE(SUM(amount),0)                             AS spend,
             COALESCE(SUM(amount) FILTER (WHERE tax IS NOT NULL),0) AS reviewed,
             COUNT(*) FILTER (WHERE tax IS NULL)                 AS unreviewed
           FROM (
             SELECT incurred_on AS d, amount, tax FROM expenses
             UNION ALL SELECT spent_on, amount, tax FROM ad_spend
           ) sp WHERE d >= ${YEAR_START} AND d < ${YEAR_END}`).catch(none),
    // The same year again, month by month: the same rows as the quarters, so each quarter's months add up to it.
    query(`SELECT EXTRACT(MONTH FROM ${LT('o.created_at')})::int AS m, ${COLS}
             FROM orders o
            WHERE ${SALE('o')} AND ${LT('o.created_at')} >= ${YEAR_START} AND ${LT('o.created_at')} < ${YEAR_END}
            GROUP BY 1 ORDER BY 1`),
    query(`SELECT EXTRACT(MONTH FROM d)::int AS m, ${CREDIT_COLS}
             FROM (${CREDITS}) c WHERE d >= ${YEAR_START} AND d < ${YEAR_END}
            GROUP BY 1 ORDER BY 1`).catch(none)
  ]);

  const mktTax = async (sql) => {
    try { return (await query(sql)).rows; } catch { return []; }
  };
  const mktCurRows = await mktTax(`SELECT COALESCE(-SUM(amount_cents),0) / 100.0 AS h FROM vendor_ledger
      WHERE kind = 'hst_on_fees' AND ${LT('at')} >= ${cs} AND ${LT('at')} < ${ce}`);
  const mktQRows = await mktTax(`SELECT EXTRACT(QUARTER FROM ${LT('at')})::int AS q, COALESCE(-SUM(amount_cents),0) / 100.0 AS h
      FROM vendor_ledger WHERE kind = 'hst_on_fees' AND ${LT('at')} >= ${YEAR_START} AND ${LT('at')} < ${YEAR_END} GROUP BY 1`);
  const mktByQ = new Map(mktQRows.map((r) => [Number(r.q), num(r.h)]));
  const mktMRows = await mktTax(`SELECT EXTRACT(MONTH FROM ${LT('at')})::int AS m, COALESCE(-SUM(amount_cents),0) / 100.0 AS h
      FROM vendor_ledger WHERE kind = 'hst_on_fees' AND ${LT('at')} >= ${YEAR_START} AND ${LT('at')} < ${YEAR_END} GROUP BY 1`);
  const mktByM = new Map(mktMRows.map((r) => [Number(r.m), num(r.h)]));

  const creditsOf = (r) => {
    const stock = round2(num(r?.stock)), expenses = round2(num(r?.expenses)), ads = round2(num(r?.ads));
    return { stock, expenses, ads, total: round2(stock + expenses + ads) };
  };
  const byQCredits = new Map(qCredits.rows.map((r) => [Number(r.q), creditsOf(r)]));

  const nowRow = (await query(`SELECT EXTRACT(QUARTER FROM ${NOW})::int AS q, EXTRACT(MONTH FROM ${NOW})::int AS m, EXTRACT(YEAR FROM ${NOW})::int AS y`)).rows[0] || {};
  const thisQuarter = Number(nowRow.q) || 1;
  const year = Number(nowRow.y) || new Date().getFullYear();
  const Q_LABELS = ['Jan–Mar', 'Apr–Jun', 'Jul–Sep', 'Oct–Dec'];
  const byQ = new Map(qs.rows.map((r) => [Number(r.q), shape(r, mktByQ.get(Number(r.q)) || 0)]));

  // Quarters up to the one we're in. A quarter with no sales still prints, so a
  // gap reads as a quiet quarter rather than as missing data; a quarter that
  // hasn't started doesn't, and the current one is flagged so a part-period
  // total is never mistaken for a finished one.
  const NO_CREDITS = { stock: 0, expenses: 0, ads: 0, total: 0 };
  const quarters = [];
  for (let q = 1; q <= thisQuarter; q++) {
    const b = byQ.get(q) || shape({}, mktByQ.get(q) || 0);
    const c = byQCredits.get(q) || NO_CREDITS;
    quarters.push({
      quarter: `Q${q}`, label: Q_LABELS[q - 1], ...b,
      credits: c, net: round2(b.charged - c.total),
      inProgress: q === thisQuarter
    });
  }
  const M_LABELS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const byM = new Map(ms.rows.map((r) => [Number(r.m), shape(r, mktByM.get(Number(r.m)) || 0)]));
  const byMCredits = new Map(mCredits.rows.map((r) => [Number(r.m), creditsOf(r)]));
  const thisMonth = Number(nowRow.m) || 1;
  const months = [];
  for (let m = 1; m <= thisMonth; m++) {
    const b = byM.get(m) || shape({}, mktByM.get(m) || 0);
    const c = byMCredits.get(m) || NO_CREDITS;
    months.push({ month: m, label: M_LABELS[m - 1], ...b, credits: c, net: round2(b.charged - c.total), inProgress: m === thisMonth });
  }
  const yearToDate = quarters.reduce((a, q) => ({
    charged: round2(a.charged + q.charged),
    owing: round2(a.owing + q.owing),
    collected: round2(a.collected + q.collected),
    sales: round2(a.sales + q.sales),
    orders: a.orders + q.orders,
    credits: {
      stock: round2(a.credits.stock + q.credits.stock),
      expenses: round2(a.credits.expenses + q.credits.expenses),
      ads: round2(a.credits.ads + q.credits.ads),
      total: round2(a.credits.total + q.credits.total)
    },
    net: round2(a.net + q.net)
  }), { charged: 0, owing: 0, collected: 0, sales: 0, orders: 0, credits: { ...NO_CREDITS }, net: 0 });

  // Recorded spending with no tax figure against it. A high number here is the
  // difference between "we owe this" and "we owe at most this".
  const covRow = cov.rows[0] || {};
  const spend = round2(num(covRow.spend));
  const reviewed = round2(num(covRow.reviewed));
  const coverage = {
    spend, reviewed,
    unreviewedRows: num(covRow.unreviewed),
    pct: spend > 0 ? Math.round((reviewed / spend) * 100) : 100
  };

  return {
    period,
    periodLabel: (DASH_PERIODS.find((p) => p.key === period) || {}).label || '',
    year,
    current: (() => {
      const b = shape(cur.rows[0], num(mktCurRows[0]?.h));
      const c = creditsOf(curCredits.rows[0]);
      return { ...b, credits: c, net: round2(b.charged - c.total) };
    })(),
    yearToDate,
    quarters,
    months,
    coverage,
    rate: HST_RATE
  };
}


// Consolidated reports (Reports tab): period revenue, realized margin, sales by
// category, top models, salvage, monthly trend, and the inventory snapshot.
export async function reportsData() {
  if (!hasDb()) return null;

  const per = (await query(`
    SELECT
      COALESCE(SUM(total - COALESCE(vendor_subtotal,0) - COALESCE(vendor_hst,0)) FILTER (WHERE date_trunc('month',created_at)=date_trunc('month',now())),0) AS this_month,
      COALESCE(SUM(total - COALESCE(vendor_subtotal,0) - COALESCE(vendor_hst,0)) FILTER (WHERE date_trunc('month',created_at)=date_trunc('month',now()) - interval '1 month'),0) AS last_month,
      COALESCE(SUM(total) FILTER (WHERE created_at >= date_trunc('year',now())),0) AS ytd,
      COALESCE(SUM(total - COALESCE(vendor_subtotal,0) - COALESCE(vendor_hst,0)),0) AS all_time,
      COUNT(*) FILTER (WHERE date_trunc('month',created_at)=date_trunc('month',now())) AS this_month_orders
      FROM orders WHERE ${SALE('orders')}
  `)).rows[0] || {};

  const marg = (await query(`
    SELECT COALESCE(SUM(oi.price),0) AS sold_value, COALESCE(SUM(p.cost),0) AS cost,
           COUNT(*) AS units, COUNT(p.cost) AS units_with_cost
      FROM order_items oi JOIN orders o ON o.id=oi.order_id
      LEFT JOIN products p ON p.sku=oi.sku
     WHERE ${SALE('o')} AND oi.vendor_id IS NULL
  `)).rows[0] || {};

  const byCategory = (await query(`
    SELECT COALESCE(p.category,'Other') AS category, COUNT(*) AS units,
           COALESCE(SUM(oi.price),0) AS revenue, COALESCE(SUM(p.cost),0) AS cost
      FROM order_items oi JOIN orders o ON o.id=oi.order_id
      LEFT JOIN products p ON p.sku=oi.sku
     WHERE ${SALE('o')} AND oi.vendor_id IS NULL
     GROUP BY 1 ORDER BY revenue DESC
  `)).rows.map((r) => ({ category: r.category, units: Number(r.units), revenue: Number(r.revenue), cost: Number(r.cost), profit: Number(r.revenue) - Number(r.cost) }));

  const topModels = (await query(`
    SELECT oi.title, COUNT(*) AS qty, COALESCE(SUM(oi.price),0) AS revenue
      FROM order_items oi JOIN orders o ON o.id=oi.order_id
     WHERE ${SALE('o')} AND oi.vendor_id IS NULL
     GROUP BY oi.title ORDER BY qty DESC, revenue DESC LIMIT 10
  `)).rows.map((r) => ({ title: r.title, qty: Number(r.qty), revenue: Number(r.revenue) }));

  const revenueByMonth = (await query(`
    SELECT to_char(date_trunc('month', created_at),'YYYY-MM') AS month, COALESCE(SUM(total - COALESCE(vendor_subtotal,0) - COALESCE(vendor_hst,0)),0) AS revenue
      FROM orders WHERE ${SALE('orders')} GROUP BY 1 ORDER BY 1 DESC LIMIT 12
  `)).rows.map((r) => ({ month: r.month, revenue: Number(r.revenue) })).reverse();

  let salvage = { disposed: 0, revenue: 0, cost: 0 };
  try {
    const s = (await query(`SELECT COUNT(*) AS disposed, COALESCE(SUM(sale_price),0) AS revenue, COALESCE(SUM(cost),0) AS cost FROM salvage_units WHERE status='disposed'`)).rows[0] || {};
    salvage = { disposed: Number(s.disposed), revenue: Number(s.revenue), cost: Number(s.cost) };
  } catch { /* salvage table not migrated yet */ }

  const soldValue = Number(marg.sold_value), realizedCost = Number(marg.cost);
  return {
    revenue: {
      thisMonth: Number(per.this_month), lastMonth: Number(per.last_month),
      ytd: Number(per.ytd), allTime: Number(per.all_time), thisMonthOrders: Number(per.this_month_orders)
    },
    realized: {
      soldValue, cost: realizedCost, profit: soldValue - realizedCost,
      marginPct: soldValue > 0 ? ((soldValue - realizedCost) / soldValue) * 100 : 0,
      units: Number(marg.units), unitsWithCost: Number(marg.units_with_cost)
    },
    byCategory, topModels, revenueByMonth, salvage,
    inventory: await inventoryFinancials()
  };
}

// Lightweight contact list for autofill (name/email/phone only).
export async function customerContacts() {
  if (!hasDb()) return [];
  const { rows } = await query(
    `SELECT name, email, phone FROM users WHERE email IS NOT NULL ORDER BY created_at DESC LIMIT 1000`
  );
  return rows.map((r) => ({ name: r.name || '', email: r.email || '', phone: r.phone || '' }));
}

// Full customer database: every registered user with their purchase rollups.
export async function customerList() {
  if (!hasDb()) return [];
  const { rows } = await query(`
    SELECT u.id, u.name, u.email, u.phone, u.role, u.member_status, u.business_name, u.created_at,
           COUNT(o.id)       FILTER (WHERE ${SALE('o')}) AS orders,
           COALESCE(SUM(o.total) FILTER (WHERE ${SALE('o')}), 0) AS spent,
           MAX(o.created_at) FILTER (WHERE ${SALE('o')}) AS last_order
      FROM users u
      LEFT JOIN orders o ON o.user_id = u.id
     GROUP BY u.id
     ORDER BY spent DESC, u.created_at DESC
  `);
  return rows.map((r) => ({
    id: r.id, name: r.name, email: r.email, phone: r.phone, role: r.role,
    memberStatus: r.member_status, business: r.business_name,
    createdAt: r.created_at ? r.created_at.toISOString() : null,
    orders: Number(r.orders), spent: Number(r.spent),
    lastOrder: r.last_order ? r.last_order.toISOString() : null
  }));
}

// ---- Where the sales came from -------------------------------------------
//
// Who sent us the business: walk-ins, the website, referrals — and, where a
// person sent the lead, their name. Read from ORDERS, not invoices, for two
// reasons: revenue lives on orders (so this table agrees with the Revenue KPI
// on the same screen, to the cent), and a storefront sale has no manual invoice
// anybody typed an answer into — checkout stamps its own 'website'.
//
// It lives in this file so it shares the dashboard's `SALE` predicate and window
// arithmetic rather than copying them. `SALE` is deliberately duplicated across
// the four files listed in CLAUDE.md; a fifth copy for a panel that sits ON the
// sales dashboard would be a copy that could disagree with the figure directly
// above it.
//
// UNRECORDED IS A ROW, NOT A GAP. A sale nobody answered for is reported as
// "Not recorded" with its revenue, because the number that matters when this is
// switched on is how much of the month is still unexplained — a report that
// quietly showed only the marked sales would read as complete on its first day,
// when it covers almost nothing.
export async function leadReport(period = 'month') {
  if (!hasDb()) return null;
  if (!DASH_PERIODS.some((p) => p.key === period)) period = 'month';
  const w = dashWindow(period);
  const [cs, ce] = w.cur;
  const inCur = (lt) => `${lt} >= ${cs} AND ${lt} < ${ce}`;

  // Pre-tax, exactly as the Revenue KPI is: HST was never the shop's money.
  const REV = 'COALESCE(SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0)';
  const WHERE = `WHERE ${SALE('o')} AND ${inCur(LT('o.created_at'))}`;

  let bySource = [], bySender = [];
  try {
    bySource = (await query(`
      SELECT o.lead_source AS src, COUNT(*) AS orders, ${REV} AS revenue
        FROM orders o ${WHERE}
       GROUP BY 1 ORDER BY revenue DESC`)).rows.map((r) => ({
      key: r.src || null,
      // An answer recorded before a source was renamed (or typed by an importer)
      // still prints as itself rather than vanishing into "Not recorded" — the
      // row exists, we just have no label for it.
      label: leadSourceLabel(r.src) || (r.src ? String(r.src) : 'Not recorded'),
      known: !!r.src,
      orders: num(r.orders),
      revenue: num(r.revenue)
    }));
  } catch (e) {
    // Almost always the column not being provisioned yet (a deploy without the
    // migration), which is what the panel offers to fix. Logged rather than
    // silently swallowed so a real query fault is findable.
    console.error('leadReport failed', e.message);
    return null;
  }

  try {
    // Grouped on the FOLDED name, displayed as the spelling used most often.
    // The field is free text with a datalist that suggests but cannot constrain,
    // so "Dave Mitchell" on Monday and "dave mitchell" on Tuesday are one person
    // — grouping on the raw string splits their revenue in half and shows the
    // owner two referrers who each sent half the work, which is the one number
    // this panel exists to get right. mode() picks the winning spelling; the
    // count tiebreak is arbitrary but stable, and any spelling of a name is a
    // better label than a lowercased one.
    bySender = (await query(`
      SELECT mode() WITHIN GROUP (ORDER BY o.lead_by) AS name,
             COUNT(*) AS orders, ${REV} AS revenue,
             ARRAY_AGG(DISTINCT o.lead_source) FILTER (WHERE o.lead_source IS NOT NULL) AS sources
        FROM orders o ${WHERE} AND COALESCE(o.lead_by,'') <> ''
       GROUP BY lower(btrim(o.lead_by)) ORDER BY revenue DESC`)).rows.map((r) => ({
      name: r.name,
      orders: num(r.orders),
      revenue: num(r.revenue),
      sources: (r.sources || []).map((k) => leadSourceLabel(k) || k)
    }));
  } catch { bySender = []; }

  const orders = bySource.reduce((a, r) => a + r.orders, 0);
  const revenue = round2(bySource.reduce((a, r) => a + r.revenue, 0));
  const unrecorded = bySource.find((r) => !r.known) || { orders: 0, revenue: 0 };
  return {
    period,
    bySource,
    bySender,
    totals: {
      orders,
      revenue,
      unrecordedOrders: unrecorded.orders,
      unrecordedRevenue: round2(unrecorded.revenue),
      // What share of the period somebody actually answered for. This is the
      // number that says whether the rest of the table can be trusted yet.
      coverage: orders ? ((orders - unrecorded.orders) / orders) * 100 : 0
    },
    // Offered to the view so a source with no sales in the period still reads as
    // a zero rather than being absent — the owner asked "how many walk-ins",
    // and nothing is a real answer to that.
    allSources: Object.entries(LEAD_SOURCES).map(([key, label]) => ({ key, label }))
  };
}


// ── The sales team scorecard ────────────────────────────────────────────────
//
// Who CLOSED it (orders.sales_rep), who SENT it (orders.lead_by), and the two
// together. LEAD REVENUE belongs to whoever SENT the sale — every sale whose
// sent-by name is that person, whoever closed it. A sale Roushi sent and Bishakha
// closed is Bishakha's closed revenue and Roushi's lead revenue, and is neither
// of Bishakha's lead revenue. (An earlier cut counted only leads a rep both sent
// AND closed, which left most of what a rep generates uncredited.)
//
// REVENUE IS PRE-TAX, exactly as the Revenue KPI beside it, so the rep rows plus
// the Unassigned row add back to that figure. (The panel this replaced summed
// the taxed total, which is why it never agreed with the KPI.)
//
// UNASSIGNED IS A ROW, NOT A GAP. Storefront checkouts and invoices raised
// before reps were stamped carry no rep; leaving them out would make the team
// look like the whole business. Same rule as "Not recorded" on lead sources.
//
// Quotas are always judged against THIS calendar month whatever period the page
// is showing — a quota is a monthly number and "this week" against it is noise.
// `ownSales` / `ownRevenue` hold LEAD sales and revenue: sales that came from this
// person's leads, closed by anyone. (The names predate that being settled.)
// `gross` / `ownGross` are the same revenue WITH HST, shown beside the pre-tax figure.
const emptyAgg = () => ({ sales: 0, revenue: 0, gross: 0, ownSales: 0, ownRevenue: 0, ownGross: 0 });
const addTo = (a, n, rev, gross) => { a.sales += n; a.revenue += rev; a.gross += gross; };

// Which rep is the person looking at the page? Sales are credited by the NAME on
// the account that raised the invoice, so the name is the link. Tried in order:
// the account name exactly; then as a first name ("Roushi" for "Roushi Sharaf") if
// it is unambiguous; then what their own invoices were stamped with. Returns ''
// when nobody matches — better no card than somebody else's quota.
async function resolveViewerRep(viewer, repKeys) {
  if (!viewer) return '';
  const byName = repKey(viewer.name);
  if (byName && repKeys.includes(byName)) return byName;
  const first = byName ? leadOwner(byName, repKeys) : '';
  if (first) return first;
  if (!viewer.email) return '';
  try {
    const r = await query(
      `SELECT mode() WITHIN GROUP (ORDER BY created_by_name) AS n
         FROM invoices WHERE lower(created_by) = lower($1) AND COALESCE(created_by_name,'') <> ''`, [viewer.email]);
    const k = repKey(r.rows[0]?.n);
    return k && repKeys.includes(k) ? k : '';
  } catch { return ''; }
}

export async function repScorecard(period = 'month', viewer = null) {
  if (!hasDb()) return null;
  if (!DASH_PERIODS.some((p) => p.key === period)) period = 'month';
  try { await ensureRepColumns(); } catch { /* read-only role: the queries below will say so */ }

  const w = dashWindow(period);
  const [cs, ce] = w.cur;
  const REV = 'COALESCE(SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0)';
  const lt = LT('o.created_at');
  const RK = "lower(btrim(regexp_replace(COALESCE(o.sales_rep,''), '\\s+', ' ', 'g')))";
  const LK = "lower(btrim(regexp_replace(COALESCE(o.lead_by,''), '\\s+', ' ', 'g')))";
  const [tS, tE] = dashWindow('today').cur;
  const [wS, wE] = dashWindow('week').cur;
  const [mS, mE] = dashWindow('month').cur;
  const inW = (a, b) => `${lt} >= ${a} AND ${lt} < ${b}`;

  const team = await listReps();
  const [byPair, windows, clock, quoteRows] = await Promise.all([
    query(`
      SELECT ${RK} AS rk, mode() WITHIN GROUP (ORDER BY o.sales_rep) AS rname,
             ${LK} AS lk, mode() WITHIN GROUP (ORDER BY o.lead_by) AS lname,
             COUNT(*) AS n, ${REV} AS rev, COALESCE(SUM(o.total - COALESCE(o.vendor_subtotal,0) - COALESCE(o.vendor_hst,0)),0) AS gross
        FROM orders o WHERE ${SALE('o')} AND ${inW(cs, ce)} GROUP BY 1, 3`),
    query(`
      SELECT ${RK} AS rk, mode() WITHIN GROUP (ORDER BY o.sales_rep) AS rname, ${LK} AS lk,
             COUNT(*) FILTER (WHERE ${inW(tS, tE)}) AS tn,
             COALESCE(SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)) FILTER (WHERE ${inW(tS, tE)}),0) AS trev,
             COUNT(*) FILTER (WHERE ${inW(wS, wE)}) AS wn,
             COALESCE(SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)) FILTER (WHERE ${inW(wS, wE)}),0) AS wrev,
             COUNT(*) FILTER (WHERE ${inW(mS, mE)}) AS mn,
             COALESCE(SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)) FILTER (WHERE ${inW(mS, mE)}),0) AS mrev
        FROM orders o WHERE ${SALE('o')} AND ${lt} >= LEAST(${wS}, ${mS}) AND ${lt} < GREATEST(${wE}, ${mE})
       GROUP BY 1, 3`),
    query(`SELECT to_char(${NOW}, 'YYYY-MM-DD') AS today, EXTRACT(day FROM ${NOW})::int AS d,
                  EXTRACT(day FROM (date_trunc('month', ${NOW}) + interval '1 month - 1 day'))::int AS dim,
                  trim(to_char(${NOW}, 'FMMonth YYYY')) AS label`),
    query(`
      SELECT lower(btrim(regexp_replace(COALESCE(sales_rep,''), '\\s+', ' ', 'g'))) AS rk,
             COUNT(*) AS total,
             COUNT(*) FILTER (WHERE status IN ('accepted','converted')) AS won,
             COUNT(*) FILTER (WHERE status IN ('void','expired')) AS lost,
             COUNT(*) FILTER (WHERE status = 'open') AS open
        FROM quotes WHERE ${LT('created_at')} >= ${cs} AND ${LT('created_at')} < ${ce} GROUP BY 1`)
      .catch(() => ({ rows: [] }))
  ]);

  // Everyone on the team list, plus anyone who has closed a sale or holds a quota.
  const names = new Map(); // key -> display name
  for (const n of team) if (repKey(n)) names.set(repKey(n), n);
  for (const r of [...byPair.rows, ...windows.rows]) if (r.rk && !names.has(r.rk)) names.set(r.rk, r.rname || r.rk);
  const monthStart = firstOfMonth(clock.rows[0].today);
  const quotas = await quotasFor(monthStart);
  for (const [k, q] of quotas.map) if (!names.has(k)) names.set(k, q.name);
  const repKeys = [...names.keys()];
  const unlisted = [...new Set([...byPair.rows, ...windows.rows].filter((r) => r.rk && !team.some((n) => repKey(n) === r.rk)).map((r) => r.rname || r.rk))];

  // ── the period scorecard
  const perRep = new Map(); const unassigned = emptyAgg(); const total = emptyAgg();
  const gens = new Map();
  for (const r of byPair.rows) {
    const n = Number(r.n), rev = Number(r.rev), gross = Number(r.gross);
    addTo(total, n, rev, gross);
    if (r.rk) { if (!perRep.has(r.rk)) perRep.set(r.rk, emptyAgg()); addTo(perRep.get(r.rk), n, rev, gross); }
    else addTo(unassigned, n, rev, gross);
    // Lead credit goes to the SENDER, whoever closed it — including a sale that
    // has no closing rep recorded at all.
    const owner = leadOwner(r.lk, repKeys);
    if (owner) {
      if (!perRep.has(owner)) perRep.set(owner, emptyAgg());
      const a = perRep.get(owner); a.ownSales += n; a.ownRevenue += rev; a.ownGross += gross;
      total.ownSales += n; total.ownRevenue += rev; total.ownGross += gross;
    }
    if (r.lk) {
      if (!gens.has(r.lk)) gens.set(r.lk, { key: r.lk, name: r.lname || r.lk, sales: 0, revenue: 0, gross: 0, closers: new Map() });
      const g = gens.get(r.lk); g.sales += n; g.revenue += rev; g.gross += gross;
      const cname = r.rk ? (names.get(r.rk) || r.rname) : 'No rep recorded';
      g.closers.set(cname, (g.closers.get(cname) || 0) + n);
    }
  }
  const qmap = new Map(quoteRows.rows.map((q) => [q.rk, q]));
  const quoteOf = (k) => {
    const q = qmap.get(k); if (!q) return { total: 0, won: 0, lost: 0, open: 0, winRate: null };
    const won = Number(q.won), lost = Number(q.lost);
    return { total: Number(q.total), won, lost, open: Number(q.open), winRate: won + lost ? (won / (won + lost)) * 100 : null };
  };
  // Someone who has left is still matched above (their past sales and leads stay
  // theirs) but only gets a row while there is something in it.
  const listed = new Set(team.map(repKey));
  const targeted = (k) => {
    const q = quotas.map.get(k);
    return !!q && [q.revenue, q.sales, q.ownRevenue, q.ownSales].some((v) => v != null);
  };
  const reps = repKeys.filter((k) => listed.has(k) || targeted(k) || perRep.has(k) || qmap.has(k)).map((k) => {
    const a = perRep.get(k) || emptyAgg();
    return { key: k, name: names.get(k), ...a, avg: a.sales ? a.revenue / a.sales : 0,
             quotes: quoteOf(k) };
  }).sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name));
  const leadGens = [...gens.values()].map((g) => ({
    key: g.key, name: g.name, sales: g.sales, revenue: round2(g.revenue), gross: round2(g.gross), isRep: repKeys.some((k) => isOwnLead(k, g.key, repKeys)),
    closers: [...g.closers.entries()].map(([name, sales]) => ({ name, sales })).sort((a, b) => b.sales - a.sales)
  })).sort((a, b) => b.revenue - a.revenue);

  // ── today / this week / this month, per rep (independent of the period)
  const win = new Map(); const winTotal = { t: [0, 0], w: [0, 0], m: [0, 0] };
  const monthOwn = new Map();
  for (const r of windows.rows) {
    const k = r.rk || '';
    if (!win.has(k)) win.set(k, { t: [0, 0], w: [0, 0], m: [0, 0] });
    const x = win.get(k);
    x.t[0] += Number(r.tn); x.t[1] += Number(r.trev); x.w[0] += Number(r.wn); x.w[1] += Number(r.wrev); x.m[0] += Number(r.mn); x.m[1] += Number(r.mrev);
    winTotal.t[0] += Number(r.tn); winTotal.w[0] += Number(r.wn); winTotal.m[0] += Number(r.mn);
    winTotal.t[1] += Number(r.trev); winTotal.w[1] += Number(r.wrev); winTotal.m[1] += Number(r.mrev);
    const owner = leadOwner(r.lk, repKeys);
    if (owner) {
      const o = monthOwn.get(owner) || { n: 0, rev: 0 }; o.n += Number(r.mn); o.rev += Number(r.mrev); monthOwn.set(owner, o);
    }
  }
  const pack = (x) => ({ today: { sales: x.t[0], revenue: round2(x.t[1]) }, week: { sales: x.w[0], revenue: round2(x.w[1]) }, month: { sales: x.m[0], revenue: round2(x.m[1]) } });
  const none = { t: [0, 0], w: [0, 0], m: [0, 0] };
  const windowRows = repKeys.map((k) => ({ key: k, name: names.get(k), ...pack(win.get(k) || none) }))
    .sort((a, b) => b.month.revenue - a.month.revenue || a.name.localeCompare(b.name));

  // ── quota progress, this month
  const { d, dim, label } = clock.rows[0];
  const pace = d / dim;
  const soldThisMonth = (k) => (win.get(k) || none).m[0] > 0 || (monthOwn.get(k)?.n || 0) > 0;
  const quotaRows = repKeys.filter((k) => listed.has(k) || targeted(k) || soldThisMonth(k)).map((k) => {
    const q = quotas.map.get(k) || null;
    const m = (win.get(k) || none).m; const o = monthOwn.get(k) || { n: 0, rev: 0 };
    const actual = { revenue: m[1], sales: m[0], ownRevenue: o.rev, ownSales: o.n };
    const st = q ? {
      revenue: standing(actual.revenue, q.revenue, pace), sales: standing(actual.sales, q.sales, pace),
      ownRevenue: standing(actual.ownRevenue, q.ownRevenue, pace), ownSales: standing(actual.ownSales, q.ownSales, pace)
    } : null;
    return { key: k, name: names.get(k), quota: q, actual, standing: st };
  });

  return {
    period, reps, unassigned, totals: total, leadGens, unlisted, team,
    me: await resolveViewerRep(viewer, repKeys),
    windows: { reps: windowRows, unassigned: pack(win.get('') || none), total: pack(winTotal) },
    quota: { ready: quotas.ok, label, monthStart, day: d, daysInMonth: dim, pace, rows: quotaRows }
  };
}


// Daily sales per closing rep, with LEAD credit already resolved to the sender — the one feed
// behind the trend and comparison charts. Everything else (day/week/month
// bucketing, "this week vs last week", month-against-month) is arithmetic on
// these rows done in the browser (lib/rep-periods.js), so changing the filters
// costs no round trip and the server has one query to get right.
//
// Same basis as the scorecard: SALE orders, pre-tax, dated in Toronto time.
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
export async function repDaily({ from, to } = {}) {
  if (!hasDb()) return null;
  try { await ensureRepColumns(); } catch { /* read-only role */ }
  const today = (await query(`SELECT to_char(${NOW}, 'YYYY-MM-DD') AS t`)).rows[0].t;
  const tomorrow = (await query(`SELECT to_char(${NOW} + interval '1 day', 'YYYY-MM-DD') AS t`)).rows[0].t;
  if (!to || !ISO_DAY.test(to)) to = tomorrow;
  if (!from || !ISO_DAY.test(from)) from = (await query(`SELECT to_char(date_trunc('month', ${NOW}) - interval '11 months', 'YYYY-MM-DD') AS t`)).rows[0].t;
  if (from >= to) throw new Error('from must be before to');
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 800) throw new Error('That range is too long.');

  const lt = LT('o.created_at');
  const RK = "lower(btrim(regexp_replace(COALESCE(o.sales_rep,''), '\\s+', ' ', 'g')))";
  const LK = "lower(btrim(regexp_replace(COALESCE(o.lead_by,''), '\\s+', ' ', 'g')))";
  const [res, team] = await Promise.all([
    query(`
      SELECT to_char((${lt})::date, 'YYYY-MM-DD') AS d, ${RK} AS rk, mode() WITHIN GROUP (ORDER BY o.sales_rep) AS rname,
             ${LK} AS lk, COUNT(*) AS n, COALESCE(SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0) AS rev
        FROM orders o WHERE ${SALE('o')} AND ${lt} >= $1::date AND ${lt} < $2::date
       GROUP BY 1, 2, 4`, [from, to]),
    listReps()
  ]);

  const names = new Map();
  for (const n of team) if (repKey(n)) names.set(repKey(n), n);
  for (const r of res.rows) if (r.rk && !names.has(r.rk)) names.set(r.rk, r.rname || r.rk);
  const keys = [...names.keys()];
  const byDay = new Map();
  for (const r of res.rows) {
    const k = `${r.d}|${r.rk}`;
    const row = byDay.get(k) || { d: r.d, rep: r.rk, sales: 0, revenue: 0, ownSales: 0, ownRevenue: 0 };
    const n = Number(r.n), rev = Number(r.rev);
    row.sales += n; row.revenue += rev;
    byDay.set(k, row);
    // Lead credit lands on the SENDER's row for that day, which may be a day they
    // closed nothing — so the row can carry lead figures and zero sales.
    const owner = leadOwner(r.lk, keys);
    if (owner) {
      const ok = `${r.d}|${owner}`;
      const orow = byDay.get(ok) || { d: r.d, rep: owner, sales: 0, revenue: 0, ownSales: 0, ownRevenue: 0 };
      orow.ownSales += n; orow.ownRevenue += rev;
      byDay.set(ok, orow);
    }
  }
  const rows = [...byDay.values()].map((r) => ({ ...r, revenue: round2(r.revenue), ownRevenue: round2(r.ownRevenue) }))
    .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  return { today, from, to, reps: keys.map((k) => ({ key: k, name: names.get(k) })), rows };
}


// ── One row per sale, with its gross profit ─────────────────────────────────
//
// THE one definition behind the commission cards, the company card and the
// month-by-day chart, so they cannot disagree: unit lines at price less cost,
// plus credit lines (discounts, trade-ins), less a checkout coupon. A consigned
// unit's cost is measured BEFORE tax (cost / 1.13), exactly as the Daily P&L does
// (owner, 2026-11-10). `where` is SQL over `o`; its parameters are `params`.
async function profitRows(where, params) {
  const consigned = [...(await consignedSkus())];
  const lt = LT('o.created_at');
  const RK = "lower(btrim(regexp_replace(COALESCE(o.sales_rep,''), '\\s+', ' ', 'g')))";
  const COST = preTaxCostSql('oi.sku', 'COALESCE(oi.cost, p.cost)', `$${params.length + 1}`);
  const { rows } = await query(`
    SELECT o.id, o.order_number, to_char(${lt}, 'YYYY-MM-DD') AS day, to_char(${lt}, 'HH12:MI AM') AS at,
           ${RK} AS rk, o.sales_rep AS rname,
           COALESCE(SUM(oi.price - ${COST}) FILTER (WHERE COALESCE(oi.kind,'unit') = 'unit' AND COALESCE(oi.cost, p.cost) IS NOT NULL), 0)
             + COALESCE(SUM(oi.price) FILTER (WHERE oi.kind IN ('discount','trade_in')), 0)
             - COALESCE(MAX(o.discount), 0) AS gp,
           MAX(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)) AS rev,
           MAX(o.total - COALESCE(o.vendor_subtotal,0) - COALESCE(o.vendor_hst,0)) AS rev_tax,
           COUNT(*) FILTER (WHERE COALESCE(oi.kind,'unit') = 'unit')::int AS units,
           COUNT(*) FILTER (WHERE COALESCE(oi.kind,'unit') = 'unit' AND oi.sku IS NOT NULL AND COALESCE(oi.cost, p.cost) IS NULL)::int AS missing
      FROM orders o
      LEFT JOIN order_items oi ON oi.order_id = o.id AND oi.vendor_id IS NULL
      LEFT JOIN products p ON p.sku = oi.sku
     WHERE ${SALE('o')} AND ${where}
     GROUP BY o.id ORDER BY o.created_at, o.id`, [...params, consigned]);
  return rows;
}

// What is behind each sale on the owner's card: who bought it, how it is going
// out, what is still owed, where the lead came from, and every line with its own
// cost and profit. Cost-bearing, so only ever called for an admin.
async function saleDetails(ids) {
  const out = new Map();
  if (!ids.length) return out;
  const consigned = [...(await consignedSkus())];
  const COST = preTaxCostSql('oi.sku', 'COALESCE(oi.cost, p.cost)', '$2');
  const [orders, invoices, lines] = await Promise.all([
    // to_jsonb: the lead columns are added at runtime and may not exist yet.
    query('SELECT o.id, to_jsonb(o) AS j FROM orders o WHERE o.id = ANY($1::int[])', [ids]),
    query(`SELECT DISTINCT ON (i.order_id) i.order_id, i.number, i.status, i.total,
                  (SELECT COALESCE(SUM(p.amount),0) FROM invoice_payments p WHERE p.invoice_id = i.id) AS paid,
                  (SELECT string_agg(DISTINCT p.method, ',') FROM invoice_payments p WHERE p.invoice_id = i.id) AS methods
             FROM invoices i WHERE i.order_id = ANY($1::int[]) AND i.status <> 'void'
            ORDER BY i.order_id, i.id DESC`, [ids]),
    query(`SELECT oi.order_id, oi.title, oi.sku, oi.price, COALESCE(oi.kind,'unit') AS kind, ${COST} AS cost
             FROM order_items oi LEFT JOIN products p ON p.sku = oi.sku
            WHERE oi.order_id = ANY($1::int[]) AND oi.vendor_id IS NULL ORDER BY oi.id`, [ids, consigned])
  ]);
  const inv = new Map(invoices.rows.map((r) => [r.order_id, r]));
  for (const { id, j } of orders.rows) {
    const i = inv.get(id);
    const owing = i && ['open', 'partial'].includes(i.status) ? round2(Math.max(0, Number(i.total) - Number(i.paid))) : 0;
    const mine = lines.rows.filter((l) => l.order_id === id).map((l) => {
      const price = round2(Number(l.price) || 0);
      const unit = l.kind === 'unit';
      const cost = unit && l.cost != null ? round2(Number(l.cost)) : null;
      // null profit = this line is not part of gross profit (a service), or its cost is missing.
      const profit = unit ? (cost == null ? null : round2(price - cost)) : (l.kind === 'discount' || l.kind === 'trade_in' ? price : null);
      return { title: l.title, sku: l.sku || '', kind: l.kind, price, cost, profit };
    });
    const coupon = Number(j.discount) || 0;
    if (coupon > 0) mine.push({ title: `Promo code${j.coupon_code ? ` ${j.coupon_code}` : ''}`, sku: '', kind: 'discount', price: -round2(coupon), cost: null, profit: -round2(coupon) });
    const costs = mine.filter((l) => l.cost != null);
    out.set(id, {
      customer: j.name || j.email || '', delivery: j.delivery_method || '', city: j.city || '', status: j.status || '',
      leadSource: j.lead_source ? leadSourceLabel(j.lead_source) : '', leadBy: j.lead_by || '',
      invoice: i?.number || '', invoiceStatus: i?.status || '', owing,
      methods: i?.methods ? i.methods.split(',') : [],
      cost: costs.length ? round2(costs.reduce((a, l) => a + l.cost, 0)) : null,
      lines: mine
    });
  }
  return out;
}

// Sales per day for whole months, for the month chart and its comparisons.
// Same sales, same day (Toronto) and same figures as the cards above it. Gross
// profit is added only when `profit` is asked for (admins).
export const MAX_COMPARE_MONTHS = 6;
export async function monthDays(months = [], { profit = false } = {}) {
  if (!hasDb()) return null;
  try { await ensureRepColumns(); } catch { /* read-only role */ }
  const lt = LT('o.created_at');
  const clock = (await query(`SELECT to_char(${NOW}, 'YYYY-MM-DD') AS today, to_char(${NOW}, 'YYYY-MM') AS m,
                                     to_char(date_trunc('month', ${NOW}) - interval '1 month', 'YYYY-MM') AS prev,
                                     (SELECT to_char(min(${lt}), 'YYYY-MM') FROM orders o WHERE ${SALE('o')}) AS first`)).rows[0];
  let list = [...new Set((months || []).filter((m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m)))];
  if (!list.length) list = [clock.m, clock.prev];
  if (list.length > MAX_COMPARE_MONTHS) throw new Error(`Pick up to ${MAX_COMPARE_MONTHS} months at a time.`);
  const rows = await profitRows(`to_char(${lt}, 'YYYY-MM') = ANY($1::text[]) AND ${lt}::date <= $2::date`, [list, clock.today]);
  const out = Object.fromEntries(list.map((m) => [m, new Map()]));
  for (const r of rows) {
    const days = out[r.day.slice(0, 7)];
    const d = Number(r.day.slice(8, 10));
    const x = days.get(d) || { d, sales: 0, revenue: 0, revenueWithTax: 0, ...(profit ? { gp: 0, missing: 0 } : {}) };
    x.sales += 1;
    x.revenue = round2(x.revenue + (Number(r.rev) || 0));
    x.revenueWithTax = round2(x.revenueWithTax + (Number(r.rev_tax) || 0));
    // Profit is NOT rounded per day: a consigned cost / 1.13 leaves fractions of a cent, and rounding each
    // day first makes the month total a cent off the card above. The screen rounds what it shows.
    if (profit) { x.gp += Number(r.gp) || 0; x.missing += r.missing; }
    days.set(d, x);
  }
  return {
    today: clock.today, first: clock.first || clock.m, profit, selected: list,
    months: Object.fromEntries(list.map((m) => [m, [...out[m].values()].sort((a, b) => a.d - b.d)]))
  };
}

// One sale as the owner's tables show it. Cost-bearing: admins only.
const saleCard = (r, detail) => ({
  number: r.order_number, at: r.at, rep: r.rname || '', gp: round2(Number(r.gp) || 0), units: r.units, missing: r.missing,
  revenue: round2(Number(r.rev) || 0), revenueWithTax: round2(Number(r.rev_tax) || 0),
  ...(detail.get(r.id) || { lines: [] })
});

/** Sales per day between two dates: how many, and what they came to. */
export async function salesByDate(from, to) {
  if (!hasDb()) return new Map();
  try { await ensureRepColumns(); } catch { /* read-only role */ }
  const lt = LT('o.created_at');
  const rows = await profitRows(`${lt}::date BETWEEN $1::date AND $2::date`, [from, to]);
  const out = new Map();
  for (const r of rows) {
    const d = out.get(r.day) || { sales: 0, revenue: 0, revenueWithTax: 0 };
    d.sales += 1;
    d.revenue = round2(d.revenue + (Number(r.rev) || 0));
    d.revenueWithTax = round2(d.revenueWithTax + (Number(r.rev_tax) || 0));
    out.set(r.day, d);
  }
  return out;
}

/** Every sale on one day, newest first, with its lines, cost and profit. */
export async function ordersOnDay(day) {
  if (!hasDb() || !/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return [];
  try { await ensureRepColumns(); } catch { /* read-only role */ }
  const rows = await profitRows(`${LT('o.created_at')}::date = $1::date`, [day]);
  const detail = await saleDetails(rows.map((r) => r.id));
  return [...rows].reverse().map((r) => saleCard(r, detail));
}

// ── A rep's own gross profit, by the day, and the commission on it ──────────
//
// Commission is paid on the GROSS PROFIT of the day (lib/commission-rules.js), so
// the rep needs to see the day's gross profit as it builds, sale by sale — not
// find out at the end of the month. This is the one place a sales login is shown
// a cost-derived figure, on the owner's instruction (2026-10-26): ONLY the rep's
// own sales, and only the profit on each — never a unit's cost or anyone else's
// numbers (the team table is for admins and is not sent to anyone else).
//
// Same definition as the Daily P&L's product profit (lib/daily-pnl.js): unit lines
// at price less cost, plus credit lines (discounts, trade-ins), less a checkout
// coupon. A unit with no cost on file counts as ZERO profit rather than pure
// profit, and is reported (`missingCost`) so a short number is never mistaken for
// a finished one. Credited to whoever CLOSED the sale (orders.sales_rep), by the
// Toronto day of the invoice/order — the same day the revenue dashboards use.
export async function repProfit(viewer = null, { all = false } = {}) {
  if (!hasDb()) return null;
  try { await ensureRepColumns(); } catch { /* read-only role */ }
  const clock = (await query(`SELECT to_char(${NOW}, 'YYYY-MM-DD') AS today, to_char(date_trunc('month', ${NOW}), 'YYYY-MM-DD') AS m0,
                                     to_char(date_trunc('week', ${NOW}), 'YYYY-MM-DD') AS w0,
                                     trim(to_char(${NOW}, 'FMMonth YYYY')) AS label`)).rows[0];
  const lt = LT('o.created_at');
  // The week can start before the month does (Mon 30 Nov in a month that began on the 1st),
  // so the query reaches back to whichever is earlier; the rep figures are month-only.
  let rows = await profitRows(`${lt}::date >= LEAST($1::date, $3::date) AND ${lt}::date <= $2::date`,
    [clock.m0, clock.today, clock.w0]);

  // Every sale in the period, WITH or WITHOUT a closing rep: the company figure
  // needs the storefront and unassigned sales a rep never closed. The per-rep
  // numbers below still read only the rows that name one.
  const allRows = rows;
  rows = allRows.filter((r) => r.rk && r.day >= clock.m0);

  const team = await listReps();
  const names = new Map();
  for (const n of team) if (repKey(n)) names.set(repKey(n), n);
  for (const r of rows) if (!names.has(r.rk)) names.set(r.rk, r.rname || r.rk);
  const keys = [...names.keys()];

  const build = (rk) => {
    const mine = rows.filter((r) => r.rk === rk);
    const byDay = new Map();
    for (const r of mine) {
      const d = byDay.get(r.day) || { day: r.day, gp: 0, sales: 0, orders: [] };
      const gp = round2(Number(r.gp) || 0);
      d.gp = round2(d.gp + gp); d.sales += 1;
      d.orders.push({ number: r.order_number, at: r.at, gp, units: r.units, missing: r.missing });
      byDay.set(r.day, d);
    }
    const days = [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1)).map((d) => ({ ...d, commission: repCommission(d.gp) }));
    const today = byDay.get(clock.today) || { day: clock.today, gp: 0, sales: 0, orders: [] };
    const todayGp = round2(today.gp);
    return {
      key: rk, name: names.get(rk),
      today: {
        gp: todayGp, sales: today.sales, commission: repCommission(todayGp),
        toGo: Math.max(0, round2(REP_COMMISSION_THRESHOLD - todayGp)),
        hit: todayGp >= REP_COMMISSION_THRESHOLD,
        orders: [...today.orders].reverse()
      },
      month: {
        gp: round2(days.reduce((a, d) => a + d.gp, 0)),
        commission: round2(days.reduce((a, d) => a + d.commission, 0)),
        daysHit: days.filter((d) => d.commission > 0).length,
        daysSold: days.length,
        days: days.map(({ day, gp, sales, commission }) => ({ day, gp, sales, commission }))
      },
      missingCost: mine.reduce((a, r) => a + r.missing, 0)
    };
  };

  // The WHOLE COMPANY's gross profit (owner's dashboard card): every sale, whoever closed it.
  const todays = all ? allRows.filter((r) => r.day === clock.today) : [];
  // Soft-fails: the card's totals must show even if the detail cannot be read.
  const detail = await saleDetails(todays.map((r) => r.id)).catch((e) => { console.error('saleDetails failed', e.message); return new Map(); });
  const company = all ? (() => {
    const sum = (list, f) => round2(list.reduce((a, r) => a + (Number(r[f]) || 0), 0));
    const span = (from) => {
      const list = allRows.filter((r) => r.day >= from && r.day <= clock.today);
      // The sales team's share: every sale closed by a person, i.e. not by us
      // (RS Solutions), not by the phone agent, and not a storefront order.
      const mates = list.filter((r) => r.rk && !['rs solutions', 'sarah', 'website'].includes(r.rk));
      const people = [...new Set(mates.map((r) => r.rk))].map((rk) => {
        const own = mates.filter((r) => r.rk === rk);
        return { name: names.get(rk) || own[0].rname || rk, revenue: sum(own, 'rev'), sales: own.length };
      }).sort((a, b) => b.revenue - a.revenue);
      return {
        gp: sum(list, 'gp'), sales: list.length, revenue: sum(list, 'rev'), revenueWithTax: sum(list, 'rev_tax'),
        team: { revenue: sum(mates, 'rev'), revenueWithTax: sum(mates, 'rev_tax'), sales: mates.length, people }
      };
    };
    const newest = [...todays].reverse();
    return {
      today: {
        ...span(clock.today),
        orders: newest.map((r) => saleCard(r, detail))
      },
      week: { ...span(clock.w0), from: clock.w0 },
      month: span(clock.m0),
      missingCost: allRows.filter((r) => r.day >= clock.m0).reduce((a, r) => a + r.missing, 0)
    };
  })() : null;

  // Reps on the flat sales plan are paid on sales, not profit: they get no
  // profit card (so no cost-derived figure reaches them) and drop out of this
  // table once their start date arrives. lib/flat-commission.js shows theirs.
  const flat = await flatReps();
  const onFlat = (k) => !!flat[k] && flat[k].startDate <= clock.today;
  const flatMine = await flatKeyFor(viewer);
  const me = flatMine && onFlat(flatMine) ? '' : await resolveViewerRep(viewer, keys);
  return {
    ready: true, label: clock.label, today: clock.today, company,
    rule: { pct: REP_COMMISSION_PCT, threshold: REP_COMMISSION_THRESHOLD },
    me: me && !onFlat(me) ? build(me) : null,
    // The whole team is the owner's view: it carries everyone's profit.
    team: all ? keys.filter((k) => !onFlat(k)).map(build).sort((a, b) => b.month.gp - a.month.gp) : null
  };
}
