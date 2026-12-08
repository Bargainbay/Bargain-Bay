// The Manager's automatic money jobs: quiet when nothing is wrong, each problem once,
// and an unreadable source is said out loud.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureAutoSchema } from '../lib/manager-auto.js';
import { setSetting } from '../lib/settings.js';
import { hstRemittance } from '../lib/analytics.js';
import { JOBS } from '../lib/manager-auto-rules.js';
import { JOBS_MONEY, PLANS_MONEY, AFTER_MONEY, hstForQuarter } from '../lib/manager-auto-money.js';

suite('manager automatic money jobs');

const at = (day, hhmm = '12:30') => new Date(`${day}T${hhmm}:00-05:00`);
const NOW = at('2026-11-23');

async function db() {
  const t = await withTestDb();
  await ensureJobSchema();
  await ensureAutoSchema();
  return t;
}
// What the runner does after a message goes.
async function sent(client, job, items) {
  for (const i of items) await client.query('INSERT INTO manager_auto_sends (job, ref) VALUES ($1,$2)', [job, i.ref]);
}
let n = 100;
async function order(client, { at: when = '2026-11-22T15:00:00Z', email = 'a@x.ca', status = 'confirmed', total = 113, hst = 13, items = [] } = {}) {
  n += 1;
  const o = (await client.query(
    `INSERT INTO orders (order_number, name, email, total, hst, status, delivery_method, created_at) VALUES ($1,'Ariel Smith',$2,$3,$4,$5,'delivery',$6) RETURNING id`,
    [`BB-${n}`, email, total, hst, status, when])).rows[0];
  for (const i of items) await client.query('INSERT INTO order_items (order_id, sku, title, price, kind, cost) VALUES ($1,$2,$3,$4,$5,$6)', [o.id, i.sku || null, i.title, i.price, i.kind || 'unit', i.cost ?? null]);
  return { id: o.id, number: `BB-${n}` };
}

test('names do not collide, and only the customer job starts off', () => {
  for (const [k, j] of Object.entries(JOBS_MONEY)) {
    assert(!JOBS[k] || JOBS[k].label === j.label, `${k} is taken`);
    assert(PLANS_MONEY[k], `${k} has no plan`);
    equal(j.defaultOn, j.audience !== 'customer', k);
  }
  equal(Object.keys(PLANS_MONEY).length, Object.keys(JOBS_MONEY).length);
});

test('every plan runs on an empty database', async () => {
  const { done } = await db();
  try {
    const deps = { forecast: async () => ({ error: 'There is not enough bank history to forecast from.' }), unbacked: async () => ({ ok: true, entries: [] }) };
    for (const [k, plan] of Object.entries(PLANS_MONEY)) {
      if (k === 'money_review_ask') continue;
      const items = await plan({ now: NOW, ...deps });
      assert(!items.length, `${k}: ${items[0]?.body}`);
    }
  } finally { done(); }
});

test('supplier bills: due soon once, held ones left out, missing terms named', async () => {
  const { client, done } = await db();
  try {
    const s = (await client.query(`INSERT INTO suppliers (name, name_key, terms_days) VALUES ('Second Shop','secondshop',30) RETURNING id`)).rows[0].id;
    const bill = (num, date, sid = s) => client.query(`INSERT INTO purchase_invoices (vendor, invoice_number, invoice_date, total, supplier_id) VALUES ('Second Shop',$1,$2,1000,$3)`, [num, date, sid]);
    await bill('A1', '2026-10-26');            // due Nov 25
    await bill('A2', '2026-11-20');            // due Dec 20
    await bill('PS-INV117078', '2026-10-26');  // held on purpose
    await bill('A3', '2026-11-01', null);      // no terms
    const items = await PLANS_MONEY.money_bill_due({ now: NOW });
    equal(items.length, 1);
    assert(items[0].body.includes('A1') && items[0].body.includes('2026-11-25'));
    assert(!items[0].body.includes('A2') && !items[0].body.includes('117078'));
    assert(items[0].body.includes('no payment terms'));
    await sent(client, 'money_bill_due', items);
    equal(await PLANS_MONEY.money_bill_due({ now: NOW }), []);
  } finally { done(); }
});

test('cash: warns on a likely shortfall, quiet on thin data, says when it cannot tell', async () => {
  const { done } = await db();
  try {
    const plan = (f) => PLANS_MONEY.money_cash_short({ now: NOW, forecast: async () => f });
    const base = { start: 5000, floor: 0, basedOnWeeks: 8, rows: [{ week: 1, expected: 1000 }, { week: 2, expected: -3000 }] };
    const [a] = await plan(base);
    equal(a.channel, 'owner'); assert(a.speak.includes('two weeks'));
    equal(await plan({ ...base, rows: [{ week: 1, expected: 10 }, { week: 2, expected: 10 }, { week: 3, expected: -1 }] }), []);
    equal(await plan({ ...base, basedOnWeeks: 2 }), []);
    equal(await plan({ error: 'There is not enough bank history to forecast from.' }), []);
    assert((await plan({ error: 'I do not have a bank balance, so I will not forecast cash.' }))[0].body.includes('could not check'));
  } finally { done(); }
});

