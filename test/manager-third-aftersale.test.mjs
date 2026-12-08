// Reseller arrivals and quiet resellers, a lot offer, the payout run, warranty
// calls, comebacks, supplier claims, a repair with its part, repairs at a loss.
// No network: the tracker is passed in and fetch is stubbed.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { createAndSendInvoice } from '../lib/invoices.js';
import { ensurePartSchema, addPart, receiveParts, usePart } from '../lib/parts.js';
import { grantConsent, withdrawConsent } from '../lib/consent.js';
import { ensureConsignmentSchema, recordConsignmentUnit } from '../lib/consignment.js';
import { torontoToday } from '../lib/constants.js';
import {
  TOOLS_AS, NAMES_AS, GATED_AS, JOBS_AS, PLANS_AS, runToolAS, readBackAS, precheckAS
} from '../lib/manager-third-aftersale.js';

suite('manager — after sale, resellers and affiliates');

const ago = (days) => new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
const ahead = (days) => ago(-days);
const row = (sku, o = {}) => ({
  sku, row: 1, lot: 'L-1', category: 'Refrigerator', make: 'LG', model: 'LRFCS2503S', description: `LG fridge ${sku}`,
  serial: `SER${sku}00`, vendor: 'SecondShop', invoice: 'PS-1', dateReceived: ago(2), retail: '2000', condition: 'Refurbished',
  status: 'Tested Working', cost: '400', partsCost: '', totalCost: '450', price: '1000', notes: '', soldPrice: '', dateSold: '', ...o
});

const log = [];
const mails = [];
const said = async (...a) => { log.push(a); };
let ROWS = [];
const ctx = (extra = {}) => ({ readTracker: async () => ROWS, callId: 1, dept: 'gm', ...extra });
const ask = (report, input = {}) => runToolAS('aftersale_insight', { report, ...input }, ctx(), said);
const act = (action, input = {}, extra = {}) => runToolAS('aftersale_action', { action, ...input }, ctx(extra), said);

const ENV = { RESEND_API_KEY: 'k', STAGING_EMAIL_TO: 'stage@example.com' };
async function db(fn) {
  const realFetch = globalThis.fetch;
  const keep = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
  Object.assign(process.env, ENV);
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('api.resend.com')) mails.push(JSON.parse(opts.body));
    return new Response('{"id":"x","items":[]}', { status: 200 });
  };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensurePartSchema();
    await ensureConsignmentSchema();
    await query(`
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS hide_hst_number boolean NOT NULL DEFAULT false;
      ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS final_sale boolean NOT NULL DEFAULT false;
      ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS retail_price numeric(10,2);
      ALTER TABLE order_items ALTER COLUMN sku DROP NOT NULL`);
    mails.length = 0; log.length = 0; ROWS = [];
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    done();
  }
}

