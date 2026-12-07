// A proper profit & loss statement, as opposed to the dashboard's tiles.
//
// The dashboard answers "how are we doing"; this answers "where did the money
// go", line by line, in a shape an accountant recognises and the owner can hand
// over. Revenue → COGS → gross profit → operating expenses, itemised by category
// → net profit, with the previous period beside it.
//
// BASIS: the same one as everything else here — a sale counts on the day it was
// made (`SALE` in lib/analytics.js), an expense on the day it was incurred, and
// wages when they were EARNED, not when they were sent. That
// keeps this statement reconcilable with the Sales dashboard rather than being a
// third opinion.
import { query, hasDb } from './db';
import { isSupplierPayment, isMoneyOnly } from './supplier-payments';
import { round2, isOwnerDraw, isLoanRepayment } from './constants';
import { laborCostBetween } from './payroll';
import { wagesEarned } from './payroll-week';
import { spreadRent, isRent } from './rent-spread';
import { marketplaceRevenueBetween } from './marketplace-revenue';

const TZ = "AT TIME ZONE 'America/Toronto'";
const NOW = `(now() ${TZ})`;
const LT = (col) => `(${col} ${TZ})`;
const n = (v) => Number(v || 0);
const isWage = (c) => /wage|payroll|subcontract/i.test(String(c || ''));
// The window's first and last day, for the figures that are worked out by date.
const daysOf = async (from, to) => (await query(
  `SELECT to_char(${from}, 'YYYY-MM-DD') AS f, to_char((${to}) - interval '1 day', 'YYYY-MM-DD') AS l`)).rows[0];

// Mirrors lib/analytics.js — a settled order, or a deposit sale still awaiting
// its balance behind a live invoice. Kept in step deliberately: a P&L that
// disagreed with the revenue dashboard would be worse than no P&L.
const SALE = (t = 'o') => `(
  ${t}.status IN ('confirmed','ready','out_for_delivery','delivered')
  OR (${t}.status = 'pending_payment'
      AND EXISTS (SELECT 1 FROM invoices bi
                   WHERE bi.order_id = ${t}.id AND bi.status IN ('open','partial')))
)`;

