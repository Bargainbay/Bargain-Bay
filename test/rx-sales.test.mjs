// Receptionist ideas 101-123. What matters: money and invoices only after the
// order number and phone, texts only to numbers already known, sent once.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ACTIONS, cronTick, reportSections } from '../lib/rx-sales.js';
import { issueStoreCredit } from '../lib/store-credit.js';

const NOON = new Date('2026-12-11T17:00:00Z');   // Friday noon Toronto
const ME = '+14165550142';
const act = (name, body, opts) => ACTIONS[name].handler(body, opts);

async function outbound(fn) {
  const env = { ALLOW_REAL_OUTBOUND: 'yes-i-mean-it', TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+12893120063', RESEND_API_KEY: 're_test' };
  const saved = {}; for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  const real = globalThis.fetch; const texts = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('twilio')) { const p = new URLSearchParams(init.body); texts.push({ to: p.get('To'), body: p.get('Body') }); return { ok: true, status: 201, json: async () => ({ sid: 'SM1' }) }; }
    return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
  };
  try { return await fn(texts); } finally {
    globalThis.fetch = real;
    for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

const unit = (sku, make, model, category, price, active = true) => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, active) VALUES ($1,$2,$3,$4,$5,'New Open Box',$6,$7,100,$8)`,
  [sku, make, model, category, `${make} ${category} stainless steel`, price, price * 2, active]);

async function sale({ phone = '4165550142', total = 1130, paid = 0, status = 'open', sku = 'SS-1-009' } = {}) {
  const o = (await query(`INSERT INTO orders (email, name, phone, status, total, created_at) VALUES ('a@b.ca','Priya',$1,'confirmed',$2,$3) RETURNING id`, [phone, total, NOON.toISOString()])).rows[0];
  await query(`UPDATE orders SET order_number = 'BB-' || (1000 + id) WHERE id = $1`, [o.id]);
  const i = (await query(`INSERT INTO invoices (number, email, order_id, status, subtotal, hst, total) VALUES ($1,'a@b.ca',$2,$3,$4,$5,$6) RETURNING id`,
    [`INV-${1000 + o.id}`, o.id, status, total / 1.13, total - total / 1.13, total])).rows[0];
  await query(`INSERT INTO invoice_items (invoice_id, description, sku, amount) VALUES ($1,'LG range',$2,$3)`, [i.id, sku, total / 1.13]);
  if (paid) await query(`INSERT INTO invoice_payments (invoice_id, amount, method) VALUES ($1,$2,'E-transfer')`, [i.id, paid]);
  return { order: `BB-${1000 + o.id}`, orderId: o.id, invoiceId: i.id };
}

suite('receptionist — selling and getting paid');

test('a shopping list adds up, flags budget, and a sold unit gets the closest one with differences', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async () => {
      await unit('SS-1-001', 'LG', 'LRE100', 'Range', 900);
      await unit('SS-1-002', 'LG', 'LRF200', 'Refrigerator', 1500);
      await unit('SS-1-003', 'LG', 'LRE101', 'Range', 1000, false);
      await act('shopping_list', { caller_phone: ME, sku: 'SS-1-001', max_price: 2000 });
      const r = await act('shopping_list', { caller_phone: ME, sku: 'SS-1-002' });
      equal(r.items.length, 2); assert(r.over_budget, 'over'); assert(r.still_to_pick.includes('Dishwasher'), 'kitchen');
      const spoofed = await act('shopping_list', { phone: ME, caller_phone: '+14165550000' });
      equal(spoofed.items, []);
      const c = await act('closest_match', { sku: 'SS-1-003', caller_phone: ME });
      assert(/SS-1-001/.test(c.closest), 'closest range'); assert(c.differences.some((d) => /price/.test(d)), 'differs');
      const f = await act('unit_facts', { sku: 'SS-1-001' });
      assert(/only one of that model/.test(f.reason_today), 'true reason'); assert(!/cost/i.test(JSON.stringify(f)), 'no cost');
    });
  } finally { done(); }
});

test('three choices text goes only to the caller id, after a yes', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      for (const [i, p] of [[1, 500], [2, 700], [3, 900], [4, 3000]]) await unit(`SS-2-00${i}`, 'GE', `GR${i}00`, 'Range', p);
      const quiet = await act('three_choices', { caller_phone: ME, interest: 'range', max_price: 1000 }, { now: NOON });
      equal(quiet.choices.length, 3); equal(texts.length, 0);
      const sent = await act('three_choices', { caller_phone: ME, phone: '4165559999', interest: 'range', max_price: 1000, agreed: true }, { now: NOON });
      assert(sent.texted, 'sent'); equal(texts.map((t) => t.to), [ME]); assert(!texts[0].body.includes('SS-2-004'), 'inside budget');
    });
  } finally { done(); }
});

test('invoices need the order number and its phone; link once; other emails are never used', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      const s = await sale({ paid: 100, status: 'partial' });
      for (const topic of ['explain', 'send_link', 'paid', 'other_email']) {
        const r = await act('invoice_help', { order_number: s.order, caller_phone: '+14165550000', topic }, { now: NOON });
        equal(r.verified, false);
      }
      equal(texts.length, 0);
      const who = { order_number: s.order, caller_phone: ME };
      const e = await act('invoice_help', { ...who, topic: 'explain' }, { now: NOON });
      assert(e.lines.length === 1 && /1,030|1030/.test(e.balance), 'balance');
      assert((await act('invoice_help', { ...who, topic: 'send_link' }, { now: NOON })).ok, 'link');
      equal((await act('invoice_help', { ...who, topic: 'send_link' }, { now: NOON })).ok, false);
      equal(texts.length, 1); assert(/\/invoice\/INV-.*\?t=/.test(texts[0].body), 'secure link');
      const other = await act('invoice_help', { ...who, topic: 'other_email', email: 'evil@x.com' }, { now: NOON });
      equal(other.sent, false);
      const p = await act('invoice_help', { ...who, topic: 'paid' }, { now: NOON });
      equal(p.received, false);
      equal((await cronTick({ now: NOON })).paid_texts, 0);
      await query(`INSERT INTO invoice_payments (invoice_id, amount, method) VALUES ($1, 500, 'E-transfer')`, [s.invoiceId]);
      equal((await cronTick({ now: NOON })).paid_texts, 1);
      equal((await cronTick({ now: NOON })).paid_texts, 0);
    });
  } finally { done(); }
});

test('balance reminder the day before delivery, once; duplicates are flagged once', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      const a = await sale({ paid: 200, status: 'partial' });
      await sale({ paid: 200, status: 'partial' });
      await query(`INSERT INTO jobs (job_number, type, status, order_id, job_date) VALUES ('RS-1','delivery','scheduled',$1,'2026-12-12')`, [a.orderId]);
      const night = await cronTick({ now: new Date('2026-12-12T06:00:00Z') });
      equal(night.balance_reminders, 0); equal(night.duplicates, 1);
      const first = await cronTick({ now: NOON });
      equal(first.balance_reminders, 1); equal(first.duplicates, 0);
      const again = await cronTick({ now: NOON });
      equal(again.balance_reminders, 0);
      equal(texts.filter((t) => /friendly reminder/.test(t.body)).length, 1);
      assert((await reportSections({ now: NOON, days: 1 })).some((s) => /duplicate/i.test(s.title)), 'in report');
    });
  } finally { done(); }
});

test('dates become follow-ups, a visit gets a pull list, a repeat buyer is pointed out', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async () => {
      await unit('SS-3-001', 'LG', 'LRE100', 'Range', 900);
      equal((await act('follow_up_date', { caller_phone: ME, topic: 'callback', date: '2020-01-01' }, { now: NOON })).ok, false);
      const move = await act('follow_up_date', { caller_phone: ME, name: 'Priya', topic: 'move_in', date: '2027-01-20' }, { now: NOON });
      equal(move.due, '2027-01-06');
      await act('shopping_list', { caller_phone: ME, sku: 'SS-3-001' });
      const c = (await query('SELECT id FROM customers LIMIT 1')).rows[0];
      for (const title of ['Showroom visit 2026-12-11 14:00: range', 'Call back (phone lead): contractor wants four ranges']) {
        await query(`INSERT INTO customer_tasks (customer_id, title, created_by, created_at) VALUES ($1,$2,'phone receptionist',$3)`, [c.id, title, NOON.toISOString()]);
      }
      const t = await cronTick({ now: NOON });
      equal(t.pull_lists, 1); equal(t.repeat_buyers, 1);
      equal((await cronTick({ now: NOON })).pull_lists, 0);
    });
  } finally { done(); }
});

test('a watched model needs a yes and is texted once; credit codes are rate limited', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      await unit('SS-4-001', 'LG', 'OTHER99', 'Range', 900);
      assert((await act('watch_model', { caller_phone: ME, interest: 'WM4000HWA' })).ask_consent, 'asks');
      assert((await act('watch_model', { caller_phone: ME, interest: 'WM4000HWA', agreed: true })).ok, 'watching');
      await unit('SS-4-002', 'LG', 'WM4000HWA', 'Washer', 800);
      equal((await cronTick({ now: NOON })).arrivals, 1);
      equal((await cronTick({ now: NOON })).arrivals, 0);
      equal(texts.filter((x) => x.to === ME && /WM4000HWA/.test(x.body)).length, 1);

      const { code } = await issueStoreCredit({ amount: 80 });
      equal((await act('credit_balance', { code })).ok, false);
      equal((await act('credit_balance', { caller_phone: ME, code })).balance, 80);
      for (let i = 0; i < 4; i++) await act('credit_balance', { caller_phone: ME, code: 'SC-AAAA-BBBB' });
      equal((await act('credit_balance', { caller_phone: ME, code })).ok, false);
    });
  } finally { done(); }
});
