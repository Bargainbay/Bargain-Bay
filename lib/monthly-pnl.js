// The month's P&L by week, read live: sales from the same figures as the Daily
// P&L, wages as earned, other costs as really paid (bank, cash, own pocket).
// Cost-bearing: admins only.
//
// A bill paid in one month can belong to another (October's ads paid on the 2nd
// of November). That choice is kept in expense_for_month, apart from the expense
// row, so the paid date stays what the bank says and a re-sync cannot undo it.
import { query, hasDb } from './db';
import { torontoToday, money } from './constants';
import { dailyPnl } from './daily-pnl';
import { notOperatingCost } from './analytics';
import { ensureFinanceSchema } from './finance';
import { ensureBankActivitySchema } from './bank-activity';
import { wagesEarned } from './payroll-week';
import { buildMonth, isMonth, lastDayOf, shiftMonth } from './monthly-pnl-math';

// Same statement as db/migrations/0091_expense_for_month.sql.
const DDL = `
CREATE TABLE IF NOT EXISTS expense_for_month (
  expense_id integer PRIMARY KEY, for_month date NOT NULL, set_by text, set_at timestamptz NOT NULL DEFAULT now());`;
let ready = false;
export async function ensureForMonthSchema() { if (ready) return; await query(DDL); ready = true; }

const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

export async function monthlyPnl(month) {
  if (!hasDb()) return null;
  const today = torontoToday();
  const m = isMonth(month) ? month : today.slice(0, 7);
  if (m > today.slice(0, 7)) return { ...buildMonth({ month: m, today }), notes: [] };
  const from = `${m}-01`;
  const end = lastDayOf(m) <= today ? lastDayOf(m) : today;
  await ensureFinanceSchema();
  await Promise.all([ensureForMonthSchema(), ensureBankActivitySchema()]);
  const [pnl, paid, incomeRows, unsorted] = await Promise.all([
    dailyPnl({ from, to: end, asOf: new Date().toISOString() }),
    query(
      `SELECT e.id, to_char(e.incurred_on,'YYYY-MM-DD') AS day, e.category, e.vendor,
              e.amount + COALESCE(e.tax,0) AS paid, to_char(f.for_month,'YYYY-MM') AS for_month
         FROM expenses e LEFT JOIN expense_for_month f ON f.expense_id = e.id
        WHERE e.recurring_id IS NULL
          AND (e.incurred_on BETWEEN $1::date AND $2::date OR f.for_month = $1::date)`, [from, lastDayOf(m)]),
    query(
      `SELECT to_char(activity_date,'YYYY-MM-DD') AS day, amount FROM bank_activity
        WHERE amount > 0 AND pending = false AND income_category = 'Scrap or other sale'
          AND activity_date BETWEEN $1::date AND $2::date`, [from, end]),
    query(
      `SELECT COALESCE(SUM(-amount),0) AS v, COUNT(*)::int AS c FROM bank_activity
        WHERE amount < 0 AND pending = false AND activity_date BETWEEN $1::date AND $2::date`, [from, end])
  ]);
  const { byDay } = await wagesEarned(from, end);
  const built = buildMonth({
    month: m, today,
    days: pnl.rows.map((d) => ({
      day: d.day, productRevenue: r2(d.productProfit + d.productCost), cogs: d.productCost,
      deliveryIn: r2(d.deliveryIncome + d.marketplaceIncome), clocked: r2(byDay.get(d.day) || 0)
    })),
    lines: paid.rows.filter((x) => !notOperatingCost(x.category)).map((x) => ({
      id: x.id, day: x.day, category: x.category || 'No category', vendor: x.vendor || '',
      paid: Number(x.paid) || 0, forMonth: x.for_month || null
    })),
    income: incomeRows.rows.map((x) => ({ day: x.day, amount: Number(x.amount) || 0 }))
  });

  const notes = [];
  const open = Number(unsorted.rows[0]?.v) || 0;
  if (open > 0) notes.push({ text: `${money(open)} left the bank in ${unsorted.rows[0].c} lines with no category, so they are not in these figures yet and profit reads higher than it is.`, href: '/admin/categorize', link: 'Sort them' });
  const missing = pnl.rows.reduce((a, d) => a + d.missingCost, 0);
  if (missing) notes.push({ text: `${missing} unit${missing === 1 ? '' : 's'} sold with no cost on file are left out of product revenue and cost.`, href: '/admin/cost-fix', link: 'Fix costs' });
  for (const w of pnl.warnings) if (!/cost list|no cost on file/.test(w)) notes.push({ text: w });
  return { ...built, notes };
}

/** Say which month a paid line belongs to. The month it was paid in clears the choice. */
export async function setLineMonth(id, forMonth, by = null) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureFinanceSchema();
  await ensureForMonthSchema();
  const { rows } = await query(
    `SELECT id, to_char(incurred_on,'YYYY-MM') AS paid_month, category, amount + COALESCE(tax,0) AS paid FROM expenses WHERE id = $1`, [Number(id) || 0]);
  const line = rows[0];
  if (!line) throw new Error('That expense no longer exists.');
  if (forMonth && !isMonth(forMonth)) throw new Error('Pick a month.');
  if (forMonth && (forMonth < shiftMonth(line.paid_month, -12) || forMonth > shiftMonth(line.paid_month, 1))) {
    throw new Error('A bill can count in the year before it was paid, or the month after.');
  }
  if (!forMonth || forMonth === line.paid_month) await query('DELETE FROM expense_for_month WHERE expense_id = $1', [line.id]);
  else await query(
    `INSERT INTO expense_for_month (expense_id, for_month, set_by) VALUES ($1, $2::date, $3)
     ON CONFLICT (expense_id) DO UPDATE SET for_month = EXCLUDED.for_month, set_by = EXCLUDED.set_by, set_at = now()`,
    [line.id, `${forMonth}-01`, by]);
  return { id: line.id, paidMonth: line.paid_month, forMonth: forMonth || line.paid_month, category: line.category, paid: Number(line.paid) };
}
