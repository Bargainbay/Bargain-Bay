// What matters: nobody gets another person's details, every customer text goes to
// a number on our records, once, and nothing is claimed that did not happen.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { logEvent } from '../lib/receptionist-log.js';
import * as rx from '../lib/rx-ops.js';

const NOON = new Date('2026-12-11T17:00:00Z');
const CUST = '+14165550142', DRIVER = '+14165550177';

async function outbound(fn) {
  const env = { ALLOW_REAL_OUTBOUND: 'yes-i-mean-it', TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+12893120063', RECEPTIONIST_DELIVERY_SMS: '+14165550199', RECEPTIONIST_SALES_SMS: '+14165550101', RESEND_API_KEY: 're_test' };
  const saved = {}; for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  const real = globalThis.fetch; const texts = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('twilio')) { const p = new URLSearchParams(init.body); texts.push({ to: p.get('To'), body: p.get('Body') }); return { ok: true, status: 201, json: async () => ({ sid: 'SM1' }) }; }
    return { ok: true, status: 200, text: async () => '{"id":"x"}', json: async () => ({ id: 'x' }) };
  };
  try { return await fn(texts); } finally {
    globalThis.fetch = real;
    for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}
const toCust = (texts) => texts.filter((t) => t.to === CUST);

async function seed(status = 'out_for_delivery') {
  const o = (await query(`INSERT INTO orders (order_number, email, name, phone, status, subtotal, hst, total) VALUES ('BB-1200','p@x.ca','Priya Shah',$1,$2,100,13,113) RETURNING id`, [CUST, status])).rows[0];
  const d = (await query(`INSERT INTO users (email, password_hash, name, phone, is_driver) VALUES ('d@x.ca','x','Dan','4165550177',true) RETURNING id`)).rows[0];
  await query(`INSERT INTO jobs (job_number, type, status, order_id, phone, job_date, driver_id) VALUES ('RS-1','delivery','on_the_way',$1,$2,'2026-12-11',$3)`, [o.id, CUST, d.id]);
}

suite('receptionist — operations, reach and personality');

test('the module keeps to the contract', () => {
  const names = Object.keys(rx.ACTIONS);
  assert(names.length <= 8, 'few actions');
  for (const n of names) assert(typeof rx.ACTIONS[n].handler === 'function' && rx.ACTIONS[n].use, n);
});

test('notices start and stop on their own dates; an undated one is dropped', async () => {
  const { done } = await withTestDb();
  try {
    await rx.saveNotices({ notices: [{ text: 'We close at 4 today.', from: '2026-12-11' }, { text: 'no date' }], delay: { date: '2026-12-11', message: 'The truck is running late.' } });
    const line = await rx.noticeLine({ now: NOON });
    assert(/close at 4/.test(line) && /running late/.test(line) && !/no date/.test(line), line);
    equal(await rx.noticeLine({ now: new Date('2026-12-12T17:00:00Z') }), '');
  } finally { done(); }
});

test('a delay is texted to each affected customer once', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      await seed();
      await rx.saveNotices({ delay: { date: '2026-12-11', message: 'The truck broke down.' } });
      const a = await rx.cronTick({ now: NOON, fetchImpl: async () => ({ ok: false }) });
      equal(a.delays, { sent: 1, failed: 0 });
      await rx.cronTick({ now: NOON, fetchImpl: async () => ({ ok: false }) });
      equal(toCust(texts).length, 1);
      assert(/BB-1200/.test(toCust(texts)[0].body), 'their order');
    });
  } finally { done(); }
});

test("only a driver's own phone can ping the customer, and only once", async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      await seed();
      const no = await rx.driverWaiting({ phone: DRIVER, caller_phone: '+14165550000' }, { now: NOON });
      equal(no.ok, false); equal(texts.length, 0);
      const yes = await rx.driverWaiting({ caller_phone: DRIVER }, { now: NOON });
      assert(yes.texted, 'texted');
      assert(!/Priya|416/.test(yes.say), 'driver hears no details');
      await rx.driverWaiting({ caller_phone: DRIVER }, { now: NOON });
      equal(toCust(texts).length, 1);
    });
  } finally { done(); }
});

