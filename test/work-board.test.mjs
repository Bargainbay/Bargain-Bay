import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { pace, chaseList, cleanPlan } from '../lib/work-board-math.js';
import { unpaidInvoices, openQuotes, setTarget, getTarget } from '../lib/work-board.js';

suite('work board');

test('today’s goal is worked from what was sold before today', () => {
  const p = pace({ today: '2027-01-30', target: 31000, days: [{ d: 1, revenue: 29000 }, { d: 30, revenue: 500 }] });
  equal(p.needToday, 1000);
  equal(p.todaySales, 500);
  equal(p.left, 2);
  equal(pace({ today: '2027-01-30', target: null, days: [] }).needToday, null);
});

test('chase list is biggest money first and drops nothing owed', () => {
  const list = chaseList([{ number: 'A', balance: 50 }, { number: 'B', balance: 0 }], [{ number: 'Q', total: 900 }]);
  equal(list.map((x) => x.ref), ['Q', 'A']);
});

test('balances and open quotes come off the real tables', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query(`INSERT INTO invoices (number, email, name, status, total) VALUES ('INV-1','a@x.test','A','partial',100), ('INV-2','b@x.test','B','paid',80)`);
    await client.query(`INSERT INTO invoice_payments (invoice_id, amount, method) SELECT id, 40, 'cash' FROM invoices WHERE number = 'INV-1'`);
    await client.query(`INSERT INTO quotes (number, email, name, status, total, expires_at) VALUES ($1,'a@x.test','A','open',300, current_date + 5), ($2,'a@x.test','A','open',900, current_date - 5)`, ['Q-1', 'Q-2']);
    equal((await unpaidInvoices()).map((i) => [i.number, i.balance]), [['INV-1', 60]]);
    equal((await openQuotes()).map((q) => q.number), ['Q-1']);
    await setTarget(45000);
    equal(await getTarget(), 45000);
  } finally { done(); }
});

test('goals and to-dos are trimmed, and junk is dropped', () => {
  const p = cleanPlan({ goals: [{ title: ' Grow ', steps: [{ t: 'a', done: 'yes' }, { t: '' }] }, { title: '' }], todos: 'x' });
  equal(p.goals.length, 1);
  equal(p.goals[0].title, 'Grow');
  equal(p.goals[0].steps, [{ t: 'a', done: false }]);
  equal(p.todos, []);
});
