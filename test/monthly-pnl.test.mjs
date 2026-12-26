// The month's P&L by week: three profits, late bills moved to their own month.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { buildMonth, weeksOf, blockOf, shiftMonth, lastDayOf } from '../lib/monthly-pnl-math.js';
import { monthlyPnl, setLineMonth } from '../lib/monthly-pnl.js';
import { ensureFinanceSchema } from '../lib/finance.js';
import { ensureBankActivitySchema } from '../lib/bank-activity.js';
import { torontoToday } from '../lib/constants.js';

suite('monthly P&L arithmetic');
test('WEEKS RUN MONDAY TO SUNDAY, CUT TO THE MONTH, AND ONLY ONCE STARTED', () => {
  const all = weeksOf('2026-12', '2026-12-31');
  equal(all.map((w) => `${w.from.slice(8)}-${w.to.slice(8)}`).join(','), '01-06,07-13,14-20,21-27,28-31');
  equal(all.reduce((a, w) => a + w.days, 0), 31);
  equal(weeksOf('2026-12', '2026-12-08').length, 2);
  equal(lastDayOf('2027-02'), '2027-02-28'); equal(shiftMonth('2026-12', 1), '2027-01');
});
test('costs fall in the right block', () => {
  for (const c of ['Wages', 'Commission', 'Menan - Contractor work']) equal(blockOf(c), 'labour', c);
  for (const c of ['Truck (lease, plates, upkeep)', 'Fuel', 'Fuel / delivery', 'Delivery (carriers we pay)', 'Product pick up']) equal(blockOf(c), 'delivery', c);
  for (const c of ['Rent / storage', 'Card & bank fees', 'Advertising - Google', 'Insurance']) equal(blockOf(c), 'other', c);
});
test('PROFIT 1, 2 AND 3, WITH LATE BILLS COUNTED IN THEIR OWN MONTH', () => {
  const r = buildMonth({
    month: '2026-12', today: '2026-12-09',
    days: [{ day: '2026-12-02', productRevenue: 1000, cogs: 400, deliveryIn: 95, wagesSent: 150 }, { day: '2026-12-08', productRevenue: 500, cogs: 200, deliveryIn: 0 }],
    lines: [
      { id: 1, day: '2026-12-02', category: 'Fuel', paid: 50, forMonth: null },
      { id: 2, day: '2026-12-02', category: 'Wages', paid: 100, forMonth: null },
      { id: 3, day: '2026-12-02', category: 'Advertising', paid: 70, forMonth: '2026-11' },
      { id: 4, day: '2027-01-04', category: 'Software', paid: 20, forMonth: '2026-12' },
      { id: 5, day: '2026-12-08', category: 'Rent / storage', paid: 300, forMonth: null }
    ],
    income: [{ day: '2026-12-08', amount: 40 }]
  });
  const [w1, w2] = r.weeks;
  equal(w1.days, 6); equal(w2.days, 3, 'the week in progress counts only the days it has had'); equal(r.total.days, 9);
  equal(w1.profit1, 645); equal(w1.profit2, 545); equal(w1.profit3, 545);
    equal(w2.profit3, 40);
  equal(w1.wagesSent, 150, 'cash sent is shown, not counted');
  equal(r.outside.profit3, -20);
  equal(r.total.profit3, 565);
  equal(Math.round((w1.profit3 + w2.profit3 + r.outside.profit3) * 100) / 100, r.total.profit3, 'the columns add up');
  equal(r.elsewhere.total, 70); equal(r.elsewhere.byMonth['2026-11'], 70);
  equal(r.target.productRevenue, 112600);
  assert(w2.draw === 0, 'a losing week supports no dividend');
});

test('a carrier bill is the month\'s, not the week\'s', () => {
  const r = buildMonth({ month: '2026-12', today: '2026-12-09', days: [{ day: '2026-12-02', productRevenue: 1000, cogs: 400, deliveryIn: 0 }],
    lines: [{ id: 1, day: '2026-12-02', category: 'Delivery (carriers we pay)', paid: 725, forMonth: null }] });
  equal(r.weeks[0].profit3, 600); equal(r.carriers.profit3, -725); equal(r.total.profit3, -125); equal(r.total.draw, 0, 'a loss supports no dividend');
});

suite('monthly P&L feed');
test('it reads bills paid, skips money that is not a cost, and a moved bill leaves the month', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb, updated_at timestamptz DEFAULT now())`);
    await ensureFinanceSchema(); await ensureBankActivitySchema();
    const today = torontoToday();
    const month = today.slice(0, 7);
    const ins = (cat, amount) => client.query('INSERT INTO expenses (incurred_on, category, vendor, amount) VALUES ($1,$2,$3,$4) RETURNING id', [today, cat, 'x', amount]);
    const ad = (await ins('Advertising', 80)).rows[0].id;
    await ins('Owner draw - Sai', 500);
    await ins('Fuel', 20);
    let r = await monthlyPnl(month);
    equal(r.total.otherTotal, 80); equal(r.total.deliveryTotal, 20); equal(r.total.profit3, -100);
    const prev = shiftMonth(month, -1);
    await setLineMonth(ad, prev, 'owner@x.ca');
    r = await monthlyPnl(month);
    equal(r.total.otherTotal, 0); equal(r.elsewhere.byMonth[prev], 80);
    equal((await monthlyPnl(prev)).total.otherTotal, 80, 'it counts where it belongs');
    await setLineMonth(ad, month);
    equal((await monthlyPnl(month)).total.otherTotal, 80, 'moving it back clears the choice');
    let refused = false;
    try { await setLineMonth(ad, shiftMonth(month, 6)); } catch { refused = true; }
    assert(refused, 'not half a year into the future');
  } finally { done(); }
});

test('profit steps add up and match the month total', async () => {
  const { profitSteps } = await import('../lib/monthly-pnl-math.js');
  const s = profitSteps([{ sales: 1000, cogs: 400, otherIncome: 20, missingSales: 0 }],
    [{ category: 'Fuel', amount: 50 }, { category: 'Wages earned', amount: 100 }, { category: 'Rent', amount: 200 }]);
  equal([s.profit1, s.profit2, s.profit3].join(), "550,450,270");
});

test('a week of exactly the needed Profit 3 covers the dividend', async () => {
  const { dividendCheck, PROFIT3_PER_WEEK } = await import('../lib/monthly-pnl-math.js');
  const d = dividendCheck(PROFIT3_PER_WEEK, 7);
  equal([d.gap, d.draw, Math.round(d.supports)].join(), '0,5000,5000');
});