test('below cost: the sale is named once; a profitable one is not', async () => {
  const { client, done } = await db();
  try {
    const bad = await order(client, { items: [{ title: 'Fridge', price: 300, cost: 500 }] });
    const good = await order(client, { items: [{ title: 'Stove', price: 900, cost: 500 }, { title: 'Trade-in', price: -800, kind: 'trade_in' }] });
    const items = await PLANS_MONEY.money_below_cost({ now: NOW });
    assert(items[0].body.includes(bad.number) && !items[0].body.includes(good.number));
    await sent(client, 'money_below_cost', items);
    equal(await PLANS_MONEY.money_below_cost({ now: NOW }), []);
  } finally { done(); }
});

test('payments: a same-day double and an unbacked e-transfer; a deposit plus balance is not one', async () => {
  const { client, done } = await db();
  try {
    const inv = async (num) => (await client.query(`INSERT INTO invoices (number, email, name, status, total) VALUES ($1,'b@x.ca','Buyer','partial',1000) RETURNING id`, [num])).rows[0].id;
    const pay = (id, when) => client.query(`INSERT INTO invoice_payments (invoice_id, amount, method, paid_at) VALUES ($1,500,'Cash',$2)`, [id, when]);
    const a = await inv('INV-1'); await pay(a, '2026-11-20T15:00:00Z'); await pay(a, '2026-11-20T16:00:00Z');
    const b = await inv('INV-2'); await pay(b, '2026-11-19T15:00:00Z'); await pay(b, '2026-11-21T16:00:00Z');
    const unbacked = async () => ({ ok: true, entries: [{ invoice: 'INV-9', amount: 40, date: '2026-11-20' }, { invoice: 'INV-10', amount: 41, date: '2026-11-23' }] });
    const [item] = await PLANS_MONEY.money_double_payment({ now: NOW, unbacked });
    assert(item.body.includes('INV-1 ') && !item.body.includes('INV-2 '));
    assert(item.body.includes('INV-9') && !item.body.includes('INV-10'));
    const [blind] = await PLANS_MONEY.money_double_payment({ now: NOW, unbacked: async () => ({ ok: false, reason: 'The service mailbox is not connected.' }) });
    assert(blind.body.includes('could not check'));
  } finally { done(); }
});

test('quotes: the rep is emailed and gets one task; nothing goes to the customer', async () => {
  const { client, done } = await db();
  try {
    await client.query(`INSERT INTO quotes (number, email, name, status, total, created_at, expires_at) VALUES ('Q-1','c@x.ca','Cara','open',900,'2026-11-20T15:00:00Z','2026-12-05'), ('Q-2','d@x.ca','Dan','open',100,'2026-11-22T15:00:00Z','2026-12-05')`);
    await client.query(`INSERT INTO leads (email, owner_email, contact_name) VALUES ('c@x.ca','rep@bargainbay.ca','Cara')`);
    const items = await PLANS_MONEY.money_quote_followup({ now: NOW });
    equal(items.length, 1);
    equal(items[0].to, 'rep@bargainbay.ca');
    assert(items[0].body.includes('Q-1') && !items[0].body.includes('Q-2'));
    await AFTER_MONEY.money_quote_followup(items[0]);
    await AFTER_MONEY.money_quote_followup(items[0]);
    const { rows } = await client.query('SELECT title, owner_email FROM customer_tasks');
    equal(rows, [{ title: 'Follow up quote Q-1', owner_email: 'rep@bargainbay.ca' }]);
    equal(await PLANS_MONEY.money_quote_followup({ now: NOW }), []);
  } finally { done(); }
});

test('review ask: once, the day after, never to somebody who opted out', async () => {
  const { client, done } = await db();
  try {
    const deliver = async (email, when = '2026-11-22T18:00:00Z') => {
      const o = await order(client, { email, status: 'delivered', at: '2026-11-18T15:00:00Z' });
      n += 1;
      await client.query(`INSERT INTO jobs (job_number, type, status, job_date, order_id, completed_at) VALUES ($1,'delivery','done','2026-11-22',$2,$3)`, [`RS-${n}`, o.id, when]);
    };
    await deliver('happy@x.ca'); await deliver('out@x.ca'); await deliver('today@x.ca', '2026-11-23T15:00:00Z');
    await client.query(`INSERT INTO consent_events (channel, identity, event, source) VALUES ('email','out@x.ca','withdrawn','unsubscribe')`);
    const [noLink] = await PLANS_MONEY.money_review_ask({ now: NOW });
    equal(noLink.ref, 'no-review-link');
    await setSetting('google_review_url', 'https://g.page/r/abc/review');
    const items = await PLANS_MONEY.money_review_ask({ now: NOW });
    equal(items.map((i) => i.to), ['happy@x.ca']);
    assert(items[0].html.includes('g.page/r/abc') && items[0].html.includes('Unsubscribe'));
    await AFTER_MONEY.money_review_ask(items[0]);
    equal(await PLANS_MONEY.money_review_ask({ now: NOW }), []);
  } finally { done(); }
});

