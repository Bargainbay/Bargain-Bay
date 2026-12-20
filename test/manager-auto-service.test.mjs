// The Manager's service checks: quiet when nothing is wrong, each problem once,
// "could not check" never read as fine. No real network.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureRatingsSchema } from '../lib/ratings.js';
import { ensureAutoSchema } from '../lib/manager-auto.js';
import { JOBS_SERVICE, PLANS_SERVICE } from '../lib/manager-auto-service.js';

suite('manager service checks');

const now = new Date('2026-11-23T10:30:00-05:00');
const ago = (hours) => new Date(now.getTime() - hours * 3600_000);
const iso = (hours) => ago(hours).toISOString();

async function db() {
  const t = await withTestDb();
  await ensureJobSchema();
  await ensureRatingsSchema();
  await ensureAutoSchema();
  return t;
}
async function insert(client, table, f) {
  const keys = Object.keys(f);
  return (await client.query(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, keys.map((k) => f[k]))).rows[0];
}
let n = 100;
const order = (client, o = {}) => insert(client, 'orders', { order_number: `BB-${++n}`, name: 'Ariel Smith', email: 'a@x.ca', total: 500, status: 'confirmed', delivery_method: 'delivery', address: '1 Main St', created_at: iso(72), ...o });
const job = (client, o = {}) => insert(client, 'jobs', { job_number: `RS-${++n}`, type: 'delivery', status: 'scheduled', job_date: '2026-11-25', customer_name: 'Ariel Smith', address: '1 Main St', ...o });
const product = (client, sku, o = {}) => insert(client, 'products', { sku, make: 'LG', model: 'WM3400CW', category: 'Washer', title: 'LG washer', price: 800, ...o });