// Month, quarter and year windows, plus the comparable one before it.
export const PNL_PERIODS = [
  { key: 'month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: 'quarter', label: 'This quarter' },
  { key: 'last_quarter', label: 'Last quarter' },
  { key: 'year', label: 'This year' }
];

function windowFor(period) {
  // Postgres has no `quarter` interval unit ("interval '1 quarter'" is a syntax
  // error, which took both quarter statements down), so step back in months.
  const M = (unit, back = 0) => {
    const step = unit === 'quarter' ? `${back * 3} month` : `${back} ${unit}`;
    return `(date_trunc('${unit}',${NOW}) - interval '${step}')`;
  };
  switch (period) {
    case 'last_month': return { cur: [M('month', 1), M('month', 0)], prev: [M('month', 2), M('month', 1)], prevLabel: 'the month before' };
    case 'quarter': return { cur: [M('quarter', 0), `${M('quarter', 0)} + interval '3 months'`], prev: [M('quarter', 1), M('quarter', 0)], prevLabel: 'last quarter' };
    case 'last_quarter': return { cur: [M('quarter', 1), M('quarter', 0)], prev: [M('quarter', 2), M('quarter', 1)], prevLabel: 'the quarter before' };
    case 'year': return { cur: [M('year', 0), `${M('year', 0)} + interval '1 year'`], prev: [M('year', 1), M('year', 0)], prevLabel: 'last year' };
    case 'month':
    default: return { cur: [M('month', 0), `${M('month', 0)} + interval '1 month'`], prev: [M('month', 1), M('month', 0)], prevLabel: 'last month' };
  }
}

// One side of the statement for one window.
async function sideFor(from, to) {
  // Revenue is PRE-TAX throughout. HST collected is not income — it's the CRA's
  // money passing through, and counting it would inflate every line below.
  const rev = (await query(`
    -- A seller's items (and the delivery share a self-shipping seller keeps) are not our revenue.
    SELECT COALESCE(SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0) AS revenue,
           COALESCE(SUM(COALESCE(o.discount,0)),0)      AS discounts,
           COUNT(*)                                     AS orders
      FROM orders o
     WHERE ${SALE('o')} AND ${LT('o.created_at')} >= ${from} AND ${LT('o.created_at')} < ${to}`)).rows[0] || {};

  // COGS over lines whose cost is known, plus how much of the sale that covers —
  // an unknown cost must never be read as pure profit, so it is reported instead.
  const cogs = (await query(`
    SELECT COALESCE(SUM(COALESCE(oi.cost, p.cost)),0)                          AS cogs,
           COALESCE(SUM(oi.price),0)                                           AS sold,
           COALESCE(SUM(oi.price) FILTER (WHERE COALESCE(oi.cost, p.cost) IS NOT NULL),0) AS costed,
           COUNT(*) FILTER (WHERE COALESCE(oi.cost, p.cost) IS NULL AND oi.sku IS NOT NULL) AS missing
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN products p ON p.sku = oi.sku
     WHERE ${SALE('o')} AND COALESCE(oi.kind,'unit') = 'unit' AND oi.vendor_id IS NULL
       AND ${LT('o.created_at')} >= ${from} AND ${LT('o.created_at')} < ${to}`)).rows[0] || {};

  // Operating expenses, by category, PRE-TAX: the recoverable HST is not a cost,
  // it comes back as an input tax credit. Rows with no tax answered yet are
  // counted at what was charged, and flagged, because that overstates them.
  let byCategory = [];
  let unreviewed = 0;
  let supplierPayments = 0;
  let ownerDraws = 0;
  let movedOnly = 0;
  try {
    const rows = (await query(`
      SELECT COALESCE(NULLIF(category,''),'Uncategorised') AS category,
             COALESCE(SUM(amount),0) AS amount,
             COUNT(*) FILTER (WHERE tax IS NULL) AS unreviewed
        FROM expenses
       WHERE incurred_on >= ${from} AND incurred_on < ${to}
       GROUP BY 1 ORDER BY amount DESC`)).rows;
    // Paying a supplier is paying for stock, which is already in cost of goods sold. Counting it here too would
    // charge every appliance twice.
    // An owner draw is the owners taking profit out, not a cost of running the business.
    ownerDraws = round2(rows.filter((r) => isOwnerDraw(r.category)).reduce((a, r) => a + n(r.amount), 0));
    // Refunds already off sales, receipt paybacks and passed-on money: none of it is a cost.
    movedOnly = round2(rows.filter((r) => isMoneyOnly(r.category) && !isSupplierPayment(r.category)).reduce((a, r) => a + n(r.amount), 0));
    const costs = rows.filter((r) => !isMoneyOnly(r.category) && !isOwnerDraw(r.category) && !isLoanRepayment(r.category) && !isWage(r.category));
    supplierPayments = round2(rows.filter((r) => isSupplierPayment(r.category)).reduce((a, r) => a + n(r.amount), 0));
    // Rent by the day: whole months are read, then only the days of this window that have happened are kept.
    const d = await daysOf(from, to);
    const months = (await query(`
      SELECT to_char(incurred_on, 'YYYY-MM') AS month, category, SUM(amount) AS amount FROM expenses
       WHERE incurred_on >= date_trunc('month', ${from}) AND incurred_on < date_trunc('month', (${to}) - interval '1 day') + interval '1 month'
       GROUP BY 1, 2`)).rows.filter((r) => isRent(r.category));
    const past = await query(`SELECT to_char(${to}, 'YYYY-MM-DD') AS t, to_char(${NOW}, 'YYYY-MM-DD') AS today`);
    const rent = spreadRent(months, d.f, past.rows[0].t, past.rows[0].today).map((r) => ({ ...r, unreviewed: 0 }));
    byCategory = [
      ...costs.filter((r) => !isRent(r.category)).map((r) => ({ category: r.category, amount: round2(n(r.amount)), unreviewed: n(r.unreviewed) })),
      ...rent
    ].sort((a, b) => b.amount - a.amount);
    unreviewed = costs.reduce((a, r) => a + n(r.unreviewed), 0);
  } catch { /* no expenses table yet */ }

  let ads = 0;
  try {
    ads = n((await query(`SELECT COALESCE(SUM(amount),0) AS a FROM ad_spend WHERE spent_on >= ${from} AND spent_on < ${to}`)).rows[0]?.a);
  } catch { /* no ad_spend table yet */ }

  let labor = 0;
  try { labor = (await laborCostBetween(from, to)).total; } catch { /* no payroll data */ }
  const days = await daysOf(from, to);
  labor += (await wagesEarned(days.f, days.l)).total;

  // Our commission and fees on sellers' sales, recognised at settlement. Revenue, because they are what
  // we earn; the sellers' own money never reaches this statement.
  const mkt = await marketplaceRevenueBetween(from, to);
  const ownRevenue = round2(n(rev.revenue));
  const revenue = round2(ownRevenue + mkt.revenue);
  const cogsTotal = round2(n(cogs.cogs));
  const grossProfit = round2(revenue - cogsTotal);
  const opexCategories = round2(byCategory.reduce((a, c) => a + c.amount, 0));
  const opex = round2(opexCategories + ads + labor);
  const sold = n(cogs.sold);

  return {
    revenue,
    ownRevenue,
    marketplace: mkt,
    discounts: round2(n(rev.discounts)),
    orders: n(rev.orders),
    cogs: cogsTotal,
    grossProfit,
    grossMarginPct: revenue > 0 ? (grossProfit / revenue) * 100 : 0,
    // What share of the sold value actually has a cost behind it. A gross margin
    // computed over 40% cost coverage is a guess wearing a percentage sign.
    costCoveragePct: sold > 0 ? (n(cogs.costed) / sold) * 100 : 0,
    unitsMissingCost: n(cogs.missing),
    byCategory,
    expenses: opexCategories,
    supplierPayments,
    ownerDraws,
    movedOnly,
    ads: round2(ads),
    labor: round2(labor),
    opex,
    netProfit: round2(grossProfit - opex),
    netMarginPct: revenue > 0 ? ((grossProfit - opex) / revenue) * 100 : 0,
    unreviewedExpenseRows: unreviewed
  };
}

export async function profitAndLoss(period = 'month') {
  if (!hasDb()) return null;
  if (!PNL_PERIODS.some((p) => p.key === period)) period = 'month';
  const w = windowFor(period);
  const [current, previous] = await Promise.all([sideFor(...w.cur), sideFor(...w.prev)]);

  // The dates the statement actually covers, so a printed copy says what it is.
  const range = (await query(
    `SELECT to_char(${w.cur[0]}, 'YYYY-MM-DD') AS from_d,
            to_char(${w.cur[1]} - interval '1 day', 'YYYY-MM-DD') AS to_d`
  )).rows[0] || {};

  return {
    period,
    label: (PNL_PERIODS.find((p) => p.key === period) || {}).label || '',
    prevLabel: w.prevLabel,
    from: range.from_d || null,
    to: range.to_d || null,
    current,
    previous
  };
}

// The same statement as CSV, for the accountant who wants it in a spreadsheet.
export function pnlCsv(pnl) {
  if (!pnl) return '';
  const c = pnl.current;
  const money = (v) => (Math.round(v * 100) / 100).toFixed(2);
  const rows = [
    ['Bargain Bay — Profit & Loss'],
    [`${pnl.label} · ${pnl.from} to ${pnl.to}`],
    [],
    ['Line', 'Amount (CAD)'],
    ['Sales of our own stock (ex-HST)', money(c.ownRevenue ?? c.revenue)],
    ['Marketplace commission & fees', money(c.marketplace?.revenue || 0)],
    ['Revenue (ex-HST)', money(c.revenue)],
    ['Cost of goods sold', money(-c.cogs)],
    ['Gross profit', money(c.grossProfit)],
    [],
    ['Operating expenses', ''],
    ...c.byCategory.map((x) => [`  ${x.category}`, money(-x.amount)]),
    ['  Ad spend', money(-c.ads)],
    ['  Labour', money(-c.labor)],
    ['Total operating expenses', money(-c.opex)],
    [],
    ['Net profit', money(c.netProfit)]
  ];
  return rows
    .map((r) => r.map((cell) => (/[",\n]/.test(String(cell)) ? `"${String(cell).replace(/"/g, '""')}"` : cell)).join(','))
    .join('\n');
}