test('supplier paperwork: a waiting invoice and unbilled stock', async () => {
  const { client, done } = await db();
  try {
    await client.query(`INSERT INTO intake_queue (vendor, invoice, status, created_at) VALUES ('Acme','X-1','pending','2026-11-18T12:00:00Z'), ('Acme','X-2','pending','2026-11-23T12:00:00Z')`);
    const po = (await client.query(`INSERT INTO purchase_orders (vendor, order_number) VALUES ('Acme','PO-7') RETURNING id`)).rows[0].id;
    const line = (await client.query(`INSERT INTO purchase_order_lines (po_id, qty, qty_received) VALUES ($1,2,2) RETURNING id`, [po])).rows[0].id;
    await client.query(`INSERT INTO purchase_order_receipts (po_id, line_id, qty, received_at) VALUES ($1,$2,2,'2026-11-10T12:00:00Z')`, [po, line]);
    const [item] = await PLANS_MONEY.money_supplier_missing({ now: NOW });
    assert(item.body.includes('X-1') && !item.body.includes('X-2') && item.body.includes('PO-7'));
  } finally { done(); }
});

test('ads: spend with no lead is named; with a lead it is quiet; no lead data is said', async () => {
  const { client, done } = await db();
  try {
    await client.query(`INSERT INTO ad_spend (spent_on, channel, amount) VALUES ('2026-11-20','Google Ads',250), ('2026-11-20','Facebook',250)`);
    assert((await PLANS_MONEY.money_ad_waste({ now: NOW }))[0].body.includes('cannot judge'));
    await client.query(`INSERT INTO leads (source, utm_source, contact_name, created_at) VALUES ('social','meta','L','2026-11-20T12:00:00Z')`);
    const [item] = await PLANS_MONEY.money_ad_waste({ now: NOW });
    assert(item.body.includes('Google') && !item.body.includes('Facebook'));
  } finally { done(); }
});

test('targets: only a rep far behind, and not in the first week', async () => {
  const { done } = await db();
  try {
    const card = (day) => async () => ({ quota: { ready: true, day, daysInMonth: 30, monthStart: '2026-11-01', rows: [
      { key: 'a', name: 'Ana', quota: { revenue: 30000 }, actual: { revenue: 5000 } },
      { key: 'b', name: 'Bo', quota: { revenue: 30000 }, actual: { revenue: 18000 } },
      { key: 'c', name: 'Cy', quota: null, actual: { revenue: 0 } }] } });
    const [item] = await PLANS_MONEY.money_sales_behind({ now: NOW, scorecard: card(23) });
    assert(item.body.includes('Ana') && !item.body.includes('Bo') && !item.body.includes('Cy'));
    equal(await PLANS_MONEY.money_sales_behind({ now: NOW, scorecard: card(3) }), []);
  } finally { done(); }
});

test('HST: the dashboard figure when due within three weeks, quiet once paid', async () => {
  const { client, done } = await db();
  try {
    await order(client, { at: '2026-09-10T15:00:00Z', total: 1130, hst: 130 });
    await client.query(`INSERT INTO purchase_invoices (vendor, invoice_number, invoice_date, total, tax) VALUES ('Acme','T1','2026-09-05',226,26)`);
    const dash = await hstRemittance('month');
    if (dash.year === 2026) equal(await hstForQuarter(2026, 3), dash.quarters.find((q) => q.quarter === 'Q3').net);
    equal(await hstForQuarter(2026, 3), 104);
    equal(await PLANS_MONEY.money_hst_due({ now: at('2026-10-01') }), []);
    const [item] = await PLANS_MONEY.money_hst_due({ now: at('2026-10-20') });
    assert(item.body.includes('$104') && item.body.includes('2026-10-31'), item.body);
    assert(item.body.includes('not the whole quarter'));
    await client.query(`INSERT INTO expenses (incurred_on, category, amount) VALUES ('2026-10-19','HST remittance (to CRA)',104)`);
    equal(await PLANS_MONEY.money_hst_due({ now: at('2026-10-20') }), []);
  } finally { done(); }
});
