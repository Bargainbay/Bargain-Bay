// Where is my delivery, ready-for-pickup and balance links, unhappy customers,
// warranties, after-hours enquiries, referral asks. No network.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema } from '../lib/jobs.js';
import { createAndSendInvoice, recordInvoicePayment } from '../lib/invoices.js';
import { ensureRatingsSchema } from '../lib/ratings.js';
import { grantConsent, withdrawConsent } from '../lib/consent.js';
import { torontoToday } from '../lib/constants.js';
import { verifyLinkToken } from '../lib/links.js';
import { TOOLS_CU, NAMES_CU, GATED_CU, runToolCU, readBackCU, precheckCU, JOBS_CU, PLANS_CU } from '../lib/manager-next-customer.js';

suite('manager — customer care');

const NOW = new Date();
const log = [];
const said = async (...a) => { log.push(a); };
const run = (name, input, ctx = {}) => runToolCU(name, input, { callId: 1, dept: 'gm', ...ctx }, said);
const care = (view, extra = {}, ctx = {}) => run('customer_care', { view, ...extra }, ctx);
const msg = (kind, who, ctx = {}) => run('customer_message', { kind, who }, ctx);

const texts = [];
const mails = [];
const ENV = { TWILIO_ACCOUNT_SID: 'AC', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM: '+15550000000', STAGING_SMS_TO: '+15551111111', RESEND_API_KEY: 'k', STAGING_EMAIL_TO: 'stage@example.com' };

async function db(fn) {
  const realFetch = globalThis.fetch;
  const keep = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
  Object.assign(process.env, ENV);
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('api.twilio.com')) texts.push(new URLSearchParams(opts.body).get('Body'));
    if (String(url).includes('api.resend.com')) mails.push(JSON.parse(opts.body));
    return new Response('{"id":"x","sid":"x","items":[]}', { status: 200 });
  };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureRatingsSchema();
    await query(`
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS hide_hst_number boolean NOT NULL DEFAULT false;
      ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS final_sale boolean NOT NULL DEFAULT false;
      ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS retail_price numeric(10,2);
      ALTER TABLE order_items ALTER COLUMN sku DROP NOT NULL`);
    texts.length = 0; mails.length = 0; log.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    done();
  }
}

const one = async (sql, p) => (await query(sql, p)).rows[0];
async function order({ name = 'Ann Lee', email = 'ann@shop.ca', phone = '4165550100', method = 'pickup', status = 'ready' } = {}) {
  const { id } = await one(
    `INSERT INTO orders (email, name, phone, delivery_method, status, subtotal, hst, total) VALUES ($1,$2,$3,$4,$5,100,13,113) RETURNING id`,
    [email, name, phone, method, status]);
  await query('UPDATE orders SET order_number = $2 WHERE id = $1', [id, `BB-${1000 + id}`]);
  return { id, number: `BB-${1000 + id}` };
}
const sell = (name, email, amount = 1000, extra = {}) => createAndSendInvoice({
  name, email, phone: '4165550100', addHst: true, deliveryMethod: 'pickup', sendEmail: false,
  items: [{ description: 'Fridge', amount, kind: 'unit', warrantyMonths: 12 }], ...extra
});

test('shape: one read, one gated write, customer jobs off', () => {
  equal(TOOLS_CU.length, 2);
  assert([...GATED_CU].every((n) => NAMES_CU.has(n)));
  for (const t of TOOLS_CU) assert(t.description.length < 220, t.name);
  equal(Object.keys(JOBS_CU).sort(), Object.keys(PLANS_CU).sort());
  for (const j of Object.values(JOBS_CU)) if (j.audience === 'customer') equal(j.defaultOn, false);
});

test('pickup ready: read-back names recipient and words, dry sends nothing, link is signed, once a day', () => db(async () => {
  const o = await order();
  const input = { kind: 'pickup_ready', who: 'Ann Lee' };
  const back = await readBackCU('customer_message', input);
  assert(/Ann Lee/.test(back) && /555-0100/.test(back) && back.includes(`/order/${o.number}?t=`), `read-back: ${back}`);
  assert(verifyLinkToken('order', o.number, /\?t=([0-9a-f]+)/.exec(back)[1]), 'token');
  const dry = await msg('pickup_ready', o.number, { dry: true });
  assert(/^would text/.test(dry.said), `dry: ${JSON.stringify(dry)}`);
  equal(texts.length, 0);
  equal((await PLANS_CU.cu_pickup_ready({ now: new Date() })).length, 1);
  const r = await msg('pickup_ready', o.number);
  assert(r.ok, JSON.stringify(r));
  assert(texts[0].includes('(to: +14165550100)'), texts[0]);
  equal(log.length, 1);
  const again = await msg('pickup_ready', o.number);
  assert(/already sent/.test(again.error), `again: ${JSON.stringify(again)}`);
  equal((await PLANS_CU.cu_pickup_ready({ now: NOW })).length, 0);
}));

