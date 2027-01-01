// Sales follow-through, ideas 301-340. What matters: a caller learns only what
// their own caller id allows, customer texts stay off until switched on and go
// once, and a second or third call escalates without anyone remembering.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { setSwitch } from '../lib/flow-switches.js';
import { handleCall } from '../lib/receptionist.js';
import { logEvent } from '../lib/receptionist-log.js';
import { getNotices } from '../lib/rx-ops.js';
import {
  ACTIONS, ACTIONS_VOICE, SWITCHES, PROMPT, cronTick, reportSections, pageData, ownerCommand, bookingBlock, slowReplyCost
} from '../lib/flow-sales.js';

const ME = '+14165550142';
const NOON = new Date('2026-12-14T17:00:00Z');   // Monday noon Toronto
const EVENING = new Date('2026-12-14T23:30:00Z'); // 6:30pm Toronto
const MORNING = new Date('2026-12-14T15:00:00Z'); // 10am Toronto
const call = (name, body = {}, now = new Date()) => ACTIONS_VOICE[name].handler({ caller_phone: ME, ...body }, { now });
const admin = { email: 'boss@x.ca', name: 'Boss', admin: true };

async function outbound(fn) {
  const env = { ALLOW_REAL_OUTBOUND: 'yes-i-mean-it', TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+12893120063', RESEND_API_KEY: 're_test', APPROVAL_PHONES: '+14165559999' };
  const saved = {}; for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  const real = globalThis.fetch; const texts = [], mails = [];
  const errors = []; const realError = console.error;
  console.error = (...a) => { const s = a.join(' '); if (/flow-sales/.test(s)) errors.push(s); };
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('twilio')) { const p = new URLSearchParams(init.body); texts.push({ to: p.get('To'), body: p.get('Body') }); return { ok: true, status: 201, json: async () => ({ sid: 'SM1' }) }; }
    if (String(url).includes('resend')) mails.push(JSON.parse(init.body).subject);
    return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
  };
  try { await fn({ texts, mails }); } finally {
    globalThis.fetch = real; console.error = realError;
    for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
  equal(errors.join(' | '), '', 'no query failed quietly');
}

