// The month's P&L by week, read live from the one profit calculation (lib/profit.js).
// Cost-bearing: admins only.
//
// A bill paid in one month can belong to another (October's ads paid on the 2nd
// of November). That choice is kept in expense_for_month, apart from the expense
// row, so the paid date stays what the bank says and a re-sync cannot undo it.
import { query, hasDb } from './db';
import { torontoToday } from './constants';
import { costBook, incomeBook, notOperatingCost } from './profit';
import { profitNotes } from './profit-notes';
import { ensureForMonthSchema } from './for-month';
import { ensureFinanceSchema } from './finance';
import { ensureBankActivitySchema } from './bank-activity';
import { buildMonth, isMonth, lastDayOf, shiftMonth } from './monthly-pnl-math';

export { ensureForMonthSchema };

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
  // The figures come from the one profit calculation (lib/profit.js); the bill list below them is every payment,
  // so a bill can be moved to the month it is for.
  const [book, income, paid, unsorted] = await Promise.all([
    costBook(from, lastDayOf(m), { today }),
    incomeBook(from, end),
    query(
      `SELECT e.id, to_char(e.incurred_on,'YYYY-MM-DD') AS day, e.category, e.vendor,
              e.amount, to_char(f.for_month,'YYYY-MM') AS for_month
         FROM expenses e LEFT JOIN expense_for_month f ON f.expense_id = e.id
        WHERE e.recurring_id IS NULL
          AND (e.incurred_on BETWEEN $1::date AND $2::date OR f.for_month = $1::date)`, [from, lastDayOf(m)]),
    query(
      `SELECT COALESCE(SUM(-amount),0) AS v, COUNT(*)::int AS c FROM bank_activity
        WHERE amount < 0 AND pending = false AND activity_date BETWEEN $1::date AND $2::date`, [from, end])
  ]);
  const days = [...new Set([...income.keys(), ...book.meta.wagesSentByDay.keys()])].map((day) => {
    const d = income.get(day) || {};
    return {
      day, productRevenue: d.units || 0, cogs: d.cogs || 0, deliveryIn: r2((d.sales || 0) - (d.units || 0)),
      wagesSent: book.meta.wagesSentByDay.get(day) || 0
    };
  });
  const built = buildMonth({
    month: m, today, days,
    // A bill for this month paid outside it keeps its paid date, so it shows in its own column.
    lines: book.lines.map((l) => ({
      id: l.id, day: l.paidDay.slice(0, 7) === m ? l.day : l.paidDay, category: l.category, vendor: l.vendor,
      paid: l.amount, forMonth: l.paidDay.slice(0, 7) === m ? null : m
    })),
    income: [...income].filter(([, d]) => d.otherIncome).map(([day, d]) => ({ day, amount: d.otherIncome }))
  });

  const bills = paid.rows.filter((x) => !notOperatingCost(x.category)).map((x) => ({
    id: x.id, day: x.day, category: x.category || 'No category', vendor: x.vendor || '',
    paid: Number(x.amount) || 0, forMonth: x.for_month || null, belongs: x.for_month || x.day.slice(0, 7)
  }));
  const byMonth = {};
  for (const l of bills) if (l.day.slice(0, 7) === m && l.belongs !== m) byMonth[l.belongs] = r2((byMonth[l.belongs] || 0) + l.paid);
  built.lines = bills.sort((a, b) => (a.day === b.day ? b.paid - a.paid : a.day < b.day ? 1 : -1));
  built.elsewhere = { byMonth, total: r2(Object.values(byMonth).reduce((a, v) => a + v, 0)) };

  const open = Number(unsorted.rows[0]?.v) || 0;
  const notes = profitNotes({ meta: book.meta, income: [...income.values()], unsorted: open, unsortedCount: unsorted.rows[0]?.c });
  return { ...built, notes };
}

/** Say which month a paid line belongs to. The month it was paid in clears the choice. */
export async function setLineMonth(id, forMonth, by = null) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureFinanceSchema();
  await ensureForMonthSchema();
  const { rows } = await query(
    `SELECT id, to_char(incurred_on,'YYYY-MM') AS paid_month, category, amount AS paid FROM expenses WHERE id = $1`, [Number(id) || 0]);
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
