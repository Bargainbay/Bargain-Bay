// Offers against a real Postgres (PGlite): the public path end to end. Email is captured by stubbing fetch (Resend).
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { __setTestCookies } from './stubs/next-headers.mjs';
import { unavailableSkus } from '../lib/reservations.js';
import { decorateOne } from '../lib/pricing.js';
import { getById } from '../lib/inventory.js';
import {
  submitPublicOffer, confirmOffer, decideOffer, offerToken, offerScope, acceptedOfferMap, ownOfferSkus,
  consumeOffers, closeOffer, listOffersAdmin, offersForSales, openToOffers, setOfferMode, offerByLink, withdrawOffer, assignOffer
} from '../lib/member-offers.js';
import { myDay } from '../lib/crm.js';

process.env.AUTH_SECRET = process.env.AUTH_SECRET || 'offers-test-secret';
const realFetch = globalThis.fetch;
const sent = [];
const saved = {};
function arm() {
  saved.key = process.env.RESEND_API_KEY; saved.allow = process.env.ALLOW_REAL_OUTBOUND;
  process.env.RESEND_API_KEY = 'test-key'; process.env.ALLOW_REAL_OUTBOUND = 'yes-i-mean-it';
  globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body); sent.push({ to: b.to[0], subject: b.subject }); return { ok: true, status: 200, text: async () => '{"id":"1"}' }; };
}
function restore() {
  globalThis.fetch = realFetch;
  for (const [k, e] of [['key', 'RESEND_API_KEY'], ['allow', 'ALLOW_REAL_OUTBOUND']]) { if (saved[k] === undefined) delete process.env[e]; else process.env[e] = saved[k]; }
}
const ADMIN = { email: 'owner@x.ca', name: 'Owner' };
const guest = (o = {}) => ({ sku: 'CHEAP-1', amount: 520, name: 'Pat Buyer', email: 'pat@example.com', phone: '416-555-0100', ip: '1.2.3.4', ...o });
async function rejects(fn, code) {
  try { await fn(); } catch (e) { equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return; }
  throw new Error(`expected a ${code} refusal`);
}

