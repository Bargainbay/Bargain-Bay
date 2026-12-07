// Day-by-day net profit and the money to put back into product, for the owner's
// Sales dashboard. Cost-bearing: admins only. Read-only.
import { query, hasDb } from './db';
import { torontoToday } from './constants';
import { dailyPnl } from './daily-pnl';
import { salesByDate } from './analytics';
import { costBook, incomeBook, notOperatingCost } from './profit';
import { profitNotes } from './profit-notes';
import { ensureFinanceSchema } from './finance';
import { ensureBankActivitySchema } from './bank-activity';
import { moneyDay, addUp } from './day-money-math';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const back = (iso, days) => { const t = new Date(`${iso}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - days); return t.toISOString().slice(0, 10); };

// What was really paid, line by line: bank, cash and own pocket. Templates that
// post themselves (recurring) are not a payment. `counted` follows the same rule
// as the P&L and the Financial page: stock, owner draws, loan repayments, receipt
// paybacks and passed-on money are money moving, not a running cost.
export async function spendLines(from, to) {
  await ensureFinanceSchema();
  const { rows } = await query(
    `SELECT to_char(incurred_on,'YYYY-MM-DD') AS day, category, vendor, source, amount + COALESCE(tax,0) AS paid
       FROM expenses WHERE incurred_on BETWEEN $1::date AND $2::date AND recurring_id IS NULL
      ORDER BY incurred_on, paid DESC`, [from, to]);
  return rows.map((r) => ({
    day: r.day, category: r.category || 'No category', vendor: r.vendor || '', source: r.source || 'manual',
    paid: Number(r.paid) || 0, counted: !notOperatingCost(r.category)
  }));
}

const next = (iso) => back(iso, -1);

// Each day's running costs from the one profit calculation (lib/profit.js). Two views of a day: `month` is every
// cost, `day` leaves carrier bills to the month.
async function costsByDay(from, to) {
  const { lines, meta } = await costBook(from, to);
  const day = new Map(), month = new Map();
  const put = (map, k, v) => map.set(k, (map.get(k) || 0) + v);
  for (const l of lines) {
    put(month, l.day, l.amount);
    if (!l.carrier) put(day, l.day, l.amount);
  }
  return { day, month, meta };
}

// Per day: cost of the units sold, the cost of running the business, other income, and money that left the bank
// with no category yet. Null for a day before the bank feed began, or if it cannot be read.
async function actualByDay(from, to) {
  try {
    await ensureFinanceSchema();
    await ensureBankActivitySchema();
    const [spent, income] = await Promise.all([costsByDay(from, to), incomeBook(from, to)]);
    const [first, open] = await Promise.all([
      query(`SELECT to_char(LEAST((SELECT MIN(incurred_on) FROM expenses WHERE source = 'plaid'),
                                  (SELECT MIN(activity_date) FROM bank_activity)),'YYYY-MM-DD') AS d`),
      query(`SELECT to_char(activity_date,'YYYY-MM-DD') AS day, COALESCE(SUM(-amount),0) AS v FROM bank_activity
              WHERE amount < 0 AND pending = false AND activity_date BETWEEN $1::date AND $2::date GROUP BY 1`, [from, to])
    ]);
    const start = first.rows[0]?.d || null;
    const unsorted = new Map(open.rows.map((r) => [r.day, Number(r.v) || 0]));
    const days = [];
    for (let d = from; d <= to; d = next(d)) days.push(income.get(d) || {});
    const total = [...unsorted.values()].reduce((a, v) => a + v, 0);
    return {
      start,
      notes: profitNotes({ meta: spent.meta, income: days, unsorted: total }),
      of: (day) => (start && day >= start ? {
        spent: spent.day.get(day) || 0, monthSpent: spent.month.get(day) || 0, unsorted: unsorted.get(day) || 0,
        cogs: income.get(day)?.cogs || 0, otherIncome: income.get(day)?.otherIncome || 0
      } : null)
    };
  } catch (e) {
    console.error('actual spending failed', e.message);
    return { start: null, notes: [], of: () => null };
  }
}

// A day still being sold reads as a loss: its costs land first and its sales last. So net profit for
// today is not shown until this hour (Toronto). Sales, gross profit and restock money show all day.
export const NET_SHOWS_HOUR = 19;
const torontoHour = () => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));

export async function dayMoney({ from, to, hour = torontoHour() } = {}) {
  if (!hasDb()) return null;
  const today = torontoToday();
  const end = DAY.test(to || '') && to <= today ? to : today;
  const start = DAY.test(from || '') && from <= end ? from : back(end, 13);
  // People still on the clock are costed up to this minute, or today would read
  // better than it is until everyone has gone home.
  const pnl = await dailyPnl({ from: start, to: end, asOf: new Date().toISOString() });
  const [sold, actual] = await Promise.all([
    salesByDate(pnl.from, pnl.to), actualByDay(pnl.from, pnl.to)
  ]);
  const rows = pnl.rows.map((d) => moneyDay(d, sold.get(d.day), actual.of(d.day)));
  const totals = addUp(rows);
  // A whole month is totalled the month's way, so it agrees with the month card and the Financial page.
  const monthRange = pnl.from.endsWith('-01') && pnl.from.slice(0, 7) === pnl.to.slice(0, 7) && pnl.from !== pnl.to;
  if (monthRange) { totals.actualNet = totals.monthNet; totals.spent = totals.monthSpent; }

  // Everything that makes net profit read higher or lower than it really is, said plainly.
  const notes = [...(actual.notes || [])];
  if (rows.some((r) => r.actualNet == null)) notes.push({ text: actual.start ? `The bank is on record from ${actual.start}, so there is no net profit before that.` : 'The bank spending could not be read, so there is no net profit.' });
  else notes.push({ text: 'Net profit is the same figure as the Financial page and Monthly P&L. A day or a week leaves carrier bills to the month.' });
  notes.push({ text: 'Rep commission not yet paid and HST are not taken off or set aside here.' });

  return { today, from: pnl.from, to: pnl.to, rows, totals, notes, netLater: hour < NET_SHOWS_HOUR };
}

/** Put both net profits and the restock figure on the Today / week / month cards. */
export async function withNet(profit, { hour = torontoHour() } = {}) {
  const co = profit?.company;
  if (!co) return profit;
  try {
    const month0 = `${profit.today.slice(0, 7)}-01`;
    const from = co.week.from < month0 ? co.week.from : month0;
    const m = await dayMoney({ from, to: profit.today });
    const early = hour < NET_SHOWS_HOUR;
    const span = (a, whole = false) => {
      const sum = addUp(m.rows.filter((r) => r.day >= a));
      const t = whole ? { ...sum, spent: sum.monthSpent, actualNet: sum.monthNet } : sum;
      const out = { net: t.net, restock: t.restock, spent: t.spent, actualNet: t.actualNet, unsorted: t.unsorted };
      if (!early || whole) return out;
      // Today and the week stop at yesterday's close; with no finished day yet there is nothing to show.
      const done = m.rows.filter((r) => r.day >= a && r.day < profit.today);
      if (!done.length) return { ...out, net: null, actualNet: null, netLater: true };
      const y = addUp(done);
      return { ...out, net: y.net, spent: y.spent, actualNet: y.actualNet, upToYesterday: true };
    };
    return {
      ...profit,
      company: {
        ...co,
        today: { ...co.today, ...span(profit.today) },
        week: { ...co.week, ...span(co.week.from) },
        month: { ...co.month, ...span(month0, true) }
      }
    };
  } catch (e) {
    // The sales cards must still show if the cost side cannot be read.
    console.error('net profit failed', e.message);
    return profit;
  }
}
