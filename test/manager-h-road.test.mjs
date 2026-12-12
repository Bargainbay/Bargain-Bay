// Delivery and customers: the road, the phone and the people who already bought.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema, createJob } from '../lib/jobs.js';
import { setSetting } from '../lib/settings.js';
import { kept } from '../lib/manager-hundred-store.js';
import { torontoToday } from '../lib/constants.js';
import { TOOLS, NAMES, GATED, JOBS, PLANS, IDEAS, AFTER_H_ROAD, run, readBack, precheck, callerBrief } from '../lib/manager-h-road.js';

suite('manager — delivery and customers');

const today = torontoToday();
const day = (d) => new Date(Date.parse(`${today}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const noon = new Date(`${today}T17:00:00Z`);
const owner = { callId: 1, caller: 'Owner' };
const look = async (report, extra = {}, ctx = owner) => {
  const r = await run('road_look', { report, ...extra }, ctx);
  assert(!r.error, `${report}: ${r.error}`);
  return r;
};
const act = (input, extra = {}) => run('road_do', input, { ...owner, ...extra });
const one = async (sql, p) => (await query(sql, p)).rows[0];
const has = (r, re) => assert(re.test(JSON.stringify(r)), JSON.stringify(r));

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try { await ensureJobSchema(); await fn(); }
  finally { globalThis.fetch = realFetch; done(); }
}

const driver = async (name = 'Test Driver') => (await one(
  `INSERT INTO users (email, password_hash, name, phone, is_driver) VALUES ($1,'x',$2,'416-555-0190',true) RETURNING id`,
  [`${name.replace(/\W/g, '').toLowerCase()}@example.com`, name])).id;
const stop = (over = {}) => createJob({ customerName: 'Pat Sample', address: '1 Main St', city: 'Ajax', postal: 'L1S 1A1', phone: '416-555-0101', jobDate: today, ...over }, undefined);
const order = async ({ n, email = 'pat@example.com', name = 'Pat Sample', status = 'delivered', phone = '416-555-0101' }) => (await one(
  `INSERT INTO orders (order_number, email, name, phone, status, delivery_method, total, delivered_at) VALUES ($1,$2,$3,$4,$5,'delivery',100,now()) RETURNING id`,
  [n, email, name, phone, status])).id;

function mailbox() {
  const emails = [
    { id: 'm1', threadId: 't1', from: 'Pat Sample <pat@example.com>', subject: 'Fridge not cooling', date: 'Mon, 1 Dec 2026 10:00:00 -0500' }
  ];
  return {
    gmailConfigured: () => true, inboxes: () => ['service@example.com'],
    listRecent: async () => ({ emails }),
    readEmail: async () => ({ from: emails[0].from, subject: emails[0].subject, date: emails[0].date, body: 'The fridge is warm.\nOn Sunday someone wrote:\n> old words' })
  };
}

test('two tools, one gated, every job off with a plan, all twenty ideas answered', () => {
  equal(TOOLS.map((t) => t.name), ['road_look', 'road_do']);
  equal([...NAMES], ['road_look', 'road_do']);
  equal([...GATED], ['road_do']);
  for (const [k, j] of Object.entries(JOBS)) { assert(k.startsWith('h-road_') && PLANS[k], k); equal(j.defaultOn, false, k); }
  equal(Object.keys(IDEAS).map(Number), Array.from({ length: 20 }, (_, i) => 41 + i));
});

test('missing details, draft windows saved on a yes, balances and nearby', () => db(async () => {
  const d = await driver();
  const a = await stop({ driverId: d, phone: '', items: [{ description: 'LG fridge' }] });
  await stop({ customerName: 'Later Person', jobDate: day(3), postal: 'L1S 9Z9' });
  await stop({ customerName: 'Multani Homes', phone: '' });

  has(await look('missing_details'), /no phone number; no stock number/);
  const staff = await look('missing_details', {}, { caller: 'staff:sales' });
  assert(!/Multani/.test(JSON.stringify(staff)), 'staff never see the owner\'s own client');
  const [mail] = await PLANS['h-road_route']({ now: new Date(noon.getTime() - 86400_000) });
  assert(mail && !/Multani/.test(mail.body), 'route email');

  const w = await look('windows', { date: today });
  equal(w.windows.length, 1);
  const input = { action: 'set_window', windows: w.windows };
  equal(await precheck('road_do', input, owner), null);
  has(await readBack('road_do', input), /set 1 time window/);
  has(await act(input, { dry: true }), /I would set 1/);
  equal((await one('SELECT window_start FROM jobs WHERE id = $1', [a.id])).window_start, null);
  has(await act(input), /saved 1 time window/);
  assert((await one('SELECT window_start FROM jobs WHERE id = $1', [a.id])).window_start, 'saved');

  has(await look('balances'), /balance UNKNOWN/);
  has(await look('nearby'), /Later Person.*same postal area/);
  const miss = await PLANS['h-road_missing_details']({ now: new Date(noon.getTime() - 86400_000) });
  assert(!/Multani/.test(JSON.stringify(miss)), 'staff email');
}));

test('long stops, trade-ins, failed patterns and delay drafts', () => db(async () => {
  const d = await driver();
  for (let i = 0; i < 10; i += 1) {
    const j = await stop({ jobDate: day(-2) });
    await query(`UPDATE jobs SET status = 'done', time_in = $2::timestamptz - interval '2 days', time_out = $2::timestamptz - interval '2 days' + interval '20 minutes' WHERE id = $1`, [j.id, noon]);
  }
  const slow = await stop({ driverId: d });
  await query(`UPDATE jobs SET status = 'arrived', time_in = $2::timestamptz - interval '90 minutes' WHERE id = $1`, [slow.id, noon]);
  has(await look('long_stops', {}, { ...owner, now: noon }), /on site 90 minutes, usually 20/);
  equal((await PLANS['h-road_long_stop']({ now: noon })).length, 1);

  await stop({ driverId: d, services: ['haul_away'] });
  const [sms] = await PLANS['h-road_tradein']({ now: noon });
  equal(sms.channel, 'sms');
  assert(/old units to bring back/.test(sms.body), sms.body);

  for (const n of [1, 2]) {
    const j = await stop({ jobDate: day(-n) });
    await query(`UPDATE jobs SET status = 'failed', fail_reason = 'no_answer' WHERE id = $1`, [j.id]);
  }
  has(await look('failed_patterns'), /Nobody home: 2 of 2/);

  await stop({ jobDate: day(-1), customerName: 'Sam Slipped' });
  const n = await look('delay_notice');
  has(n, /did not make your delivery/);
  has(n, /do not have a new time/);
}));

test('the review ask sends nothing until the wording is approved, and only once', () => db(async () => {
  const id = await order({ n: 'BB-9001' });
  const j = await stop({ orderId: id, jobDate: day(-1) });
  await query(`UPDATE jobs SET status = 'done', completed_at = now() - interval '1 day' WHERE id = $1`, [j.id]);
  await query(`INSERT INTO consent_events (identity, channel, event) VALUES ('pat@example.com','email','granted')`);
  await setSetting('google_review_url', 'https://example.com/review');
  equal(await PLANS['h-road_review_ask']({}), []);

  has(await look('review_wording'), /nothing is sent/);
  has(await act({ action: 'approve_review_wording', message: 'Review us for a free gift' }), /does not allow/);
  has(await run('road_do', { action: 'approve_review_wording' }, { caller: 'staff:sales' }), /Only the owner/);
  await act({ action: 'approve_review_wording' }, { dry: true });
  equal((await kept('h-road_review')).length, 0);
  has(await act({ action: 'approve_review_wording' }), /saved the approved/);

  await setSetting('manager_auto', { money_review_ask: { on: true } });
  equal(await PLANS['h-road_review_ask']({}), []);
  await setSetting('manager_auto', {});
  const [m] = await PLANS['h-road_review_ask']({});
  equal(m.to, 'pat@example.com');
  assert(/BB-9001/.test(m.body) && /unsubscribe/.test(m.html), m.body);
  await AFTER_H_ROAD['h-road_review_ask'](m);
  equal(await PLANS['h-road_review_ask']({}), []);
  has(await act({ action: 'stop_review_asks' }), /withdrew/);
}));

test('a complaint email becomes a service call once, and a thread is handed over to summarise', () => db(async () => {
  const ctx = { ...owner, gmail: mailbox() };
  const t = await look('email_thread', { about: 'fridge' }, ctx);
  equal(t.messages[0].text, 'The fridge is warm.');
  const input = { action: 'ticket_from_email', about: 'fridge' };
  has(await run('road_do', input, { ...ctx, dry: true }), /I would open a service call/);
  equal((await one('SELECT count(*)::int AS n FROM service_tickets')).n, 0);
  has(await run('road_do', input, ctx), /opened SC-/);
  has(await run('road_do', input, ctx), /already has service call/);
}));

test('claim deadlines, the caller and the one who rang twice', () => db(async () => {
  const v = (await one(`INSERT INTO vendors (slug, legal_name, contact_email) VALUES ('t','Test Seller','s@example.com') RETURNING id`)).id;
  const vo = (await one(`INSERT INTO vendor_orders (order_id, order_number, vendor_id, lane, item_cents) VALUES (1,'BB-9002',$1,'A',1000) RETURNING id`, [v])).id;
  await query(`INSERT INTO warranty_claims (vendor_order_id, vendor_id, order_number, sku, description, opened_by, respond_by, resolve_by)
    VALUES ($1,$2,'BB-9002','MP-1','It does not heat up','staff', now() + interval '5 hours', now() + interval '6 days')`, [vo, v]);
  has(await look('claim_deadlines'), /seller has not answered/);
  equal((await PLANS['h-road_claim_deadline']({})).length, 1);

  const c = (await one(`INSERT INTO customers (email, name, phone) VALUES ('kim@example.com','Kim Caller','416-555-0133') RETURNING id`)).id;
  await query(`INSERT INTO customer_tasks (customer_id, title) VALUES ($1,'Call back (phone lead): dryer')`, [c]);
  await query(`INSERT INTO receptionist_events (kind, phone_key) VALUES ('call','+14165550133'), ('call','+14165550133')`);
  has(await look('called_twice'), /Kim Caller.*rang 2 times/);
  equal((await PLANS['h-road_called_twice']({})).length, 1);
  has(await look('caller'), /Kim Caller/);
  has(await callerBrief('416 555 0133'), /Kim Caller/);
  await query(`INSERT INTO customer_activity (customer_id, kind, body, by_name) VALUES ($1,'call','rang back','Rep')`, [c]);
  equal(await PLANS['h-road_called_twice']({}), []);
}));

test('repeat buyers are thanked once and invited only with consent', () => db(async () => {
  for (const n of ['BB-1', 'BB-2', 'BB-3']) await order({ n });
  has(await look('repeat_buyers'), /3 orders/);
  equal((await PLANS['h-road_repeat_buyer']({})).length, 1);
  await act({ action: 'thanked', who: 'Pat Sample' }, { dry: true });
  equal((await kept('h-road_thanked')).length, 0);
  has(await act({ action: 'thanked', who: 'Pat Sample' }), /as thanked/);
  equal(await PLANS['h-road_repeat_buyer']({}), []);

  has(await look('reseller_candidates'), /3 orders/);
  await query(`INSERT INTO consent_events (identity, channel, event) VALUES ('pat@example.com','email','granted')`);
  const sent = [];
  const mail = async (m) => { sent.push(m); return { ok: true }; };
  await act({ action: 'reseller_invite', who: 'pat@example.com' }, { dry: true, mail });
  equal(sent.length, 0);
  has(await act({ action: 'reseller_invite', who: 'pat@example.com' }, { mail }), /invited/);
  equal(sent.length, 1);
  has(await act({ action: 'reseller_invite', who: 'pat@example.com' }, { mail }), /no frequent buyer/);
}));

test('common answers are saved, read back and forgotten', () => db(async () => {
  await query(`INSERT INTO receptionist_events (kind, detail) VALUES ('gap','Do you take old stoves?')`);
  has(await look('answers'), /unanswered.*old stoves/);
  const input = { action: 'save_answer', question: 'Do you take old stoves?', answer: 'Yes, ask when you book.' };
  await act(input, { dry: true });
  equal((await kept('h-road_faq')).length, 0);
  has(await act(input), /saved the answer/);
  has(await look('answers', { about: 'stove' }), /ask when you book/);
  has(await act({ action: 'forget_answer', question: 'do you take old stoves' }), /forgot/);
}));