suite('offers (real database)');
test('the public path: gate, floor, confirm, accept, hold, price, checkout', async () => {
  const t = await withTestDb();
  arm();
  try {
    await query(`INSERT INTO products (sku, make, model, category, title, condition, price, cost, compare_at, active) VALUES
      ('CHEAP-1','LG','M1','Dryer','LG Washer','Refurbished',800,400,1400,true),
      ('PRICEY-1','LG','M2','Dryer','LG Pricey','Refurbished',500,480,900,true),
      ('NOCOST-1','LG','M3','Dryer','LG No Cost','Refurbished',800,NULL,1400,true)`);

    // which units are open
    const raw = await Promise.all(['CHEAP-1', 'PRICEY-1', 'NOCOST-1'].map((s) => getById(s)));
    const dec = await Promise.all(raw.map((r) => decorateOne({ ...r }, null)));
    const open = await openToOffers(dec);
    assert(open.has('CHEAP-1'), 'cheap-for-us unit is open');
    assert(!open.has('PRICEY-1'), 'no room: closed');
    assert(!open.has('NOCOST-1'), 'no cost on record: closed');

    // refusals
    await rejects(() => submitPublicOffer(guest({ sku: 'PRICEY-1', amount: 450 })), 'notopen');
    await rejects(() => submitPublicOffer(guest({ amount: 450 })), 'price');      // under cost + 25% = 500
    await rejects(() => submitPublicOffer(guest({ amount: 800 })), 'price');      // not below the price
    await rejects(() => submitPublicOffer(guest({ phone: '' })), 'invalid');
    await rejects(() => submitPublicOffer(guest({ email: 'nope' })), 'invalid');

    // a valid offer waits for the email to be confirmed
    const { id } = await submitPublicOffer(guest());
    assert(sent.some((m) => m.to === 'pat@example.com' && /Confirm/.test(m.subject)), 'confirmation email sent');
    await rejects(() => submitPublicOffer(guest()), 'duplicate');
    await rejects(() => decideOffer(id, 'accept', {}, ADMIN), 'unverified');
    await rejects(() => confirmOffer(id, 'bad-token'), 'forbidden');
    await confirmOffer(id, offerToken(id));

    // accept: held, priced for the holder only
    equal((await decideOffer(id, 'accept', {}, ADMIN)).status, 'accepted');
    assert((await unavailableSkus(['CHEAP-1'])).has('CHEAP-1'), 'unit is held');
    __setTestCookies({});
    equal((await acceptedOfferMap(await offerScope(null))).size, 0, 'a stranger gets no price');
    equal((await decorateOne({ ...(await getById('CHEAP-1')) }, null)).price, 799.99, 'stranger still pays the listed price');
    __setTestCookies({ bb_offers: `${id}.${offerToken(id)}` });
    const scope = await offerScope(null);
    assert((await ownOfferSkus(scope)).has('CHEAP-1'), 'holder may buy the held unit');
    equal((await decorateOne({ ...(await getById('CHEAP-1')) }, null)).price, 520, 'holder pays the agreed price');
    __setTestCookies({ bb_offers: `${id}.forged` });
    equal(await offerScope(null), null, 'a forged cookie is ignored');

    // the email typed at checkout finds their own retail offer, and nobody else's
    __setTestCookies({});
    equal((await acceptedOfferMap(await offerScope(null, ' PAT@example.com '))).get('CHEAP-1'), 520, 'their email gets the agreed price');
    equal((await acceptedOfferMap(await offerScope(null, 'other@example.com'))).size, 0, 'another email gets nothing');
    equal((await decorateOne({ ...(await getById('CHEAP-1')) }, null)).price, 799.99, 'the listed price is unchanged');
    await query(`UPDATE member_offers SET kind='member' WHERE id=$1`, [id]);
    equal((await acceptedOfferMap(await offerScope(null, 'pat@example.com'))).size, 0, 'typing an email never gives a reseller price');
    await query(`UPDATE member_offers SET kind='public' WHERE id=$1`, [id]);

    // checkout uses it up and frees the offer hold for the order's own reservation
    __setTestCookies({ bb_offers: `${id}.${offerToken(id)}` });
    __setTestCookies({});
    await consumeOffers(t.client, await offerScope(null, 'pat@example.com'), ['CHEAP-1'], 99);
    equal((await offerByLink(id, offerToken(id))).status, 'purchased');
    assert(!(await unavailableSkus(['CHEAP-1'])).has('CHEAP-1'), 'offer hold cleared');
    __setTestCookies(null);
  } finally { restore(); t.done(); __setTestCookies(null); }
});

test('counter, floor on the counter, decline, withdraw, and the per-unit override', async () => {
  const t = await withTestDb();
  arm();
  try {
    await query(`INSERT INTO products (sku, make, model, category, title, condition, price, cost, compare_at, active) VALUES
      ('CHEAP-1','LG','M1','Dryer','LG Washer','Refurbished',800,400,1400,true),
      ('PRICEY-1','LG','M2','Dryer','LG Pricey','Refurbished',500,480,900,true)`);
    const a = (await submitPublicOffer(guest())).id;
    await confirmOffer(a, offerToken(a));
    await rejects(() => decideOffer(a, 'counter', { price: 480 }, ADMIN), 'floor');
    const queue = await listOffersAdmin();
    equal(queue[0].cost, 400, 'the admin queue carries cost');
    const seen = offersForSales(queue)[0];
    assert(!('cost' in seen) && !('tracker_price' in seen) && !('ip' in seen), 'sales see no cost or IP');
    equal(seen.email, 'pat@example.com', 'sales can reach the buyer');
    equal((await decideOffer(a, 'counter', { price: 600 }, ADMIN)).status, 'countered');
    assert(!(await unavailableSkus(['CHEAP-1'])).has('CHEAP-1'), 'a counter holds nothing');
    await decideOffer(a, 'decline', {}, ADMIN);   // a countered offer can still be declined

    const b = (await submitPublicOffer(guest({ email: 'sam@example.com' }))).id;
    await confirmOffer(b, offerToken(b));
    await withdrawOffer({ token: offerToken(b) }, b);
    equal((await offerByLink(b, offerToken(b))).status, 'withdrawn');

    // force closed / force open
    await setOfferMode('CHEAP-1', 'closed', ADMIN);
    await rejects(() => submitPublicOffer(guest({ email: 'z@example.com' })), 'notopen');
    await setOfferMode('PRICEY-1', 'open', ADMIN);
    await rejects(() => submitPublicOffer(guest({ sku: 'PRICEY-1', amount: 450, email: 'z@example.com' })), 'price'); // open, but the floor still holds
    await setOfferMode('CHEAP-1', '', ADMIN);
  } finally { restore(); t.done(); }
});