test('a rating needs the order and its phone; low ones alert; the link needs a yes', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      await seed('delivered');
      const bad = await rx.rateDelivery({ order_number: '1200', caller_phone: '+14165550000', rating: 1 }, { now: NOON });
      equal(bad.verified, false); equal(texts.length, 0);
      const low = await rx.rateDelivery({ order_number: '1200', caller_phone: CUST, rating: 2, note: 'scratched' }, { now: NOON });
      assert(low.ok && !low.review_link_sent && low.then, 'saved, asks about the link');
      equal(toCust(texts).length, 0);
      assert(texts.some((t) => /LOW RATING/.test(t.body)), 'team told');
      const link = await rx.rateDelivery({ order_number: '1200', caller_phone: CUST, rating: 2, agreed: true }, { now: NOON });
      assert(link.review_link_sent, 'a low rater gets the link too');
      equal(toCust(texts).length, 1);
      equal((await query('SELECT count(*)::int AS n FROM order_ratings')).rows[0].n, 1);
    });
  } finally { done(); }
});

test('a missed call gets one follow-up, and the report shows it', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async () => {
      const at = new Date(NOON.getTime() - 20 * 60000).toUTCString();
      const calls = [{ sid: 'CA1', direction: 'inbound', from: CUST, to: '+12892128458', status: 'completed', duration: '6', start_time: at },
        { sid: 'CA2', direction: 'inbound', from: '+14165550111', to: '+12892128458', status: 'completed', duration: '200', start_time: at }];
      const fetchImpl = async () => ({ ok: true, json: async () => ({ calls }) });
      equal((await rx.cronTick({ now: NOON, fetchImpl })).missed, { followed: 1 });
      equal((await rx.cronTick({ now: NOON, fetchImpl })).missed, { followed: 0 });
      equal((await query('SELECT count(*)::int AS n FROM customer_tasks')).rows[0].n, 1);
      const s = (await rx.reportSections({ now: new Date(), days: 3650 })).find((x) => /Missed/.test(x.title));
      assert(/NOT called back/.test(s.lines[0]), s.lines[0]);
    });
  } finally { done(); }
});

test('the monthly report goes once, about last month', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async () => {
      const mails = [];
      await logEvent('call', { phone: CUST });
      await query(`UPDATE receptionist_events SET at = '2026-12-15T12:00:00Z'`);
      const now = new Date('2027-01-01T15:00:00Z');
      const opts = { now, email: async (m) => { mails.push(m); return { ok: true }; }, fetchImpl: async () => ({ ok: true, json: async () => ({ calls: [{ direction: 'inbound', from: CUST, to: 'x', duration: '3600' }] }) }) };
      await rx.cronTick(opts); await rx.cronTick(opts);
      equal(mails.length, 1);
      assert(/1 calls/.test(mails[0].html) && /1\.0 hours/.test(mails[0].html) && /December 2026/.test(mails[0].subject), mails[0].html);
    });
  } finally { done(); }
});

test('interest in one unit is ordered by time and never called a hold', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async () => {
      await query(`INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, active) VALUES ('U1','LG','X1','Range','LG range','Refurbished',500,900,true)`);
      const first = await rx.unitQueue({ sku: 'u1', caller_phone: CUST, agreed: true });
      const second = await rx.unitQueue({ sku: 'u1', caller_phone: '+14165550111', agreed: true });
      equal([first.position, second.position, second.held], [1, 2, false]);
      const move = await rx.noteMove({ date: '2027-01-15', caller_phone: CUST, agreed: true }, { now: NOON });
      assert(move.ok, move.say);
      const gone = await rx.unitQueue({ sku: 'NOPE', caller_phone: CUST, agreed: true });
      equal(gone.ok, false);
      const ask = await rx.unitQueue({ sku: 'NOPE', caller_phone: CUST });
      assert(ask.ask_consent, 'needs a yes');
    });
  } finally { done(); }
});

test('only approved answers are given, and reports rank what was not answered', async () => {
  const { done } = await withTestDb();
  try {
    await rx.saveNotices({ answers: [{ question: 'Do you sell generators?', answer: 'No, appliances only.' }] });
    equal((await rx.houseAnswer({ question: 'can i buy a generator, do you sell them' })).say, 'No, appliances only.');
    equal((await rx.houseAnswer({ question: 'do you finance' })).ok, false);
    await logEvent('gap', { phone: CUST, detail: 'Do you offer financing?' });
    await logEvent('gap', { detail: 'offer financing' });
    await rx.noteUnfilled('white french door fridge', { maxPrice: 900 });
    await rx.heardFrom({ topic: 'saw it on facebook marketplace', caller_phone: CUST });
    const text = JSON.stringify(await rx.reportSections({ now: new Date(), days: 30 }));
    assert(/2x/.test(text) && /french door/.test(text) && /Facebook Marketplace: 1 caller/.test(text), text);
  } finally { done(); }
});