test('pickup ready: not ready, a delivery, two Anns, and STOP falls back to email', () => db(async () => {
  const a = await order({ status: 'confirmed' });
  assert(/not marked ready/.test((await precheckCU('customer_message', { kind: 'pickup_ready', who: a.number })).error));
  const b = await order({ method: 'delivery', name: 'Bo Yu', phone: '4165550111', email: 'bo@shop.ca' });
  assert(/is a delivery/.test((await msg('pickup_ready', b.number)).error));
  await order({ name: 'Cy Roe', phone: '4165550122', email: 'cy@shop.ca' });
  await order({ name: 'Cy Day', phone: '4165550133', email: 'day@shop.ca' });
  assert(/Which one/.test((await msg('pickup_ready', 'Cy')).error));
  await withdrawConsent({ channel: 'sms', phone: '4165550122', source: 'sms_stop' });
  const r = await msg('pickup_ready', 'Cy Roe');
  assert(r.ok, JSON.stringify(r));
  equal([texts.length, mails.length], [0, 1]);
}));

test('a failed send says so and can be tried again', () => db(async () => {
  const o = await order();
  delete process.env.STAGING_SMS_TO;
  assert(/did NOT go/.test((await msg('pickup_ready', o.number)).error));
  process.env.STAGING_SMS_TO = '+15551111111';
  assert((await msg('pickup_ready', o.number)).ok);
}));

test('payment link: the balance, the signed invoice link, nothing moved', () => db(async () => {
  const made = await sell('Ann Lee', 'ann@shop.ca');
  const { id } = await one('SELECT id FROM invoices WHERE number = $1', [made.number]);
  await recordInvoicePayment(id, { amount: 130, method: 'cash', silent: true });
  mails.length = 0;
  const back = await readBackCU('customer_message', { kind: 'payment_link', who: made.number });
  assert(/\$1,000\.00 still owing/.test(back) && back.includes('/invoice/') && /Ann Lee/.test(back), back);
  assert((await msg('payment_link', 'Ann Lee')).ok);
  equal(texts.length, 1);
  equal((await one('SELECT count(*)::int AS n FROM invoice_payments')).n, 1);
  assert(/already sent/.test((await msg('payment_link', 'Ann Lee')).error));
}));

test('where is my delivery: stops ahead, fresh position, estimate said, update never leaks others', () => db(async () => {
  const today = torontoToday(NOW);
  const { id: driver } = await one(`INSERT INTO users (email, password_hash, name) VALUES ('d@x.ca','x','Ruban') RETURNING id`);
  const a = await createJob({ type: 'delivery', customerName: 'Zed First', address: '1 A St', phone: '4165550001' }, { name: 'T' });
  const b = await createJob({ type: 'delivery', customerName: 'Ann Lee', address: '2 B St', phone: '4165550100' }, { name: 'T' });
  await query(`UPDATE jobs SET job_date = $1::date, driver_id = $2, status = 'scheduled', window_start = '13:00', window_end = '15:00', lat = 43.84, lng = -79.08`, [today, driver]);
  await query('UPDATE jobs SET seq = CASE WHEN job_number = $1 THEN 1 ELSE 2 END', [a.jobNumber]);
  const r = await care('where_delivery', { who: 'Ann Lee' }, { now: NOW });
  assert(/1 stop before it/.test(r.headline) && /between 1 pm and 3 pm/.test(r.headline) && /estimate/.test(r.note), JSON.stringify(r));
  const { ensureLocationSchema } = await import('../lib/driver-location.js');
  await ensureLocationSchema();
  await query(`INSERT INTO driver_pings (user_id, lat, lng, at) VALUES ($1, 43.90, -79.08, $2)`, [driver, NOW.toISOString()]);
  await query(`UPDATE jobs SET status = 'on_the_way' WHERE job_number = $1`, [b.jobNumber]);
  const back = await readBackCU('customer_message', { kind: 'delivery_update', who: b.jobNumber }, { now: NOW });
  assert(/minutes out/.test(back) && /estimate/.test(back) && !/Zed/.test(back), back);
  assert((await msg('delivery_update', b.jobNumber, { now: NOW })).ok);
  assert(/already sent/.test((await msg('delivery_update', b.jobNumber, { now: NOW })).error));
  await query(`UPDATE jobs SET status = 'failed', fail_reason = 'not_home' WHERE job_number = $1`, [b.jobNumber]);
  assert(/will not text/.test((await msg('delivery_update', b.jobNumber, { now: NOW })).error));
  const o = await order({ name: 'Pia Poe', phone: '4165550144', email: 'pia@shop.ca' });
  assert(/pickup, ready/.test((await care('where_delivery', { who: o.number })).headline));
}));