import { cancelUnpaidOfferOrders } from '../lib/reservations.js';
test('closing an offer takes it off the queue and emails nobody', async () => {
  const t = await withTestDb();
  arm();
  try {
    await listOffersAdmin();   // creates the table
    const { rows: [o] } = await query(`INSERT INTO member_offers (kind, email, sku, list_price, amount) VALUES ('public','pat@example.com','S9',800,520) RETURNING id`);
    const before = sent.length;
    await closeOffer(o.id, ADMIN);
    equal(sent.length, before, 'no email');
    equal((await listOffersAdmin()).length, 0);
    await rejects(() => closeOffer(o.id, ADMIN), 'notfound');
  } finally { restore(); t.done(); }
});

suite('offers: pay within 12 hours');
test('an unpaid order from an accepted offer is cancelled after 12 hours; a paid or younger one is not', async () => {
  const t = await withTestDb();
  try {
    const mk = (n, status, hoursAgo) => query(
      `INSERT INTO orders (order_number, email, name, delivery_method, status, subtotal, hst, total, created_at)
       VALUES ($1,'buyer@example.com','Buyer','pickup',$2,500,65,565, now() - ($3 || ' hours')::interval) RETURNING id`, [n, status, String(hoursAgo)]);
    const old = (await mk('BB-T1', 'pending_payment', 13)).rows[0].id;
    const fresh = (await mk('BB-T2', 'pending_payment', 5)).rows[0].id;
    const paid = (await mk('BB-T3', 'confirmed', 20)).rows[0].id;
    const plain = (await mk('BB-T4', 'pending_payment', 30)).rows[0].id;      // not from an offer: this sweep leaves it alone
    for (const [oid, sku] of [[old, 'S1'], [fresh, 'S2'], [paid, 'S3']]) {
      await query(`INSERT INTO member_offers (kind, email, sku, list_price, amount, status, order_id) VALUES ('public','buyer@example.com',$1,800,520,'purchased',$2)`, [sku, oid]);
    }
    await query(`INSERT INTO reservations (sku, order_id, expires_at) VALUES ('S1', $1, now() + interval '7 days')`, [old]);
    equal(await cancelUnpaidOfferOrders(), 1);
    const st = async (id) => (await query('SELECT status FROM orders WHERE id = $1', [id])).rows[0].status;
    equal(await st(old), 'cancelled');
    equal(await st(fresh), 'pending_payment');
    equal(await st(paid), 'confirmed');
    equal(await st(plain), 'pending_payment');
    equal((await query(`SELECT count(*)::int AS n FROM reservations WHERE sku = 'S1'`)).rows[0].n, 0, 'the unit is freed');
    equal(await cancelUnpaidOfferOrders(), 0, 'running again changes nothing');
  } finally { t.done(); }
});

test('assigning an offer puts one to-do on the rep list, moves it on reassign, and emails the rep', async () => {
  const t = await withTestDb();
  arm();
  try {
    await query(`INSERT INTO products (sku, make, model, category, title, condition, price, cost, compare_at, active) VALUES
      ('CHEAP-1','LG','M1','Dryer','LG Washer','Refurbished',800,400,1400,true)`);
    const { id } = await submitPublicOffer(guest());
    sent.length = 0;
    const a = await assignOffer(id, 'Rep@x.ca', ADMIN);
    equal(a.assignedTo, 'rep@x.ca');
    assert(a.emailed, 'rep emailed');
    equal(sent[0].to, 'rep@x.ca');
    const mine = await myDay({ email: 'rep@x.ca' });
    equal(mine.today.length, 1);
    assert(mine.today[0].title.includes('416-555-0100'), 'phone is on the task');
    const b = await assignOffer(id, 'other@x.ca', ADMIN);
    equal(b.taskId, a.taskId, 'moved, not duplicated');
    equal((await myDay({ email: 'rep@x.ca' })).today.length, 0);
    equal((await myDay({ email: 'other@x.ca' })).today.length, 1);
    await rejects(() => assignOffer(id, '', ADMIN), 'invalid');
  } finally { restore(); await t.done(); __setTestCookies(null); }
});
