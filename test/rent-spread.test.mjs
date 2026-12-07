import { suite, test, assert, equal } from './_harness.mjs';
import { spreadRent, isRent } from '../lib/rent-spread.js';
import { withTestDb } from './db.mjs';
import { upsertExpense } from '../lib/finance.js';
import { torontoToday } from '../lib/constants.js';
import { wagesEarned } from '../lib/payroll-week.js';
import { ensurePayLedgerSchema } from '../lib/pay-ledger.js';
import { financialDashboard } from '../lib/analytics.js';
import { financeInsights } from '../lib/finance-insights.js';

suite('rent by the day');
const dec = [{ month: '2026-12', category: 'Rent / storage', amount: 3100 }];
const total = (r) => r.reduce((s, x) => s + x.amount, 0);

test('month to date counts only the days so far', () => {
  equal(total(spreadRent(dec, '2026-12-01', '2027-01-01', '2026-12-07')), 700);
});

test('a finished month counts exactly what was paid', () => {
  equal(total(spreadRent(dec, '2026-12-01', '2027-01-01', '2027-01-15')), 3100);
});

test('a week across two months takes each month at its own rate', () => {
  const rows = [{ month: '2026-11', category: 'Rent / storage', amount: 3000 }, ...dec];
  // Nov 30 (100) + Dec 1-6 (600)
  equal(total(spreadRent(rows, '2026-11-30', '2026-12-07', '2026-12-07')), 700);
});

test('only rent is rent', () => {
  assert(isRent('Rent / storage'));
  assert(!isRent('Rental truck'));
  assert(!isRent('Insurance'));
});

test('the Financial page counts the days so far and still reports what was paid', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS ad_spend (spent_on date, amount numeric, channel text, campaign text)`);
    const { rows: [now] } = await client.query(`SELECT to_char(date_trunc('month', now() AT TIME ZONE 'America/Toronto'), 'YYYY-MM-DD') AS first,
      extract(day from now() AT TIME ZONE 'America/Toronto')::int AS day,
      extract(day from date_trunc('month', now() AT TIME ZONE 'America/Toronto') + interval '1 month - 1 day')::int AS days`);
    await upsertExpense({ incurredOn: now.first, vendor: 'Landlord', category: 'Rent / storage', amount: 3100, extId: 'rent:1', source: 'plaid' });
    const d = await financialDashboard('month');
    const share = Math.round((3100 * now.day * 100) / now.days) / 100;
    equal(d.rent.paid, 3100);
    equal(d.rent.counted, share);
    equal(d.kpis.expenses, share);
    equal((await financialDashboard('today')).rent.counted, Math.round((3100 * 100) / now.days) / 100);
    // The month-by-month table must not disagree with the cards.
    await client.query(`INSERT INTO orders (order_number,email,name,status,total,hst,subtotal,created_at) VALUES ('BB-R1','a@b.ca','A','confirmed',113,13,100,now())`);
    equal((await financeInsights({ period: 'month', bankroll: null })).trend.rows[0].costs, share);
  } finally { done(); }
});

test('a week counts pay earned on the clock, not last week\'s pay or a carrier bill sent in it', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS ad_spend (spent_on date, amount numeric, channel text, campaign text)`);
    const today = torontoToday();
    await upsertExpense({ incurredOn: today, vendor: 'Pat', category: 'Wages', amount: 900, extId: 'w:1', source: 'plaid' });
    await upsertExpense({ incurredOn: today, vendor: 'Carrier', category: 'Delivery (carriers we pay)', amount: 725, extId: 'c:1', source: 'plaid' });
    const { rows: [e] } = await client.query(`INSERT INTO employees (email, name) VALUES ('pat@b.ca','Pat') RETURNING id`);
    await client.query(`INSERT INTO staff_shifts (employee_id, started_at, ended_at, rate) VALUES
      ($1, ($2::date + time '09:00') AT TIME ZONE 'America/Toronto', ($2::date + time '13:00') AT TIME ZONE 'America/Toronto', 20)`, [e.id, today]);
    const week = await financialDashboard('week');
    equal(week.kpis.labor, 80); equal(week.kpis.expenses, 0);
    equal([week.monthOnly.wages, week.monthOnly.carriers], [900, 725]);
    const month = await financialDashboard('month');
    equal(month.kpis.labor, 80, 'a month counts wages as worked too'); equal(month.kpis.expenses, 725);
    equal(month.kpis.wagesPaid, 900, 'what was sent is still reported');
  } finally { done(); }
});

test('wages sit in the month they were earned; somebody who never clocks counts when paid', async () => {
  const { client, done } = await withTestDb();
  try {
    await ensurePayLedgerSchema();
    const { rows: [e] } = await client.query(`INSERT INTO employees (email, name) VALUES ('pat@b.ca','Pat') RETURNING id`);
    for (const day of ['2026-11-30', '2026-12-01']) {
      await client.query(`INSERT INTO staff_shifts (employee_id, started_at, ended_at, rate) VALUES
        ($1, ($2::date + time '09:00') AT TIME ZONE 'America/Toronto', ($2::date + time '14:00') AT TIME ZONE 'America/Toronto', 20)`, [e.id, day]);
    }
    await client.query(`INSERT INTO pay_ledger (person, kind, amount, paid_on, how) VALUES ('Pat','paid',999,'2026-12-01','bank'), ('Alvin','paid',50,'2026-12-01','cash')`);
    await client.query(`INSERT INTO pay_ledger (person, kind, amount, period_start, period_end, source) VALUES ('Pat','owed',100,'2026-11-30','2026-11-30','hours'), ('Pat','owed',70,'2026-11-30','2026-12-06','manual')`);
    const nov = await wagesEarned('2026-11-01', '2026-11-30');
    const dec = await wagesEarned('2026-12-01', '2026-12-01');
    equal(nov.total, 110, 'Nov 30: 100 on the clock and a seventh of the bonus');
    equal(dec.total, 160, 'Dec 1: 100 on the clock, 10 of the bonus, Alvin 50; the 999 sent is not a cost again');
  } finally { done(); }
});