test('unhappy: ratings, notes and email subjects; alerts once; covered ones only when combined', () => db(async () => {
  const o = await order({ status: 'delivered' });
  await query(`INSERT INTO order_ratings (order_id, order_number, rating, comment) VALUES ($1,$2,2,'late')`, [o.id, o.number]);
  const mailbox = async () => [{ id: 'm1', from: 'Bo Yu <bo@shop.ca>', subject: 'Very upset about my washer' }, { id: 'm2', from: 'x@y.ca', subject: 'Thanks' }];
  const v = await care('unhappy', {}, { mailbox, now: new Date(Date.now() + 5000) });
  assert(/2 customers/.test(v.headline), JSON.stringify(v));
  const later = new Date(Date.now() + 5000);
  const first = await PLANS_CU.cu_unhappy({ now: later, mailbox });
  assert(first.length === 1 && /Bo Yu/.test(first[0].body) && !/Ann Lee/.test(first[0].body), JSON.stringify(first));
  await query(`INSERT INTO order_notes (order_id, body) VALUES ($1,'She was furious on the phone')`, [o.id]);
  const second = await PLANS_CU.cu_unhappy({ now: new Date(Date.now() + 5000), mailbox });
  assert(/Ann Lee, 2 warning signs/.test(second[0].body), second[0].body);
  const broken = await PLANS_CU.cu_unhappy({ now: later, mailbox: async () => { throw new Error('no'); } });
  assert(/could not read the email/.test(broken[0].body));
}));

test('warranty: ending soon from the delivery date, and one customer', () => db(async () => {
  const made = await sell('Ann Lee', 'ann@shop.ca');
  await query(`UPDATE orders SET delivered_at = now() - interval '12 months' + interval '10 days'`);
  const soon = await care('warranty');
  assert(/1 warranty ending/.test(soon.headline) && soon.rows[0].includes(made.number) && /from delivery/.test(soon.rows[0]), JSON.stringify(soon));
  assert(/0 warranties/.test((await care('warranty', { days: 3 })).headline));
  const hers = await care('warranty', { who: 'Ann Lee' });
  assert(/1-year warranty, ends/.test(hers.rows[0]), JSON.stringify(hers));
}));

test('after hours: only what arrived while shut', () => db(async () => {
  const add = (name, phone, at) => query(
    `INSERT INTO leads (contact_name, phone, source, created_at) VALUES ($1,$2,'website',$3)`, [name, phone, at]);
  await add('Night Nia', '4165550155', '2026-12-08T03:00:00Z');   // 10pm Toronto
  await add('Day Dan', '4165550166', '2026-12-07T18:00:00Z');     // 1pm
  const now = new Date('2026-12-08T15:00:00Z');
  const r = await care('after_hours', {}, { now });
  assert(r.rows.length === 1 && /Night Nia/.test(r.rows[0]) && /NOT contacted/.test(r.rows[0]), JSON.stringify(r));
  equal((await PLANS_CU.cu_after_hours({ now })).length, 1);
}));

test('referral: consent required, withdrawn wins, unsubscribe on it, once ever', () => db(async () => {
  const o = await order({ status: 'delivered' });
  await query(`UPDATE orders SET created_at = now() - interval '3 years'`);
  assert(/may not send/.test((await msg('referral', 'Ann Lee')).error));
  await query(`INSERT INTO order_ratings (order_id, order_number, rating, created_at) VALUES ($1,$2,5, now() - interval '2 days')`, [o.id, o.number]);
  const since = { at: NOW.toISOString() };
  equal((await PLANS_CU.cu_referral_ask({ now: NOW, since })).length, 0);
  await grantConsent({ channel: 'email', email: 'ann@shop.ca', source: 'checkout', evidence: 'ticked' });
  const due = await PLANS_CU.cu_referral_ask({ now: NOW, since });
  assert(due.length === 1 && due[0].channel === 'email' && due[0].headers['List-Unsubscribe'] && /unsubscribe\?/.test(due[0].html), JSON.stringify(due));
  assert((await msg('referral', 'Ann Lee')).ok);
  equal([mails.length, texts.length], [1, 0]);
  equal((await PLANS_CU.cu_referral_ask({ now: NOW, since })).length, 0);
  assert(/already been asked/.test((await msg('referral', 'Ann Lee')).error));
  await withdrawConsent({ channel: 'email', email: 'ann@shop.ca', source: 'unsubscribe_link' });
  assert(/may not send/.test((await msg('referral', 'Ann Lee')).error));
}));