const plan = (key, extra = {}) => PLANS_SERVICE[key]({ now, wait: async () => {}, ...extra });
// What the runner does after a message goes.
const markSent = async (client, key, items) => {
  for (const i of items) await client.query('INSERT INTO manager_auto_sends (job, ref) VALUES ($1,$2)', [key, i.ref]);
};
const snapshot = async (client) => {
  const out = [];
  for (const t of ['orders', 'jobs', 'products', 'manager_auto_sends', 'order_ratings', 'leads']) {
    out.push((await client.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n);
  }
  return out;
};

const okFetch = async () => ({ ok: true, status: 200, text: async () => '<html>ok</html>', json: async () => ({ items: [], calls: [] }) });
const quietGmail = { inboxes: () => ['sales@bargainbay.ca'], listSubjects: async () => ({ emails: [] }) };
const env = { TWILIO_ACCOUNT_SID: 's', TWILIO_AUTH_TOKEN: 't' };
const quiet = { gmail: quietGmail, fetcher: okFetch, env, trackerRows: async () => [] };

test('ten jobs, ten plans, nothing aimed at a customer', () => {
  equal(Object.keys(JOBS_SERVICE).length, 10);
  equal(Object.keys(PLANS_SERVICE).sort(), Object.keys(JOBS_SERVICE).sort());
  for (const [k, j] of Object.entries(JOBS_SERVICE)) assert(j.audience !== 'customer', k);
  equal(Object.keys(JOBS_SERVICE).filter((k) => !JOBS_SERVICE[k].defaultOn).sort(), ['service_listing_blank', 'service_missed_call', 'service_unsold_60']);
});

test('nothing wrong, nothing said', async () => {
  const { done } = await db();
  try {
    for (const k of Object.keys(JOBS_SERVICE)) equal(await plan(k, quiet), [], k);
  } finally { done(); }
});

test('paid order not booked: once, and not the ones that are fine', async () => {
  const { client, done } = await db();
  try {
    const missing = await order(client);
    const noDay = await order(client);
    await job(client, { order_id: noDay.id, job_date: null, status: 'unscheduled' });
    await job(client, { order_id: (await order(client)).id });                    // booked
    await order(client, { created_at: iso(2) });                                  // just sold
    await order(client, { status: 'pending_payment' });                           // not paid
    await order(client, { delivery_method: 'pickup' });
    await order(client, { delivery_date: '2026-11-24' });                         // the evening plan says this one
    const before = await snapshot(client);
    const items = await plan('service_order_unbooked');
    equal(await snapshot(client), before, 'a plan writes nothing');
    equal(items.length, 1);
    equal(items[0].body.split('\n').length, 2);
    assert(items[0].body.includes(missing.order_number) && items[0].body.includes('no delivery day'), items[0].body);
    await markSent(client, 'service_order_unbooked', items);
    equal(await plan('service_order_unbooked'), []);
    await order(client);
    equal((await plan('service_order_unbooked'))[0].body.split('\n').length, 1, 'only the new one');
  } finally { done(); }
});

test('delivery with no proof: signature or photo is enough, and old history is left alone', async () => {
  const { client, done } = await db();
  try {
    const bare = await job(client, { status: 'done', completed_at: iso(5) });
    await job(client, { status: 'done', completed_at: iso(5), signature_path: 'sig.png' });
    const shot = await job(client, { status: 'done', completed_at: iso(5) });
    await insert(client, 'job_photos', { job_id: shot.id, pathname: 'p.jpg' });
    await job(client, { status: 'done', completed_at: iso(1) });       // still uploading
    await job(client, { status: 'done', completed_at: iso(24 * 9) });  // old
    const items = await plan('service_no_proof');
    equal(items[0].body.split('\n').length, 1);
    assert(items[0].body.startsWith(bare.job_number), items[0].body);
  } finally { done(); }
});

const mail = (id, from, hours, subject = 'My fridge') => ({ id, from, subject, internalDate: ago(hours).getTime() });
const gmailWith = (inbox, sent = {}, boxes = ['sales@bargainbay.ca', 'service@rssolutions.ca']) => ({
  inboxes: () => boxes,
  listSubjects: async (box, { query }) => {
    if (query.startsWith('in:sent')) return { emails: sent[box]?.filter((m) => query.endsWith(`to:${m.to}`)) || [] };
    return { emails: box === 'sales@bargainbay.ca' ? inbox : [] };
  }
});

test('unanswered email: customers only, a reply from any mailbox counts, once each', async () => {
  const { client, done } = await db();
  try {
    for (const email of ['a@x.ca', 'b@x.ca', 'c@x.ca']) await order(client, { email });
    const gmail = gmailWith(
      [mail('1', 'Ariel <a@x.ca>', 6), mail('2', 'b@x.ca', 6), mail('3', 'c@x.ca', 0.5), mail('4', 'news@shop.com', 9)],
      { 'service@rssolutions.ca': [{ to: 'b@x.ca', internalDate: ago(5).getTime() }] });
    const items = await plan('service_email_waiting', { gmail });
    equal(items[0].body.split('\n').length, 1);
    assert(items[0].body.startsWith('a@x.ca') && items[0].body.includes('6 hours'), items[0].body);
    await markSent(client, 'service_email_waiting', items);
    equal(await plan('service_email_waiting', { gmail }), []);
  } finally { done(); }
});

test('unanswered email: dropped once delivered, kept when written after the delivery', async () => {
  const { client, done } = await db();
  try {
    const o = await order(client, { email: 'd@x.ca' });
    await insert(client, 'jobs', { job_number: 'RS-9001', type: 'delivery', order_id: o.id, status: 'done', completed_at: iso(3), customer_name: 'Dee', address: '1 Main St' });
    equal(await plan('service_email_waiting', { gmail: gmailWith([mail('9', 'd@x.ca', 5)]) }), []);
    const items = await plan('service_email_waiting', { gmail: gmailWith([mail('10', 'd@x.ca', 1.5)]) });
    assert(items[0].body.includes(`${o.order_number} delivered`), items[0].body);
    await order(client, { email: 'd@x.ca' });
    equal((await plan('service_email_waiting', { gmail: gmailWith([mail('11', 'd@x.ca', 5)]) })).length, 1);
  } finally { done(); }
});

test('an unreadable mailbox is said once, never read as fine', async () => {
  const { client, done } = await db();
  try {
    const gmail = { inboxes: () => ['x@bargainbay.ca'], listSubjects: async () => { throw new Error('delegation denied'); } };
    const items = await plan('service_email_waiting', { gmail });
    assert(items[0].body.includes('could not check') && items[0].body.includes('delegation denied'), items[0].body);
    assert(items[0].subject.startsWith('I could not run a check'), items[0].subject);
    await markSent(client, 'service_email_waiting', items);
    equal(await plan('service_email_waiting', { gmail }), []);
  } finally { done(); }
});

const call = (sid, from, hours, o = {}) => ({ sid, from, to: '+12892128458', direction: 'inbound', status: 'no-answer', start_time: ago(hours).toUTCString(), ...o });
const twilio = (calls) => async () => ({ ok: true, json: async () => ({ calls }) });

test('missed call: returned by Twilio or logged by a rep is not listed', async () => {
  const { client, done } = await db();
  try {
    const lead = await insert(client, 'leads', { side: 'bb', contact_name: 'Sam', phone: '4165550003', phone_key: '+14165550003', source: 'website' });
    await insert(client, 'lead_activities', { lead_id: lead.id, kind: 'call', occurred_at: iso(2) });
    const fetcher = twilio([
      call('A', '+14165550001', 5),
      call('B', '+14165550002', 5),
      call('B2', '+12892128458', 4, { direction: 'outbound-api', to: '+14165550002', status: 'completed' }),
      call('C', '+14165550003', 5),
      call('D', '+14165550004', 0.2),
      call('E', '+14165550005', 5, { status: 'completed' })
    ]);
    const items = await plan('service_missed_call', { fetcher, env });
    equal(items[0].body.split('\n').length, 1);
    assert(items[0].body.startsWith('+14165550001'), items[0].body);
    await markSent(client, 'service_missed_call', items);
    equal(await plan('service_missed_call', { fetcher, env }), []);
    const bad = await plan('service_missed_call', { fetcher: async () => ({ ok: false, status: 401 }), env });
    assert(bad[0].body.includes('401'), bad[0].body);
  } finally { done(); }
});

test('ratings: three stars, and only the low ones the instant alert missed', async () => {
  const { client, done } = await db();
  try {
    const rate = async (rating, hours) => insert(client, 'order_ratings', { order_id: (await order(client)).id, order_number: `R${++n}`, rating, comment: `c${rating}-${hours}`, created_at: iso(hours) });
    await rate(5, 2);
    await rate(3, 2);
    await rate(1, 2);                          // owner_alert has it
    const told = await rate(2, 40);
    await insert(client, 'manager_auto_sends', { job: 'owner_alert', ref: `rating:${told.id}` });
    await rate(1, 48);                         // nobody was told
    const items = await plan('service_bad_rating');
    equal(items[0].body.split('\n').length, 2);
    assert(items[0].body.includes('c3-2') && items[0].body.includes('c1-48'), items[0].body);
  } finally { done(); }
});

test('site down: a blip is ignored, an outage texts once per block', async () => {
  const { client, done } = await db();
  try {
    let hits = 0;
    const blip = async (url) => (url.endsWith('/checkout') && ++hits === 1 ? { ok: false, status: 502 } : okFetch());
    equal(await plan('service_site_down', { fetcher: blip }), []);
    const down = async (url) => (url.endsWith('/checkout') ? { ok: false, status: 500 } : okFetch());
    const items = await plan('service_site_down', { fetcher: down });
    equal(items[0].channel, 'owner'); equal(items[0].severe, false);
    assert(items[0].body.includes('checkout answers 500'), items[0].body);
    await markSent(client, 'service_site_down', items);
    equal(await plan('service_site_down', { fetcher: down }), []);
    equal((await plan('service_site_down', { fetcher: down, now: new Date(now.getTime() + 6 * 3600_000) })).length, 1);
  } finally { done(); }
});

test('blank listing: no price or only a placeholder; RS Ops down is not "no photo"', async () => {
  const { client, done } = await db();
  try {
    await product(client, 'P0', { price: 0 });
    await product(client, 'P1');
    await product(client, 'P2');
    await product(client, 'SOLD', { price: 0, sold_at: iso(1) });
    const noPicture = (u) => u.sku !== 'P0';
    const rsops = async () => ({ ok: true, json: async () => ({ items: [{ id: 'p2', photos: [{ url: 'u' }] }] }) });
    const items = await plan('service_listing_blank', { noPicture, fetcher: rsops });
    equal(items[0].body.split('\n').map((l) => l.split(' ')[0]).sort(), ['P0', 'P1']);
    const down = await plan('service_listing_blank', { noPicture, fetcher: async () => ({ ok: false }) });
    assert(!down[0].body.includes('P1 ') && down[0].body.includes('could not check pictures'), down[0].body);
  } finally { done(); }
});

test('same serial: unsold only, placeholders ignored', async () => {
  const { client, done } = await db();
  try {
    const row = (sku, serial, o = {}) => ({ sku, serial, model: 'M', status: 'Tested Working', dateSold: '', ...o });
    const trackerRows = async () => [
      row('A', 'KR-123 4567'), row('B', 'kr1234567'),
      row('C', 'ZZ999999'), row('D', 'ZZ999999', { status: 'Sold' }),
      row('E', 'N/A'), row('F', 'N/A'), row('G', '000000'), row('H', '000000')
    ];
    const items = await plan('service_serial_twice', { trackerRows });
    equal(items[0].body.split('\n').length, 1);
    assert(items[0].body.includes('A (') && items[0].body.includes('B ('), items[0].body);
    await markSent(client, 'service_serial_twice', items);
    equal(await plan('service_serial_twice', { trackerRows }), []);
    const bad = await plan('service_serial_twice', { trackerRows: async () => { throw new Error('quota'); } });
    assert(bad[0].body.includes('quota'), bad[0].body);
  } finally { done(); }
});

test('under half of the same model', async () => {
  const { client, done } = await db();
  try {
    await product(client, 'A', { price: 900 });
    await product(client, 'B', { price: 850 });
    await product(client, 'C', { price: 300 });
    await product(client, 'D', { price: 100, model: 'OTHER123' });   // no twin
    const items = await plan('service_price_low');
    equal(items[0].body.split('\n').length, 1);
    assert(items[0].body.startsWith('C ') && items[0].body.includes('$300'), items[0].body);
    await markSent(client, 'service_price_low', items);
    equal(await plan('service_price_low'), []);
  } finally { done(); }
});

test('sixty days: only those newly there since it was switched on', async () => {
  const { client, done } = await db();
  try {
    const day = (days) => new Date(now.getTime() - days * 86400_000).toISOString().slice(0, 10);
    for (const s of ['NEW', 'OLD', 'YOUNG']) await product(client, s);
    const trackerRows = async () => [{ sku: 'NEW', dateReceived: day(62) }, { sku: 'OLD', dateReceived: day(200) }, { sku: 'YOUNG', dateReceived: day(20) }];
    const items = await plan('service_unsold_60', { trackerRows });
    equal(items[0].body.split('\n').length, 1);
    assert(items[0].body.startsWith('NEW '), items[0].body);
    await markSent(client, 'service_unsold_60', items);
    equal(await plan('service_unsold_60', { trackerRows }), []);
  } finally { done(); }
});
