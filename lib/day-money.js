// Day-by-day net profit and the money to put back into product, for the owner's
// Sales dashboard. Cost-bearing: admins only. Read-only.
import { query, hasDb } from './db';
import { torontoToday, money } from './constants';
import { dailyPnl, listCosts } from './daily-pnl';
import { salesByDate, notOperatingCost, isWageCategory } from './analytics';
import { ensureFinanceSchema } from './finance';
import { ensureBankActivitySchema } from './bank-activity';
import { moneyDay, addUp } from './day-money-math';
import { spreadRent, isRent, isCarrier } from './rent-spread';
import { earnedByDay } from './payroll-week';
import { laborCostBetween } from './payroll';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const back = (iso, days) => { const t = new Date(`${iso}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - days); return t.toISOString().slice(0, 10); };

// The first day anybody clocked in. Before it, no wages are on record.
async function clockStart() {
  try {
    const { rows } = await query(`SELECT (MIN(started_at) AT TIME ZONE 'America/Toronto')::date::text AS d FROM staff_shifts`);
    return rows[0]?.d || null;
  } catch { return null; }
}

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

// Each day's running costs, counted EXACTLY as the Financial page counts them, so the two pages agree:
// before HST, rent by the day, ad spend and the piece-rate log included, money that only moved left out.
async function costsByDay(from, to) {
  const [lines, months, ads] = await Promise.all([
    query(`SELECT to_char(incurred_on,'YYYY-MM-DD') AS day, category, SUM(amount) AS v FROM expenses
            WHERE incurred_on BETWEEN $1::date AND $2::date GROUP BY 1, 2`, [from, to]),
    query(`SELECT to_char(incurred_on,'YYYY-MM') AS month, category, SUM(amount) AS amount FROM expenses
            WHERE incurred_on >= date_trunc('month', $1::date) AND incurred_on < date_trunc('month', $2::date) + interval '1 month'
            GROUP BY 1, 2`, [from, to]),
    query(`SELECT to_char(spent_on,'YYYY-MM-DD') AS day, SUM(amount) AS v FROM ad_spend
            WHERE spent_on BETWEEN $1::date AND $2::date GROUP BY 1`, [from, to]).catch(() => ({ rows: [] }))
  ]);
  const days = [];
  for (let d = from; d <= to; d = next(d)) days.push(d);
  const today = torontoToday();
  const rent = months.rows.filter((r) => isRent(r.category));
  // A day's rent is the month so far less the month up to the day before, so the days add back to the cent.
  const soFar = (d, end) => spreadRent(rent, `${d.slice(0, 7)}-01`, end, today).reduce((a, r) => a + r.amount, 0);
  const out = new Map(days.map((d) => [d, soFar(d, next(d)) - soFar(d, d)]));
  // Two views of a day. `month` is what was paid. `day` swaps wage payments for pay earned on the clock and
  // leaves carrier bills to the month.
  const month = new Map(out);
  const put = (map, day, v) => map.set(day, (map.get(day) || 0) + (Number(v) || 0));
  const add = (day, v) => { put(out, day, v); put(month, day, v); };
  for (const l of lines.rows) {
    if (notOperatingCost(l.category) || isRent(l.category)) continue;
    if (isWageCategory(l.category) || isCarrier(l.category)) put(month, l.day, l.v);
    else add(l.day, l.v);
  }
  for (const a of ads.rows) add(a.day, a.v);
  const earned = await earnedByDay(from, to);
  for (const d of days) put(out, d, earned.get(d));
  // Usually empty, so only asked for day by day when there is something in the range.
  const piece = (a, b) => laborCostBetween(`date '${a}'`, `date '${b}'`).then((x) => x.total).catch(() => 0);
  if (await piece(from, next(to))) for (const d of days) add(d, await piece(d, next(d)));
  return { day: out, month };
}

// Per day: the cost of running the business, and money that left the bank with no
// category yet. Null for a day before the bank feed began, or if it cannot be read.
async function actualByDay(from, to) {
  try {
    await ensureFinanceSchema();
    const spent = await costsByDay(from, to);
    await ensureBankActivitySchema();
    const [first, open] = await Promise.all([
      query(`SELECT to_char(LEAST((SELECT MIN(incurred_on) FROM expenses WHERE source = 'plaid'),
                                  (SELECT MIN(activity_date) FROM bank_activity)),'YYYY-MM-DD') AS d`),
      query(`SELECT to_char(activity_date,'YYYY-MM-DD') AS day, COALESCE(SUM(-amount),0) AS v FROM bank_activity
              WHERE amount < 0 AND pending = false AND activity_date BETWEEN $1::date AND $2::date GROUP BY 1`, [from, to])
    ]);
    const start = first.rows[0]?.d || null;
    const unsorted = new Map(open.rows.map((r) => [r.day, Number(r.v) || 0]));
    return {
      start,
      of: (day) => (start && day >= start ? { spent: spent.day.get(day) || 0, monthSpent: spent.month.get(day) || 0, unsorted: unsorted.get(day) || 0 } : null)
    };
  } catch (e) {
    console.error('actual spending failed', e.message);
    return { start: null, of: () => null };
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
  const [sold, costs, firstClock, actual] = await Promise.all([
    salesByDate(pnl.from, pnl.to), listCosts().catch(() => []), clockStart(), actualByDay(pnl.from, pnl.to)
  ]);
  const rows = pnl.rows.map((d) => moneyDay(d, sold.get(d.day), actual.of(d.day)));
  const totals = addUp(rows);
  // A whole month is totalled the month's way, so it agrees with the month card and the Financial page.
  const monthRange = pnl.from.endsWith('-01') && pnl.from.slice(0, 7) === pnl.to.slice(0, 7) && pnl.from !== pnl.to;
  if (monthRange) { totals.actualNet = totals.monthNet; totals.spent = totals.monthSpent; }

  // Everything that makes net profit read higher than it really is, said plainly.
  const notes = [];
  if (totals.unsorted > 0) notes.push({ text: `${money(totals.unsorted)} of bank transfers in these days has no category yet and is not counted, so actual net profit reads higher than it is.`, href: '/admin/categorize', link: 'Sort them' });
  if (rows.some((r) => r.actualNet == null)) notes.push({ text: actual.start ? `The bank is on record from ${actual.start}, so there is no actual net profit before that.` : 'The bank spending could not be read, so there is no actual net profit.' });
  else notes.push({ text: 'Actual net profit is the same figure as the Financial page. A day or a week counts pay earned on the clock and leaves wage payments and carrier bills to the month; a month counts what was paid. Rent is counted by the day. A day\'s payment list shows rent in full. Stock payments, owner draws, loan repayments, receipt paybacks and passed-on money are not counted. The bank can run a day or two behind.' });
  const blank = costs.filter((c) => !(c.amount > 0)).length;
  if (blank) notes.push({ text: `${blank} bills on the cost list are still $0, so proposed net profit reads higher than it really is.`, href: '/admin/costs', link: 'Fill them in' });
  if (rows.length && !totals.fuel) notes.push({ text: 'No driver fuel is entered for these days, so proposed net profit leaves fuel out.' });
  if (firstClock && pnl.from < firstClock) notes.push({ text: `Nobody was clocking in before ${firstClock}, so wages are missing for earlier days.` });
  if (pnl.to === today) notes.push({ text: 'Today counts wages up to this minute for anyone still clocked in, so its proposed net profit keeps moving until the day is done.' });
  for (const w of pnl.warnings) if (!/cost list is empty/.test(w)) notes.push({ text: w });
  notes.push({ text: 'Rep commission and HST are not taken off or set aside here.' });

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