const unit = (sku, make, category, price) => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, active) VALUES ($1,$2,$3,$4,$5,'New Open Box',$6,$7,100,true)`,
  [sku, make, `M-${sku}`, category, `${make} ${category}`, price, price * 2]);

async function fresh(fn) {
  const db = await withTestDb();
  try { await outbound(fn); } finally { db.done(); }
}

suite('flow-sales: phone');

  test('switches: every customer one starts off, and the script never pitches scarcity', () => {
    assert(SWITCHES.filter((s) => s.audience === 'customer').every((s) => s.defaultOn === false));
    assert(!/one of a kind/i.test(PROMPT));
    for (const a of Object.values(ACTIONS_VOICE)) assert(a.use && Array.isArray(a.params) && typeof a.handler === 'function');
  });

  test("today's delivery window needs the switch and the caller's own number", () => fresh(async () => {
    await query(`INSERT INTO jobs (type, status, job_date, window_start, window_end, address, phone, customer_name)
                 VALUES ('delivery','scheduled','2026-12-14','13:00','15:00','1 King St','416-555-0142','Ana')`);
    equal((await call('today_delivery', {}, NOON)).say, '', 'off by default');
    await setSwitch('sales_caller_time', true);
    assert(/1 p\.m\. and 3 p\.m\./.test((await call('today_delivery', {}, NOON)).say));
    equal((await call('today_delivery', { caller_phone: '+14165550000' }, NOON)).say, '');
    equal((await call('today_delivery', { caller_phone: '' }, NOON)).say, '');
  }));

  test('second call is urgent, third goes to the owner, each once', () => fresh(async ({ texts, mails }) => {
    await handleCall('take_message', { name: 'Ana', phone: ME, caller_phone: ME, message: 'call me', note: 'call me' });
    const now = new Date(Date.now() + 30 * 60000);
    await logEvent('call', { phone: ME });
    await query("UPDATE receptionist_events SET at = now() + interval '10 minutes' WHERE kind='call'");
    texts.length = 0; mails.length = 0;
    // Inside four hours a repeat call is normal: nothing is marked urgent or buzzed.
    await cronTick({ now });
    equal(texts.length, 0);
    assert(/busy with other calls/.test((await call('callback_status', {}, now)).say));
    await query("UPDATE customer_tasks SET created_at = now() - interval '5 hours'");
    await cronTick({ now });
    const t = (await query("SELECT title FROM customer_tasks WHERE title LIKE '%Call back%'")).rows[0];
    assert(t.title.startsWith('URGENT'), t.title);
    equal(mails.filter((s) => /Third call/.test(s)).length, 0);
    await logEvent('call', { phone: ME });
    await query("UPDATE receptionist_events SET at = now() + interval '20 minutes' WHERE kind='call' AND id = (SELECT max(id) FROM receptionist_events WHERE kind='call')");
    await cronTick({ now }); await cronTick({ now });
    equal(mails.filter((s) => /Third call/.test(s)).length, 1);
    const st = await call('callback_status', {}, now);
    equal(st.contacted, false);
    assert(/can't see that anyone has called/.test(st.say));
    const c = (await query('SELECT customer_id FROM customer_tasks LIMIT 1')).rows[0];
    await query("INSERT INTO customer_activity (customer_id, kind, body, by_name, at) VALUES ($1,'call','rang','John', now() + interval '1 minute')", [c.customer_id]);
    equal((await call('callback_status', {}, now)).contacted, true);
  }));

  test('evening photos: consent, switch, once', () => fresh(async ({ texts }) => {
    await unit('A1', 'LG', 'Refrigerator', 900);
    assert((await call('promise_photos', { sku: 'A1' }, NOON)).ask_consent);
    await call('promise_photos', { sku: 'A1', agreed: true }, NOON);
    equal((await query("SELECT count(*)::int AS n FROM customer_tasks WHERE title LIKE 'Send photos%'")).rows[0].n, 1, 'switch off: a person sends');
    await setSwitch('sales_evening_photos', true, { now: new Date('2026-01-01T00:00:00Z') });
    await call('promise_photos', { sku: 'A1', agreed: true }, NOON);
    await query("UPDATE receptionist_events SET at = '2026-12-14T17:00:00Z' WHERE kind='fs_photos'");
    await cronTick({ now: MORNING });
    equal(texts.filter((t) => /photos you asked/.test(t.body)).length, 0, 'not at noon');
    await cronTick({ now: EVENING }); await cronTick({ now: EVENING });
    const sent = texts.filter((t) => /photos you asked/.test(t.body));
    equal(sent.length, 1);
    equal(sent[0].to, ME);
    assert(sent[0].body.includes('STOP'));
  }));

  test('total quote, competitor price, supplier caller, hold rules', () => fresh(async () => {
    await unit('A1', 'LG', 'Refrigerator', 900);
    equal((await call('total_quote', { sku: 'A1' })).ok, false, 'no address, no total');
    equal((await call('competitor_mentioned', { store: 'BigBox', item: 'LG fridge', price: '$850' })).ok, true);
    equal((await query('SELECT price::float8 AS p FROM manager_competitor_prices')).rows[0].p, 850);
    await ACTIONS.sales_contact_add.handler({ name: 'Sam', phone: ME, kind: 'supplier' }, admin);
    equal((await call('who_is_calling')).kind, 'supplier');
    const hold = await call('hold_option', { sku: 'A1', name: 'Ana', agreed: true }, NOON);
    equal(hold.held, false);
    equal(hold.texted, false, 'text switch is off');
    assert(/non-refundable|deposit/i.test(hold.say));
  }));

  test("owner's booking rule is heard and enforced", () => fresh(async () => {
    equal(await ownerCommand('where are the bookings', { now: NOON }), null);
    assert((await ownerCommand('not taking bookings after 4 today', { now: NOON })).ok);
    assert(await bookingBlock({ date: '2026-12-14', time: '17:00' }));
    equal(await bookingBlock({ date: '2026-12-14', time: '15:00' }), null);
    equal(await bookingBlock({ date: '2026-12-15', time: '17:00' }), null);
    assert(/no new bookings after 4 p\.m\./.test((await getNotices()).notices[0].text));
    await ownerCommand('bookings open', { now: NOON });
    equal(await bookingBlock({ date: '2026-12-14', time: '17:00' }), null);
  }));
suite('flow-sales: jobs and screen');

  test('price drop, cheaper match, new arrival, expiring quote, reports', () => fresh(async ({ texts, mails }) => {
    await unit('A1', 'LG', 'Refrigerator', 900);
    await logEvent('shop_sku', { phone: ME, detail: 'A1' });
    await query(`INSERT INTO leads (side, contact_name, phone, phone_key, source, stage, lost_reason, est_value, address)
                 VALUES ('bb','Lee','416-555-0100','+14165550100','phone','lost','price',1500,'2 Main St, Ajax')`);
    await query(`UPDATE leads SET created_at = '2026-12-01', updated_at = '2026-12-01' WHERE contact_name='Lee'`);
    const { ensureLeadLogSchema } = await import('../lib/lead-log.js');
    await ensureLeadLogSchema();
    await query("UPDATE leads SET wanted_category = 'refrigerator'");
    await query(`INSERT INTO quotes (number, email, name, status, total, expires_at) VALUES ('Q-1','a@b.ca','Kim','open',2200,'2026-12-15')`);

    await cronTick({ now: MORNING });                   // baselines
    await query('UPDATE products SET price = 700 WHERE sku = $1', ['A1']);
    await unit('B2', 'LG', 'Refrigerator', 1000);
    const next = new Date('2026-12-15T15:00:00Z');
    const out = await cronTick({ now: next });
    const titles = (await query('SELECT title FROM customer_tasks')).rows.map((r) => r.title).join(' | ');
    assert(/Price drop on A1/.test(titles), titles);
    assert(/Cheaper one for Lee/.test(titles), titles);
    assert(/Quote Q-1 expires/.test(titles), titles);
    assert(Object.values(out).every((v) => v !== 'failed'), JSON.stringify(out));
    assert(mails.some((s) => /about to expire/.test(s)), 'mail ' + JSON.stringify(mails));
    equal(texts.filter((t) => t.to === ME || t.to === '+14165550100').length, 0, 'nothing to customers');

    await logEvent('shop_sku', { phone: '+14165550111', detail: 'A1' });
    const sections = await reportSections({ now: new Date(), days: 7 });
    assert(sections.some((s) => /never visited/.test(s.title)), 'sections ' + JSON.stringify(sections));
    await slowReplyCost({ now: new Date() });

    const data = await pageData(admin, { now: next });
    equal(data.quotes.length, 1);
    assert(!('cost' in (data.interest[0] || {})));
    equal((await ACTIONS.sales_lost_lead.handler({ id: 1, reason: 'nope' }, admin)).ok, false);
  }));

  test('truck reminders go to leads in talks only, and junk ones are cleared', () => fresh(async () => {
    const { ensureLeadLogSchema } = await import('../lib/lead-log.js');
    await ensureLeadLogSchema();
    await query(`INSERT INTO jobs (type, status, job_date, address, city, customer_name)
                 VALUES ('delivery','scheduled','2026-12-16','1 King St','Richmond Hill','Ana')`);
    for (const [name, phone, stage] of [['Talking', '+14165550101', 'conversation'], ['Cold', '+14165550102', 'new']]) {
      await query(`INSERT INTO leads (side, contact_name, phone, phone_key, source, stage, address)
                   VALUES ('bb',$1,$2,$2,'imported',$3,'5 Yonge St, Richmond Hill')`, [name, phone, stage]);
    }
    const [c] = (await query("INSERT INTO customers (phone, phone_key, name) VALUES ('+14165550102','+14165550102','Cold') RETURNING id")).rows;
    await query(`INSERT INTO customer_tasks (customer_id, title, due_on, created_by)
                 VALUES ($1,'Truck in Richmond Hill on 2026-12-16: Cold','2026-12-14','phone receptionist')`, [c.id]);
    await cronTick({ now: MORNING });
    const open = (await query("SELECT title FROM customer_tasks WHERE done_at IS NULL AND title LIKE 'Truck in%'")).rows;
    equal(open.map((r) => r.title).join('|'), 'Truck in Richmond Hill on 2026-12-16: Talking');
  }));

  test('a new arrival is matched to a waiting lead the next morning', () => fresh(async () => {
    const { ensureLeadLogSchema } = await import('../lib/lead-log.js');
    await ensureLeadLogSchema();
    await unit('A1', 'LG', 'Range', 900);
    await query(`INSERT INTO leads (side, contact_name, phone, phone_key, source, stage, wanted_category, created_at)
                 VALUES ('bb','Jo','416-555-0101','+14165550101','phone','new','dishwasher','2026-12-10')`);
    await query("UPDATE leads SET wanted = 'a dishwasher under $900'");
    // Only said the type, no price: nothing is close enough to ring them about.
    await query(`INSERT INTO leads (side, contact_name, phone, phone_key, source, stage, wanted_category, wanted, created_at)
                 VALUES ('bb','Vague','416-555-0103','+14165550103','phone','new','dishwasher','a dishwasher','2026-12-10')`);
    await cronTick({ now: MORNING });
    await unit('D1', 'Bosch', 'Dishwasher', 500);
    await cronTick({ now: new Date('2026-12-15T15:00:00Z') });
    const t = (await query("SELECT title FROM customer_tasks WHERE title LIKE 'New arrival%'")).rows;
    equal(t.length, 1);
    assert(t[0].title.includes('D1'));
  }));

test('the rest: caller memory, address text, bad line, and closing call-backs', () => fresh(async ({ texts }) => {
  await unit('A1', 'LG', 'Refrigerator', 900);
  await logEvent('shop_sku', { phone: ME, detail: 'A1' });
  assert(/looking at/.test((await call('caller_lead')).say));
  equal((await call('who_is_calling')).known, false);
  await query(`INSERT INTO users (email, password_hash, name, phone, is_driver) VALUES ('d@x.ca','x','Dan','416-555-0142',true)`);
  equal((await call('who_is_calling')).kind, 'driver');
  equal((await call('text_address', {}, NOON)).ok, false, 'switch off');
  await setSwitch('sales_address_text', true);
  await setSwitch('sales_bad_line', true);
  equal((await call('text_address', {}, NOON)).ok, true);
  equal((await call('text_address', {}, NOON)).ok, false, 'once a day');
  await call('bad_line', { name: 'Ana' }, NOON);
  equal(texts.filter((t) => t.to === ME).length, 2);
  await ACTIONS.sales_free.handler({ free: true }, admin);
  assert(/free right now/.test((await call('callback_eta', {}, new Date())).say) || new Date().getUTCHours() < 15);
  const [t] = (await query("SELECT id FROM customer_tasks WHERE title LIKE 'Call back%'")).rows;
  equal((await ACTIONS.sales_lost_call.handler({ id: t.id, reason: 'price' }, admin)).ok, true);
  equal((await ACTIONS.sales_called.handler({ id: t.id }, admin)).ok, false, 'already closed');
}));
