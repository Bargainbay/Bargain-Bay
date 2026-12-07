// A proper profit & loss statement, as opposed to the dashboard's tiles.
//
// The dashboard answers "how are we doing"; this answers "where did the money
// go", line by line, in a shape an accountant recognises and the owner can hand
// over. Revenue → COGS → gross profit → operating expenses, itemised by category
// → net profit, with the previous period beside it.
//
// BASIS: the one profit calculation (lib/profit.js) that Financial, Sales and the
// Monthly P&L read, so this statement cannot disagree with them. This file only
// lays it out by category and adds our marketplace commission.
import { query, hasDb } from './db';
import { isSupplierPayment, isMoneyOnly } from './supplier-payments';
import { round2, isOwnerDraw } from './constants';
import { costBook, incomeBook } from './profit';
import { marketplaceRevenueBetween } from './marketplace-revenue';

const TZ = "AT TIME ZONE 'America/Toronto'";
const NOW = `(now() ${TZ})`;
const LT = (col) => `(${col} ${TZ})`;
const n = (v) => Number(v || 0);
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
  const { f, l } = await daysOf(from, to);
  const [book, income] = await Promise.all([costBook(f, l), incomeBook(f, l)]);
  const day = [...income.values()];
  const total = (key) => round2(day.reduce((a, d) => a + n(d[key]), 0));

  const orders = (await query(`
    SELECT COALESCE(SUM(COALESCE(o.discount,0)),0) AS discounts, COUNT(*) AS orders
      FROM orders o
     WHERE ${SALE('o')} AND ${LT('o.created_at')} >= ${from} AND ${LT('o.created_at')} < ${to}`)).rows[0] || {};

  // How much of what was sold has a cost behind it —
  // an unknown cost must never be read as pure profit, so it is reported instead.
  const cogs = (await query(`
    SELECT COALESCE(SUM(oi.price),0)                                           AS sold,
           COALESCE(SUM(oi.price) FILTER (WHERE COALESCE(oi.cost, p.cost) IS NOT NULL),0) AS costed,
           COUNT(*) FILTER (WHERE COALESCE(oi.cost, p.cost) IS NULL AND oi.sku IS NOT NULL) AS missing
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN products p ON p.sku = oi.sku
     WHERE ${SALE('o')} AND COALESCE(oi.kind,'unit') = 'unit' AND oi.vendor_id IS NULL
       AND ${LT('o.created_at')} >= ${from} AND ${LT('o.created_at')} < ${to}`)).rows[0] || {};

  // Costs by category. Labour is its own line; everything else is listed.
  const cats = new Map();
  let labor = 0;
  for (const x of book.lines) {
    if (x.labour) { labor += x.amount; continue; }
    const c = cats.get(x.category) || { category: x.category, amount: 0, unreviewed: 0 };
    c.amount = round2(c.amount + x.amount);
    if (x.noTax) c.unreviewed += 1;
    cats.set(x.category, c);
  }
  const byCategory = [...cats.values()].sort((a, b) => b.amount - a.amount);

  // Money that left but is not a cost, said at the foot of the statement.
  const out = [...book.meta.leftOut];
  const leftOut = (test) => round2(out.filter(([c]) => test(c)).reduce((a, [, v]) => a + v, 0));

  // Our commission and fees on sellers' sales, recognised at settlement. Revenue, because they are what
  // we earn; the sellers' own money never reaches this statement.
  const mkt = await marketplaceRevenueBetween(from, to);
  const ownRevenue = total('sales');
  const revenue = round2(ownRevenue + mkt.revenue);
  const cogsTotal = total('cogs');
  const grossProfit = round2(revenue - cogsTotal);
  const otherIncome = total('otherIncome');
  const expenses = round2(byCategory.reduce((a, c) => a + c.amount, 0));
  const opex = round2(expenses + labor);
  const netProfit = round2(grossProfit + otherIncome - opex);
  const sold = n(cogs.sold);

  return {
    revenue,
    ownRevenue,
    marketplace: mkt,
    discounts: round2(n(orders.discounts)),
    orders: n(orders.orders),
    cogs: cogsTotal,
    grossProfit,
    grossMarginPct: revenue > 0 ? (grossProfit / revenue) * 100 : 0,
    // What share of the sold value actually has a cost behind it. A gross margin
    // computed over 40% cost coverage is a guess wearing a percentage sign.
    costCoveragePct: sold > 0 ? (n(cogs.costed) / sold) * 100 : 0,
    unitsMissingCost: n(cogs.missing),
    otherIncome,
    byCategory,
    expenses,
    supplierPayments: leftOut(isSupplierPayment),
    ownerDraws: leftOut(isOwnerDraw),
    movedOnly: leftOut((c) => isMoneyOnly(c) && !isSupplierPayment(c)),
    labor: round2(labor),
    opex,
    netProfit,
    netMarginPct: revenue > 0 ? (netProfit / revenue) * 100 : 0,
    unreviewedExpenseRows: book.meta.noTax.count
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
    ['Scrap and other income', money(c.otherIncome)],
    [],
    ['Operating expenses', ''],
    ...c.byCategory.map((x) => [`  ${x.category}`, money(-x.amount)]),
    ['  Labour', money(-c.labor)],
    ['Total operating expenses', money(-c.opex)],
    [],
    ['Net profit', money(c.netProfit)]
  ];
  return rows
    .map((r) => r.map((cell) => (/[",\n]/.test(String(cell)) ? `"${String(cell).replace(/"/g, '""')}"` : cell)).join(','))
    .join('\n');
}