const one = async (sql, p) => (await query(sql, p)).rows[0];
const product = (sku, price = 1000, cost = 450) => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, active)
   VALUES ($1,'LG','LRFCS2503S','Refrigerator',$2,'Refurbished',$3,2000,$4,true)`, [sku, `LG fridge ${sku}`, price, cost]);
const reseller = async (email, name = 'Rita Rentals') => (await one(
  `INSERT INTO users (email, password_hash, name, role, member_status, business_name, member_approved_at)
   VALUES ($1,'x',$2,'member','approved',$2, now() - interval '200 days') RETURNING id`, [email, name])).id;
async function order({ email = 'ann@shop.ca', name = 'Ann Lee', days = 5, sku = 'S1', price = 600, cost = 500, status = 'delivered', userId = null } = {}) {
  const { id } = await one(
    `INSERT INTO orders (email, name, phone, user_id, delivery_method, address, city, status, subtotal, hst, total, created_at)
     VALUES ($1,$2,'4165550100',$3,'delivery','1 Main St','Ajax',$4,$5,0,$5, now() - make_interval(days => $6)) RETURNING id`,
    [email, name, userId, status, price, days]);
  await query('UPDATE orders SET order_number = $2 WHERE id = $1', [id, `BB-${1000 + id}`]);
  await query(`INSERT INTO order_items (order_id, sku, title, price, cost, kind) VALUES ($1,$2,$3,$4,$5,'unit')`, [id, sku, `LG fridge ${sku}`, price, cost]);
  return { id, number: `BB-${1000 + id}` };
}

test('shape: one read, one gated write, no job reaches a customer', () => {
  equal(TOOLS_AS.length, 2);
  equal([...NAMES_AS], ['aftersale_insight', 'aftersale_action']);
  equal([...GATED_AS], ['aftersale_action']);
  for (const t of TOOLS_AS) assert(t.description.length < 220, `${t.name} ${t.description.length}`);
  equal(Object.keys(JOBS_AS).sort(), Object.keys(PLANS_AS).sort());
  for (const j of Object.values(JOBS_AS)) assert(j.audience !== 'customer');
});

test('arrivals: consented resellers only, member price, no cost, dry sends nothing, never twice', () => db(async () => {
  await reseller('yes@r.ca');
  await reseller('no@r.ca', 'No Consent');
  await reseller('out@r.ca', 'Opted Out');
  await grantConsent({ channel: 'email', email: 'yes@r.ca', source: 'checkout', evidence: 'ticked' });
  await withdrawConsent({ channel: 'email', email: 'out@r.ca', source: 'unsubscribe_link', evidence: 'x' });
  await product('N1', 1000, 437);
  await product('OLD1', 900, 437);
  ROWS = [row('N1', { totalCost: '437' }), row('OLD1', { dateReceived: ago(90) })];
  const back = await readBackAS('aftersale_action', { action: 'send_arrivals' }, ctx());
  assert(/email 1 reseller the 1 unit/.test(back) && /opted out/.test(back), back);
  const dry = await act('send_arrivals', {}, { dry: true });
  assert(/^I would email/.test(dry.said), JSON.stringify(dry));
  equal(mails.length, 0);
  const r = await act('send_arrivals');
  assert(r.ok, JSON.stringify(r));
  equal(mails.length, 1);
  const body = JSON.stringify(mails[0]);
  assert(body.includes('N1') && !body.includes('OLD1'), 'only the new unit');
  assert(!body.includes('437'), 'cost is not in it');
  assert(body.includes('Unsubscribe') && body.includes('List-Unsubscribe'), 'unsubscribe');
  assert(!/one of a kind/i.test(body));
  equal(log.length, 1);
  const again = await act('send_arrivals');
  assert(/already have these/.test(again.error), JSON.stringify(again));
  equal(mails.length, 1);
}));

test('arrivals: an unreadable consent list sends nothing', () => db(async () => {
  await reseller('yes@r.ca');
  await product('N1');
  ROWS = [row('N1')];
  await grantConsent({ channel: 'email', email: 'yes@r.ca', source: 'checkout', evidence: 'ticked' });
  await query('ALTER TABLE consent_events RENAME TO consent_events_gone');
  const r = await act('send_arrivals');
  assert(/consent list could not be read/.test(r.error), JSON.stringify(r));
  equal(mails.length, 0);
}));

test('quiet resellers: overdue against their own rhythm', () => db(async () => {
  const a = await reseller('a@r.ca', 'Gone Quiet');
  const b = await reseller('b@r.ca', 'Still Buying');
  await reseller('c@r.ca', 'Never Bought');
  for (const days of [200, 180, 160]) await order({ email: 'a@r.ca', userId: a, days });
  for (const days of [60, 30, 5]) await order({ email: 'b@r.ca', userId: b, days });
  const r = await ask('quiet_resellers');
  equal(r.rows.map((x) => x.who), ['Gone Quiet']);
  equal(r.neverBought.map((x) => x.who), ['Never Bought']);
  const [job] = await PLANS_AS.as_quiet_resellers({});
  assert(job.body.includes('Gone Quiet') && !job.body.includes('Still Buying'));
}));

test('lot offer: never under cost or the consignment floor, unknown cost left out', () => db(async () => {
  await product('OWN', 1000, 900);
  await product('CON', 1000, 700);
  await recordConsignmentUnit({ sku: 'CON', vendor: 'Abi', cost: 700 });
  await product('BLANK', 500, 0);
  ROWS = [
    row('OWN', { totalCost: '900', price: '1000' }),
    row('CON', { totalCost: '700', price: '1000', invoice: 'CONSIGNMENT' }),
    row('BLANK', { cost: '', totalCost: '', price: '500' }),
    row('GONE', { status: 'Sold' })
  ];
  const r = await ask('lot_offer', { lot: 'L-1', discount_pct: 50 });
  const offer = Object.fromEntries(r.rows.map((x) => [x.sku, Number(x.offer.replace(/[$,]/g, ''))]));
  assert(offer.OWN >= 900, JSON.stringify(r));
  assert(offer.CON >= 840, JSON.stringify(r));
  equal(r.excluded.map((x) => x.sku), ['BLANK']);
  assert(!/cost/i.test(r.draft));
  const low = await ask('lot_offer', { lot: 'L-1', total_price: 1000 });
  assert(/will not draft/.test(low.error), JSON.stringify(low));
  const exact = await ask('lot_offer', { lot: 'L-1', total_price: 1850 });
  equal(Math.round(exact.rows.reduce((a, x) => a + Number(x.offer.replace(/[$,]/g, '')), 0) * 100), 185000);
}));

test('payout run: lists who is owed, records and sends nothing', () => db(async () => {
  const c = await one(`INSERT INTO coupons (code, kind, value) VALUES ('PAL','percent',3) RETURNING id`);
  await query(`INSERT INTO affiliates (email, name, payout_email, status, coupon_id, code, commission_pct) VALUES ('p@x.ca','Pat','pay@x.ca','approved',$1,'PAL',5)`, [c.id]);
  const o = await order({ email: 'buyer@x.ca', days: 60, price: 2000 });
  await query(`UPDATE orders SET delivered_at = now() - interval '40 days' WHERE id = $1`, [o.id]);
  await query(`INSERT INTO coupon_redemptions (coupon_id, code, order_id, discount, subtotal) VALUES ($1,'PAL',$2,0,2000)`, [c.id, o.id]);
  const r = await ask('payout_run');
  equal(r.rows.length, 1, JSON.stringify(r));
  assert(r.csv.includes('pay@x.ca') && r.csv.includes(`RUN-${torontoToday()}`));
  equal((await one('SELECT count(*)::int AS n FROM affiliate_payouts')).n, 0);
  equal(mails.length, 0);
}));

test('warranty call: finds the sale, states cover, one ticket', () => db(async () => {
  const sale = await createAndSendInvoice({
    name: 'Wanda Fields', email: 'wanda@x.ca', phone: '4165550111', addHst: true, deliveryMethod: 'delivery',
    address: '9 Oak Ave', city: 'Ajax', postal: 'L1S 1A1', sendEmail: false,
    items: [{ description: 'Whirlpool dryer', amount: 500, kind: 'unit', warrantyMonths: 12 }]
  });
  assert(sale, 'sold');
  const input = { who: 'Wanda Fields', problem: 'the dryer is not heating' };
  const back = await readBackAS('aftersale_action', { action: 'log_warranty_call', ...input }, ctx());
  assert(/in warranty until/.test(back) && /Wanda/.test(back), back);
  const dry = await act('log_warranty_call', input, { dry: true });
  assert(dry.ok, JSON.stringify(dry));
  equal((await one('SELECT count(*)::int AS n FROM service_tickets')).n, 0);
  const r = await act('log_warranty_call', input);
  assert(r.ok && /SC-/.test(r.said), JSON.stringify(r));
  const t = await one('SELECT issue, order_id FROM service_tickets');
  assert(t.issue.includes('not heating') && t.issue.includes('[Warranty check') && t.order_id, t.issue);
  equal(log.length, 1);
  const again = await precheckAS('aftersale_action', { action: 'log_warranty_call', ...input }, ctx());
  assert(/already an open call/.test(again.error), JSON.stringify(again));
  equal(mails.length, 0);
}));

async function ticket(o, { name = 'Ann Lee', appliance = 'LG fridge S1' } = {}) {
  const t = await one(
    `INSERT INTO service_tickets (customer_name, phone, address, city, appliance, issue, order_id)
     VALUES ($1,'4165550100','1 Main St','Ajax',$2,'not cooling',$3) RETURNING id`, [name, appliance, o.id]);
  await query(`UPDATE service_tickets SET ticket_number = 'SC-' || (1000 + id) WHERE id = $1`, [t.id]);
  return { id: t.id, number: `SC-${1000 + t.id}` };
}

test('book repair: holds the part and books once; dry writes nothing', () => db(async () => {
  const t = await ticket(await order());
  const part = await addPart({ partNumber: 'W10295370A', name: 'Water filter' });
  await receiveParts({ partId: part.id, qty: 1, cost: 40 });
  const input = { who: t.number, part: 'W10295370A', date: ahead(2), from: '12:00', to: '16:00' };
  const dry = await act('book_repair', input, { dry: true });
  assert(/I would hold 1 x Water filter/.test(dry.said), JSON.stringify(dry));
  equal((await one('SELECT count(*)::int AS n FROM part_requests')).n, 0);
  equal((await one('SELECT count(*)::int AS n FROM jobs')).n, 0);
  const r = await act('book_repair', input);
  assert(r.ok, JSON.stringify(r));
  equal((await one('SELECT job_ref, status FROM part_requests')), { job_ref: t.number, status: 'pending' });
  equal((await one('SELECT job_date::text AS d, ticket_id FROM jobs')), { d: ahead(2), ticket_id: t.id });
  equal((await one('SELECT status FROM service_tickets')).status, 'scheduled');
  const again = await act('book_repair', input);
  assert(/already held/.test(again.error), JSON.stringify(again));
  const other = await ticket(await order({ email: 'bo@x.ca', name: 'Bo Jay' }), { name: 'Bo Jay' });
  const none = await act('book_repair', { who: other.number, part: 'W10295370A', date: ahead(3) });
  assert(/free/.test(none.error), JSON.stringify(none));
  equal((await one('SELECT count(*)::int AS n FROM jobs')).n, 1);
}));

test('comebacks, supplier claim and repair losses', () => db(async () => {
  const a = await order({ sku: 'S1', price: 600, cost: 550 });
  const b = await order({ email: 'bo@x.ca', name: 'Bo Jay', sku: 'S2', price: 900, cost: 300 });
  const t1 = await ticket(a);
  await ticket(b, { name: 'Bo Jay', appliance: 'LG fridge S2' });
  ROWS = [row('S1', { status: 'Sold' }), row('S2', { status: 'Sold' })];
  await query(`INSERT INTO suppliers (name, name_key, email, contact_name) VALUES ('SecondShop','secondshop','s@shop.ca','Sam')`);

  const part = await addPart({ partNumber: 'CMP1', name: 'Compressor' });
  await receiveParts({ partId: part.id, qty: 1, cost: 120 });
  await usePart({ partId: part.id, qty: 1, reason: 'use_job', ref: t1.number });

  const back = await ask('comebacks');
  assert(/LG LRFCS2503S/.test(back.headline), JSON.stringify(back));

  const claim = await ask('supplier_claim', { who: t1.number });
  equal(claim.supplier.email, 's@shop.ca', JSON.stringify(claim));
  assert(claim.draft.includes('SERS100') && !claim.draft.includes('Ann') && !claim.draft.includes('4165550100'), claim.draft);

  const loss = await ask('repair_losses');
  equal(loss.rows.length, 1, JSON.stringify(loss));
  assert(loss.rows[0].includes(a.number) && loss.rows[0].includes('$50') && loss.rows[0].includes('$120'), loss.rows[0]);
  const [job] = await PLANS_AS.as_repair_losses({});
  assert(job.body.includes(a.number) && !job.body.includes(b.number));
}));
