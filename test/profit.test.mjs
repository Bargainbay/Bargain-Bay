// One profit figure: the Financial page, the Monthly P&L and the statement must never disagree again.
import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { bucketDay } from '../lib/profit.js';
import { financialDashboard } from '../lib/analytics.js';
import { monthlyPnl, setLineMonth } from '../lib/monthly-pnl.js';
import { profitAndLoss } from '../lib/pnl.js';
import { ensureFinanceSchema } from '../lib/finance.js';
import { ensureBankActivitySchema } from '../lib/bank-activity.js';
import { torontoToday } from '../lib/constants.js';

suite('one profit figure');

test('a bill for another month sits at the edge of that month', () => {
  equal(bucketDay('2026-11-02', null), '2026-11-02');
  equal(bucketDay('2026-11-02', '2026-10'), '2026-10-31');
  equal(bucketDay('2026-11-30', '2026-12'), '2026-12-01');
});

test('FINANCIAL AND MONTHLY P&L AGREE: before HST, right month, wages worked, scrap counted', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb, updated_at timestamptz DEFAULT now())`);
    await ensureFinanceSchema(); await ensureBankActivitySchema();
    const today = torontoToday();
    const month = today.slice(0, 7);
    const { rows: [o] } = await client.query(
      `INSERT INTO orders (order_number,email,name,status,total,hst,subtotal,created_at) VALUES ('BB-P1','a@b.ca','Pat','confirmed',1130,130,1000,now()) RETURNING id`);
    await client.query(`INSERT INTO order_items (order_id,sku,title,price,kind,cost) VALUES ($1,'A-1','Fridge',900,'unit',400), ($1,NULL,'Delivery',100,'service',NULL)`, [o.id]);
    const spend = async (cat, amount, tax) => (await client.query(
      'INSERT INTO expenses (incurred_on, category, vendor, amount, tax) VALUES ($1,$2,$3,$4,$5) RETURNING id', [today, cat, 'x', amount, tax])).rows[0].id;
    await spend('Fuel', 100, 13);
    const late = await spend('Software', 50, 0);
    await spend('Wages', 300, 0); // sent this month; the clock says 8 hours at $20 were worked
    await setLineMonth(late, new Date(Date.parse(`${month}-01T12:00:00Z`) - 864e5).toISOString().slice(0, 7));
    const { rows: [e] } = await client.query(`INSERT INTO employees (email, name) VALUES ('sam@b.ca','Sam') RETURNING id`);
    await client.query(`INSERT INTO staff_shifts (employee_id, started_at, ended_at, rate)
      VALUES ($1, ($2::date + time '00:00') AT TIME ZONE 'America/Toronto', ($2::date + time '08:00') AT TIME ZONE 'America/Toronto', 20)`, [e.id, `${month}-01`]);
    await client.query(`INSERT INTO bank_activity (ext_id, activity_date, amount, pending, income_category) VALUES ('s1',$1,60,false,'Scrap or other sale')`, [today]);

    const f = await financialDashboard('month');
    const m = await monthlyPnl(month);
    equal(f.kpis.labor, 160, 'wages worked, not the $300 sent');
    equal(f.kpis.expenses, 100, 'before HST, and the late bill belongs to last month');
    equal(f.kpis.netProfit, 1000 - 400 + 60 - 100 - 160);
    equal(m.total.profit3, f.kpis.netProfit, 'the two pages agree');
    equal(m.total.productRevenue + m.total.deliveryIn, f.kpis.revenue);
    equal(m.total.wagesSent, 300, 'cash sent is still shown');
    const st = (await profitAndLoss('month')).current;
    equal(st.netProfit, f.kpis.netProfit, 'the accountant statement agrees too');
    equal(st.labor, 160); equal(st.expenses, 100); equal(st.otherIncome, 60);
  } finally { done(); }
});
