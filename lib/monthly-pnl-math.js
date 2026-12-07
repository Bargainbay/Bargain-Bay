// One month's profit and loss, a week to a column, in the owner's three steps:
//   Profit 1 = product revenue - cost of goods + delivery income - delivery costs
//   Profit 2 = Profit 1 - labour
//   Profit 3 = Profit 2 - all other expenses + scrap / other income
// Labour is pay EARNED that week, not pay sent. Carrier bills sit in a column of their own and count in the month.
// The screen and the tests use the same arithmetic.
import { isCarrier, isRent } from './rent-spread.js';

const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

// Dividends: $2,500 a week EACH (owner, 2026-12-02). Corporate tax rate to be
// confirmed with the accountant; the loan principal is what leaves the bank on
// top of any cost.
export const DRAW_PER_WEEK_BOTH = 5000;
export const CORPORATE_TAX = 0.122;
export const LOAN_PER_WEEK = 221.8;
export const PROFIT3_PER_WEEK = r2((DRAW_PER_WEEK_BOTH + LOAN_PER_WEEK) / (1 - CORPORATE_TAX));

// Agreed month targets. A month that is not here simply has no target column.
export const MONTH_TARGETS = {
  '2026-12': { productRevenue: 112600, deliveryIn: 12851.4, deliveryTotal: 6570, labourTotal: 14500, otherTotal: 17828.91, profit3: 25771.99 }
};

export const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
export const shiftMonth = (m, by) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1 + by, 15)).toISOString().slice(0, 7);
};
export const lastDayOf = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
};

/** Monday-to-Sunday weeks cut to the month. Weeks that have not started are left out. */
export function weeksOf(month, today) {
  const last = Number(lastDayOf(month).slice(8));
  const weeks = [];
  let from = 1;
  for (let d = 1; d <= last; d++) {
    const day = `${month}-${String(d).padStart(2, '0')}`;
    if (new Date(`${day}T12:00:00Z`).getUTCDay() === 0 || d === last) {
      const w = { from: `${month}-${String(from).padStart(2, '0')}`, to: day, days: d - from + 1 };
      if (w.from <= today) weeks.push({ ...w, key: w.from, current: today >= w.from && today <= w.to });
      from = d + 1;
    }
  }
  return weeks;
}

/** Which of the three cost blocks a paid line belongs to. */
export function blockOf(category) {
  const c = String(category || '').toLowerCase();
  if (/wage|payroll|subcontract|contractor|commission/.test(c)) return 'labour';
  if (/truck|fuel|deliver|pick ?up/.test(c)) return 'delivery';
  return 'other';
}
const isPaidWages = (category) => /wage|payroll|subcontract/i.test(String(category || ''));

function column(meta, days, lines, income) {
  const sum = (list, f) => r2(list.reduce((a, x) => a + Number(f(x) || 0), 0));
  const blocks = { delivery: {}, labour: {}, other: {} };
  for (const l of lines) {
    if (isPaidWages(l.category) || isRent(l.category)) continue;
    const b = blocks[blockOf(l.category)];
    const k = l.category || 'No category';
    b[k] = r2((b[k] || 0) + l.paid);
  }
  const clocked = sum(days, (d) => d.clocked);
  if (clocked) blocks.labour['Wages earned'] = clocked;
  if (meta.rent) blocks.other['Rent (by the day)'] = meta.rent;
  const total = (o) => sum(Object.values(o), (v) => v);
  const productRevenue = sum(days, (d) => d.productRevenue);
  const cogs = sum(days, (d) => d.cogs);
  const gross = r2(productRevenue - cogs);
  const deliveryIn = sum(days, (d) => d.deliveryIn);
  const deliveryTotal = total(blocks.delivery);
  const profit1 = r2(gross + deliveryIn - deliveryTotal);
  const labourTotal = total(blocks.labour);
  const profit2 = r2(profit1 - labourTotal);
  const otherTotal = total(blocks.other);
  const otherIncome = sum(income, (i) => i.amount);
  const profit3 = r2(profit2 - otherTotal + otherIncome);
  const wagesPaid = sum(lines.filter((l) => isPaidWages(l.category)), (l) => l.paid);
  // Kept for the readers of this field: wages are already counted as worked.
  const profit3Clocked = profit3;
  return {
    ...meta, productRevenue, cogs, gross, deliveryIn, blocks, deliveryTotal, profit1, labourTotal, profit2,
    otherTotal, otherIncome, profit3, wagesPaid, clocked, profit3Clocked
  };
}

