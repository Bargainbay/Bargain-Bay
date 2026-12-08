// The Manager's money questions: affordability, who to pay, leaks, per-delivery
// profit, deposits, odd payments, break even, and the two automatic jobs.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureShiftSchema } from '../lib/shifts.js';
import { torontoToday } from '../lib/constants.js';
import {
  TOOLS_MONEYQ, NAMES_MONEYQ, GATED_MONEYQ, JOBS_BRAINMONEY, PLANS_BRAINMONEY,
  runToolMONEYQ, readBackMONEYQ, dayFrom, referencesIn
} from '../lib/manager-brain-money.js';

suite('manager — money questions');

const today = torontoToday();
const addDays = (iso, k) => new Date(Date.parse(`${iso}T12:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);
const noon = (iso) => `${iso}T17:00:00Z`;
const ask = (report, input = {}, ctx = {}) => runToolMONEYQ('money_insight', { report, ...input }, ctx, async () => { throw new Error('must not log'); });

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureShiftSchema();
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    done();
  }
}

const one = async (sql, p) => (await query(sql, p)).rows[0];
let seq = 0;
async function order({ name = 'Ann Lee', day = today, lines = [], status = 'delivered', delivered = null, method = 'pickup' }) {
  seq += 1;
  const sum = lines.reduce((a, l) => a + l.price, 0);
  const { id } = await one(
    `INSERT INTO orders (order_number, email, name, status, subtotal, hst, total, delivery_method, created_at)
     VALUES ($1,$2,$3,$4,$5,0,$5,$6,$7) RETURNING id`,
    [`BB-T${seq}`, `${name.split(' ')[0].toLowerCase()}@example.com`, name, status, sum, method, noon(day)]);
  if (delivered) await query('UPDATE orders SET delivered_at = $2 WHERE id = $1', [id, noon(delivered)]);
  for (const l of lines) {
    await query('INSERT INTO order_items (order_id, sku, title, price, kind, cost) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, l.sku || null, l.title || 'Fridge', l.price, l.kind || 'unit', l.cost ?? null]);
  }
  return id;
}
async function invoice({ name = 'Ann Lee', total = 1000, status = 'open', due = null, orderId = null }) {
  seq += 1;
  return one(
    `INSERT INTO invoices (number, email, name, status, subtotal, hst, total, due_date, order_id)
     VALUES ($1,$2,$3,$4,$5,0,$5,$6,$7) RETURNING id, number`,
    [`INV-T${seq}`, `${name.split(' ')[0].toLowerCase()}@example.com`, name, status, total, due, orderId]);
}
const pay = (invoiceId, amount, { day = today, note = null, method = 'E-transfer' } = {}) => one(
  'INSERT INTO invoice_payments (invoice_id, amount, method, note, paid_at) VALUES ($1,$2,$3,$4,$5) RETURNING id',
  [invoiceId, amount, method, note, noon(day)]);
const supplier = async (name, terms) => (await one('INSERT INTO suppliers (name, name_key, terms_days) VALUES ($1,$2,$3) RETURNING id', [name, name.toLowerCase(), terms])).id;
const bill = (vendor, number, total, daysAgo, supplierId = null) => query(
  'INSERT INTO purchase_invoices (vendor, invoice_number, invoice_date, subtotal, total, supplier_id) VALUES ($1,$2,$3,$4,$4,$5)',
  [vendor, number, addDays(today, -daysAgo), total, supplierId]);

const forecast = (over = {}) => async () => ({ start: 50000, weeklyIn: 14000, weeklyOut: 14000, floor: 5000, basedOnWeeks: 8, balanceOld: false, balanceAsOf: null, notRead: [], ...over });

test('one read-only tool, and an unknown question is refused', async () => {
  equal(TOOLS_MONEYQ.length, 1);
  assert(NAMES_MONEYQ.has('money_insight') && GATED_MONEYQ.length === 0);
  equal(await readBackMONEYQ('money_insight', {}), 'money_insight');
  assert((await ask('constructor')).error);
  for (const k of Object.keys(JOBS_BRAINMONEY)) assert(typeof PLANS_BRAINMONEY[k] === 'function', k);
  equal(dayFrom('2026-12-11', '2026-12-08'), '2026-12-11');
  equal(dayFrom('Friday', '2026-12-08'), '2026-12-11');
  equal(referencesIn('ref CA1234XY for INV-1204 on 2026-12-05').join(), 'CA1234XY');
  equal(referencesIn('Web order confirmed paid (backfilled 2026-12-05)').length, 0);
});

test('affordability: bills due count, held ones do not, and the bank must be known', () => db(async () => {
  const s = await supplier('SecondShop', 10);
  await bill('SecondShop', 'S-1', 8000, 8, s);
  await bill('Pro', 'PS-INV117078', 16950, 90, s);
  const yes = await ask('what_if', { amount: 10000, date: addDays(today, 3) }, { forecast: forecast() });
  equal(yes.verdict, 'yes');
  assert(yes.rows.join(' ').includes('$8,000.00') && yes.rows.join(' ').includes('PS-INV117078'), yes.rows.join(' '));
  equal((await ask('what_if', { amount: 40000, date: addDays(today, 3) }, { forecast: forecast() })).verdict, 'tight');
  equal((await ask('what_if', { amount: 60000 }, { forecast: forecast() })).verdict, 'no');
  assert(/old/.test((await ask('what_if', { amount: 100 }, { forecast: forecast({ balanceOld: true }) })).headline));
  assert(/bank balance/.test((await ask('what_if', { amount: 100 })).error));
}));

test('pay order: late first, no terms is not late, unreadable is an error', () => db(async () => {
  const s = await supplier('SecondShop', 30);
  await bill('SecondShop', 'NEW', 100, 28, s);
  await bill('SecondShop', 'OLD', 200, 75, s);
  await bill('Mystery', 'M-1', 300, 200);
  const r = await ask('pay_order');
  assert(r.rows[0].includes('OLD') && r.rows[1].includes('NEW') && /cannot say it is late/.test(r.rows[2]), r.rows.join('|'));
  await query('DROP TABLE purchase_invoices CASCADE');
  const bad = await ask('pay_order');
  assert(bad.error && !bad.headline, JSON.stringify(bad));
}));

test('profit leak: discounts, under cost, refunds and uncosted units', () => db(async () => {
  await order({ day: addDays(today, -2), lines: [{ price: 300, cost: 700, sku: 'A' }, { price: -150, kind: 'discount' }, { price: 500, sku: 'B' }] });
  const iv = await invoice({ status: 'paid', total: 400 });
  await query(`INSERT INTO invoice_refunds (invoice_id, amount, kind, created_at) VALUES ($1, 250, 'amount', $2)`, [iv.id, noon(addDays(today, -2))]);
  const r = await ask('profit_leak', { days: 7 });
  equal(r.figures.discounts.amount, 150);
  equal(r.figures.belowCost.amount, 400);
  equal(r.figures.refunds.amount, 250);
  equal(r.figures.uncosted.count, 1);
  assert(r.rows[0].startsWith('Sold under cost') && r.rows.length <= 8, r.rows.join('|'));
  const [mail] = await PLANS_BRAINMONEY.brain_profit_leak({});
  assert(mail.channel === 'email' && /slipped/.test(mail.subject), JSON.stringify(mail));
}));

test('a clean week says nothing; an unreadable one says so', () => db(async () => {
  await order({ day: addDays(today, -2), lines: [{ price: 900, cost: 300, sku: 'A' }] });
  equal((await PLANS_BRAINMONEY.brain_profit_leak({})).length, 0);
  equal((await PLANS_BRAINMONEY.brain_odd_payments({})).length, 0);
  await query('DROP TABLE invoice_refunds CASCADE');
  const [mail] = await PLANS_BRAINMONEY.brain_profit_leak({});
  assert(/Do not read that as all fine/.test(mail.body), mail.body);
  assert((await ask('profit_leak')).error);
}));

test('job profit: wages at the door and callbacks come off; fuel is not split', () => db(async () => {
  const d = (await one(`INSERT INTO users (email, name, password_hash, is_driver, hourly_rate) VALUES ('d@x.ca','Ruban','x',true,30) RETURNING id`)).id;
  const o = await order({ day: addDays(today, -3), method: 'delivery', lines: [{ price: 900, cost: 300 }] });
  const at = (h) => `${addDays(today, -2)}T${h}:00:00Z`;
  await query(`INSERT INTO jobs (job_number, type, status, order_id, driver_id, job_date, charge_amount, time_in, time_out, customer_name)
               VALUES ('RS-1','delivery','done',$1,$2,$3,80,$4,$5,'Ann')`, [o, d, addDays(today, -2), at('14'), at('16')]);
  await query(`INSERT INTO jobs (job_number, type, status, order_id, driver_id, job_date, pay_amount) VALUES ('RS-2','service_call','done',$1,$2,$3,50)`, [o, d, addDays(today, -1)]);
  await query(`INSERT INTO dispatch_expenses (expense_date, kind, amount) VALUES ($1,'gas',70)`, [addDays(today, -2)]);
  const r = await ask('job_profit', { days: 7 });
  assert(r.rows.length === 1 && r.rows[0].includes('-$30.00'), JSON.stringify(r));
  assert(/Fuel \(\$70\.00\)/.test(r.notAllocated), r.notAllocated);
  equal(r.period.fuel, 70);
}));

test('payer score uses their own history', () => db(async () => {
  const late = await invoice({ name: 'Bob Slow', due: addDays(today, -40), status: 'paid' });
  await pay(late.id, 1000, { day: addDays(today, -10) });
  await invoice({ name: 'Bob Slow', due: addDays(today, -5), total: 200 });
  const good = await invoice({ name: 'Cara Good', due: addDays(today, -20), status: 'paid' });
  await pay(good.id, 1000, { day: addDays(today, -20) });
  const r = await ask('payer_score');
  assert(r.rows.length === 1 && /Bob Slow.*\$200\.00 late now.*paid late 2 of 2/.test(r.rows[0]), r.rows.join('|'));
  assert(/Nothing in Cara/.test((await ask('payer_score', { who: 'cara' })).headline));
  assert(/no history/.test((await ask('payer_score', { who: 'zed' })).headline));
}));

test('odd payments: worth checking, and a source it cannot read is named', () => db(async () => {
  const a = await invoice({ name: 'Ann Lee' });
  const b = await invoice({ name: 'Bo Chan' });
  const p = await pay(a.id, 100, { day: addDays(today, -3), note: 'ref CA99887766' });
  await pay(b.id, 100, { day: addDays(today, -3), note: 'CA99887766' });
  await query(`INSERT INTO invoice_refunds (invoice_id, amount, kind, created_at) VALUES ($1, 100, 'amount', $2)`, [b.id, noon(addDays(today, -2))]);
  await query(`INSERT INTO bank_deposits (ext_id, received_on, amount_cents, sender, status, matched_kind, matched_ref, matched_payment_id)
               VALUES ('x1',$1,10000,'ZARA QUINN','matched','payment',$2,$3)`, [addDays(today, -3), a.number, p.id]);
  const unbacked = async () => ({ ok: true, entries: [{ invoice: a.number, customer: 'Ann Lee', amount: 100, date: addDays(today, -3) }] });
  const r = await ask('odd_payments', {}, { unbacked });
  const text = r.rows.join(' ');
  for (const want of ['no bank email', 'CA99887766', 'ZARA QUINN', 'refunded 1 day after']) assert(text.includes(want), `${want}: ${text}`);
  assert(!/fraud|stole|theft/i.test(JSON.stringify(r)));
  const blind = await ask('odd_payments', {}, { unbacked: async () => ({ ok: false, reason: 'mailbox down' }) });
  assert(/could NOT check e-transfers/.test(blind.headline), blind.headline);
  const [mail] = await PLANS_BRAINMONEY.brain_odd_payments({});
  assert(mail.body.includes('CA99887766') && !mail.body.includes('no bank email'), mail.body);
  await query(`INSERT INTO manager_auto_sends (job, ref) VALUES ('brain_odd_payments', $1)`, [mail.ref]);
  equal((await PLANS_BRAINMONEY.brain_odd_payments({})).length, 0);
}));

test('break even: nothing to measure is an error, then covered and short', () => db(async () => {
  assert(/Costs page/.test((await ask('break_even')).error));
  await query(`INSERT INTO recurring_costs (name, amount, frequency, starts_on) VALUES ('Rent', 100, 'daily', $1)`, [addDays(today, -60)]);
  const short = await ask('break_even');
  assert(short.percent === 0 && /0% covered/.test(short.headline) && /not enough history/.test(short.headline), short.headline);
  await order({ lines: [{ price: 500, cost: 200, sku: 'A' }] });
  const r = await ask('break_even');
  assert(/broken even/.test(r.headline) && r.covered === 300 && r.need === 100, JSON.stringify(r));
}));
