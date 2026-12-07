import { suite, test, assert, equal } from './_harness.mjs';
import { cashFlow, ownerTake, statement, outGroup } from '../lib/owner-money-math.js';
import { ownerHtml, verdict } from '../lib/owner-money-html.js';
import { withTestDb } from './db.mjs';
import { ownerMoney } from '../lib/owner-money.js';
import { sendPnlReport } from '../lib/pnl-email.js';
import { query } from '../lib/db.js';
import { buildMonth } from '../lib/monthly-pnl-math.js';

// A real monthlyPnl total column: 25 of wages earned, 15 paid.
const column = () => buildMonth({ month: '2026-11', today: '2026-12-05',
  days: [{ day: '2026-11-03', productRevenue: 100, cogs: 40, deliveryIn: 10, wagesSent: 15 }],
  lines: [{ id: 1, day: '2026-11-04', category: 'Wages earned', paid: 25 }, { id: 2, day: '2026-11-04', category: 'Fuel', paid: 5 }] }).total;

suite('lib/owner-money: dividends from profit or from cash');

const line = (category, amount, source = 'plaid') => ({ category, amount, source });

test('every money-out line lands in exactly one group, and own pocket moves no company cash', () => {
  const lines = [line('Owner draw - A', 100), line('Loan repayment', 50), line('Supplier Payment Test', 200), line('Wages', 80),
    line('HST remittance (to CRA)', 30), line('Refund (already off sales)', 20), line('Receipt payback', 10),
    line('Passed on (not ours)', 5), line('Rent', 40), line('Tools', 15, 'personal')];
  const c = cashFlow({ customers: 1000, lines, unsorted: 7, otherIn: [{ label: 'Scrap or other sale', amount: 3 }] });
  equal(c.totalOut, 100 + 50 + 200 + 80 + 30 + 20 + 10 + 5 + 40 + 7);
  equal(c.totalIn, 1003);
  equal(c.change, 1003 - c.totalOut);
  equal(outGroup('Contractor work'), 'wages');
});

test('dividends beyond profit after tax and loan came out of cash', () => {
  const t = ownerTake({ profit: 1000, taxRate: 0.1, lines: [line('Owner draw - A', 600), line('Owner draw - B', 500), line('Loan repayment', 100)] });
  equal(t.tax, 100);
  equal(t.draws, 1100);
  equal(t.fromProfit, 800);
  equal(t.fromCash, 300);
  equal(t.left, -300);
  assert(/came out of cash/.test(verdict(t)));
});

test('a loss means every dividend came out of cash; a good month covers them', () => {
  equal(ownerTake({ profit: -500, lines: [line('Owner draw - A', 100)] }).fromCash, 100);
  const good = ownerTake({ profit: 10000, lines: [line('Owner draw - A', 100)] });
  equal(good.fromCash, 0);
  assert(/covered by profit/.test(verdict(good)));
});

test('the statement adds up across months and matches the monthly P&L column, wages not adjusted twice', () => {
  const col = column();
  const s = statement([col, col]);
  equal(s.labour, 50);
  equal(s.wagesPaid, 30, 'cash sent is carried, not counted');
  equal(s.profit3, 2 * col.profit3);
});

test('unreadable balances are said to be unreadable, not zero', () => {
  const books = statement([]);
  const html = ownerHtml({ long: true, months: ['2026-11'], books, take: ownerTake({ profit: 0 }), taxRate: 0.122,
    cash: cashFlow({}), standing: { cash: null, customers: null, suppliers: null, consignment: null, hst: null }, notes: [] });
  assert(/could not be read/.test(html));
  assert(/November 2026/.test(html));
});

test('reads a real database: draws, supplier payments and cash all land in the report', async () => {
  const { done } = await withTestDb();
  try {
    await ownerMoney({ kind: 'monthly', from: '2026-11-01', to: '2026-11-30' });
    const ins = (category, amount) => query(`INSERT INTO expenses (incurred_on, category, amount, source) VALUES ('2026-11-10', $1, $2, 'plaid')`, [category, amount]);
    await ins('Owner draw - A', 700);
    await ins('Supplier Payment Test', 300);
    await ins('Rent', 100);
    const o = await ownerMoney({ kind: 'monthly', from: '2026-11-01', to: '2026-11-30' });
    equal(o.take.draws, 700);
    equal(o.take.fromCash, 700);
    equal(o.books.profit3, -100);
    equal(o.cash.totalOut, 1100);
    assert(o.standing.suppliers === 0);
    const w = await ownerMoney({ kind: 'weekly', from: '2026-11-23', to: '2026-11-29' });
    equal(w.take.draws, 700);       // month so far
    equal(w.cash.totalOut, 0);      // this week only
    const r = await sendPnlReport({ kind: 'monthly', today: '2026-11-30', send: false });
    assert(r.subject.includes('owners took $700.00'));
  } finally { done(); }
});