const withDraw = (c) => ({
  ...c,
  profit3Needed: r2(PROFIT3_PER_WEEK * c.days / 7),
  draw: r2(Math.max(0, c.profit3Clocked * (1 - CORPORATE_TAX) - LOAN_PER_WEEK * c.days / 7))
});

/**
 * days: [{ day, productRevenue, cogs, deliveryIn, clocked }]
 * lines: costs really paid, [{ id, day, category, vendor, paid, forMonth }] where
 *        forMonth ('YYYY-MM' or null) says which month the bill belongs to.
 * income: [{ day, amount }] scrap and other money in.
 */
export function buildMonth({ month, today, days = [], lines = [], income = [] }) {
  const belongs = (l) => (l.forMonth || l.day.slice(0, 7));
  const paidInMonth = (x) => x.day.slice(0, 7) === month;
  const counted = lines.filter((l) => belongs(l) === month);
  const elsewhere = lines.filter((l) => paidInMonth(l) && belongs(l) !== month);
  const inRange = (w) => (x) => x.day >= w.from && x.day <= w.to;
  // The week in progress is judged on the days it has had, not on all seven.
  // The month's rent, by the day. Cumulative, so the weeks add back to the total to the cent.
  const monthRent = counted.filter((l) => isRent(l.category)).reduce((a, l) => a + l.paid, 0);
  const inMonth = Number(lastDayOf(month).slice(8));
  const rentTo = (d) => r2(monthRent * d / inMonth);
  const weeks = weeksOf(month, today).map((w) => {
    const had = w.to <= today ? w.days : Number(today.slice(8)) - Number(w.from.slice(8)) + 1;
    const rent = r2(rentTo(Number(w.from.slice(8)) + had - 1) - rentTo(Number(w.from.slice(8)) - 1));
    return withDraw(column({ ...w, days: had, rent }, days.filter(inRange(w)), counted.filter((l) => inRange(w)(l) && !isCarrier(l.category)), income.filter(inRange(w))));
  });
  // This month's bills paid on a date outside it (usually early the next month).
  const outside = counted.filter((l) => !paidInMonth(l));
  const outsideCol = outside.length ? column({ key: 'outside', days: 0 }, [], outside, []) : null;
  const bills = counted.filter((l) => paidInMonth(l) && isCarrier(l.category));
  const carriers = bills.length ? column({ key: 'carriers', days: 0 }, [], bills, []) : null;
  const elapsed = weeks.reduce((a, w) => a + w.days, 0);
  const total = withDraw(column({ key: 'month', days: elapsed, rent: rentTo(elapsed) }, days.filter(paidInMonth), counted, income.filter(paidInMonth)));
  const movedByMonth = {};
  for (const l of elsewhere) movedByMonth[belongs(l)] = r2((movedByMonth[belongs(l)] || 0) + l.paid);
  return {
    month, today, weeks, carriers, outside: outsideCol, total,
    elsewhere: { byMonth: movedByMonth, total: r2(elsewhere.reduce((a, l) => a + l.paid, 0)) },
    lines: lines.filter((l) => paidInMonth(l) || belongs(l) === month)
      .map((l) => ({ ...l, belongs: belongs(l) }))
      .sort((a, b) => (a.day === b.day ? b.paid - a.paid : a.day < b.day ? 1 : -1)),
    target: MONTH_TARGETS[month] || null
  };
}
