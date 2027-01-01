// The owner's work board: real sales, unpaid invoices, open quotes and follow-ups.
// Read-only apart from the monthly target. Sales are monthDays(), the same figures
// as the Sales dashboard. A part that cannot be read comes back null and the page
// says so; it is never shown as zero.
import { query, hasDb } from './db';
import { monthDays } from './analytics';
import { myDay } from './crm';
import { getSetting, setSetting, getSettingStrict } from './settings';
import { torontoToday } from './constants';
import { pace, chaseList, cleanPlan, with2027Goals } from './work-board-math';

const KEY = 'work_board_target';

export async function getTarget() {
  const v = Number((await getSetting(KEY, null))?.month);
  return v > 0 ? v : null;
}

export async function setTarget(month) {
  const n = Math.round(Number(month));
  if (!(n > 0 && n <= 100_000_000)) throw new Error('Enter a monthly target in dollars.');
  await setSetting(KEY, { month: n });
  return n;
}

const PLAN_KEY = 'work_board_plan';
export async function getPlan() { return cleanPlan(await getSetting(PLAN_KEY, null)); }
export async function setPlan(plan) {
  const clean = cleanPlan(plan);
  await setSetting(PLAN_KEY, clean);
  return clean;
}

// Loads the 2027 goals and a first monthly target once. Anything already there wins, and
// once the marker is saved a goal the owner deletes stays deleted. Strict reads: a failed
// read must not look like an empty board and be written over.
const SEEDED = 'work_board_seed_2027';
export const FIRST_TARGET = 150000;
export async function seedBoard() {
  if (!hasDb()) return;
  try {
    if (await getSettingStrict(SEEDED)) return;
    await setSetting(PLAN_KEY, with2027Goals(await getSettingStrict(PLAN_KEY)));
    if (!(Number((await getSettingStrict(KEY))?.month) > 0)) await setSetting(KEY, { month: FIRST_TARGET });
    await setSetting(SEEDED, true);
  } catch (e) { console.error('work board seed:', e?.message); }
}

export async function unpaidInvoices() {
  const { rows } = await query(`
    SELECT i.number, COALESCE(NULLIF(i.name,''), i.email) AS name, i.phone,
           i.total - COALESCE(i.refund_total,0)
             - (SELECT COALESCE(SUM(p.amount),0) FROM invoice_payments p WHERE p.invoice_id = i.id) AS balance,
           ((now() AT TIME ZONE 'America/Toronto')::date - (i.created_at AT TIME ZONE 'America/Toronto')::date) AS age
      FROM invoices i
     WHERE i.status IN ('open','partial')`);
  return rows.map((r) => ({ ...r, balance: Number(r.balance) || 0, age: Number(r.age) || 0 })).filter((r) => r.balance > 0.005);
}

export async function openQuotes() {
  const { rows } = await query(`
    SELECT q.number, COALESCE(NULLIF(q.name,''), q.email) AS name, q.total,
           (SELECT c.phone FROM customers c WHERE lower(c.email) = lower(q.email) LIMIT 1) AS phone,
           ((now() AT TIME ZONE 'America/Toronto')::date - (q.created_at AT TIME ZONE 'America/Toronto')::date) AS age,
           (q.expires_at - (now() AT TIME ZONE 'America/Toronto')::date) AS expires_in
      FROM quotes q
     WHERE q.status = 'open' AND q.number IS NOT NULL
       AND (q.expires_at IS NULL OR q.expires_at >= (now() AT TIME ZONE 'America/Toronto')::date)`);
  return rows.map((r) => ({
    number: r.number, name: r.name, phone: r.phone, total: Number(r.total) || 0,
    age: Number(r.age) || 0, expiresIn: r.expires_in == null ? null : Number(r.expires_in)
  }));
}

export async function workBoard(email) {
  if (!hasDb()) return null;
  const soft = (p) => p.catch((e) => { console.error('work board:', e?.message); return null; });
  const month = torontoToday().slice(0, 7);
  const [sales, invoices, quotes, tasks, target] = await Promise.all([
    soft(monthDays([month])), soft(unpaidInvoices()), soft(openQuotes()), soft(myDay({ email })), getTarget()
  ]);
  const sum = (list, k) => list.reduce((a, x) => a + x[k], 0);
  return {
    target,
    sales: sales ? pace({ today: sales.today, target, days: sales.months[month] || [] }) : null,
    owing: invoices ? { total: sum(invoices, 'balance'), count: invoices.length } : null,
    quoted: quotes ? { total: sum(quotes, 'total'), count: quotes.length } : null,
    chase: chaseList(invoices || [], quotes || []),
    missing: [!sales && 'sales', !invoices && 'unpaid invoices', !quotes && 'quotes', !tasks && 'follow-ups'].filter(Boolean),
    tasks: tasks ? [...tasks.overdue.map((t) => ({ ...t, when: 'Overdue' })), ...tasks.today.map((t) => ({ ...t, when: 'Today' })), ...tasks.unowned.map((t) => ({ ...t, when: 'Nobody’s' }))].slice(0, 12) : []
  };
}
