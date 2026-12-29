// The 30-minute abandoned-cart offer: real timer, one use, never to someone who unsubscribed.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { recordCart } from '../lib/abandoned-carts.js';
import { withdrawConsent } from '../lib/consent.js';
import { linkToken } from '../lib/links.js';
import { sendCartOffers, sendAutoCartOffers, recentCartOffers, cartOfferState, claimCartOffer, cartOfferDiscount, useCartOfferWithClient } from '../lib/cart-offer.js';

const unit = (sku, price, cost = 0) =>
  query(`INSERT INTO products (sku, make, model, title, price, cost, active) VALUES ($1,'LG','M1',$2,$3,$4,true)`, [sku, `Fridge ${sku}`, price, cost]);
const cart = (token, email, skus) => recordCart({ token, skus, email, name: 'Sam Lee' })
  .then(() => query(`UPDATE cart_sessions SET updated_at = now() - interval '5 hours' WHERE token = $1`, [token]));
const recorder = () => { const sent = []; return { sent, send: async (m) => { sent.push(m); return { ok: true }; } }; };
const refFrom = (html) => { const m = html.match(/cart-offer\?o=(\d+)&amp;t=([a-f0-9]+)/); return { id: m[1], t: m[2] }; };

suite('Cart offer');

test('dry run sends nothing; a real send is one email with a signed link and unsubscribe', async () => {
  const { done } = await withTestDb();
  try {
    await unit('A1', 600); await cart('tok-off-00001', 'a@x.ca', ['A1']);
    const r = recorder();
    const dry = await sendCartOffers({ dryRun: true, send: r.send });
    equal(dry.sent.length, 1); equal(dry.sent[0].units[0].off, 30); equal(r.sent.length, 0);
    await sendCartOffers({ dryRun: false, send: r.send });
    equal(r.sent.length, 1);
    assert(r.sent[0].html.includes('Unsubscribe') && r.sent[0].headers['List-Unsubscribe']);
    await sendCartOffers({ dryRun: false, send: r.send });
    equal(r.sent.length, 1, 'not sent twice');
    equal((await recentCartOffers(['A@x.ca'])).get('a@x.ca').state, 'not claimed yet');
  } finally { done(); }
});

test('unsubscribed shoppers, and units with no room above cost, get nothing', async () => {
  const { done } = await withTestDb();
  try {
    await unit('A1', 600); await unit('A2', 600, 590);
    await cart('tok-off-00002', 'gone@x.ca', ['A1']); await cart('tok-off-00003', 'thin@x.ca', ['A2']);
    await withdrawConsent({ channel: 'email', email: 'gone@x.ca', source: 'test' });
    const r = recorder();
    const out = await sendCartOffers({ dryRun: false, send: r.send });
    equal(r.sent.length, 0); equal(out.skipped.length, 2);
  } finally { done(); }
});

test('the clock starts on claim, never restarts, and checkout can spend it once', async () => {
  const { client, done } = await withTestDb();
  try {
    await unit('A1', 600); await cart('tok-off-00004', 'a@x.ca', ['A1']);
    const r = recorder();
    await sendCartOffers({ dryRun: false, send: r.send });
    const ref = refFrom(r.sent[0].html);
    equal((await cartOfferState(ref)).state, 'open');
    equal(await cartOfferState({ id: ref.id, t: 'nope' }), null);
    const first = await claimCartOffer(ref);
    equal(first.state, 'running');
    equal(String((await claimCartOffer(ref)).expiresAt), String(first.expiresAt));
    const priced = new Map([['A1', { price: 600 }]]);
    equal(await cartOfferDiscount(first, [{ id: 'A1', price: 600, cost: 100 }], priced), 30);
    equal(await cartOfferDiscount(first, [{ id: 'A9', price: 600 }], priced), 0, 'only the named units');
    await useCartOfferWithClient(client, first.id, 1);
    let threw = null; try { await useCartOfferWithClient(client, first.id, 2); } catch (e) { threw = e.code; }
    equal(threw, 'OFFER_GONE');
  } finally { done(); }
});

test('an expired offer is worth nothing', async () => {
  const { done } = await withTestDb();
  try {
    const { rows } = await query(`INSERT INTO cart_offers (email, skus, pct, claim_by, claimed_at, expires_at)
      VALUES ('a@x.ca','{A1}',5, now() + interval '1 day', now() - interval '1 hour', now() - interval '30 minutes') RETURNING id`);
    const id = String(rows[0].id);
    equal((await claimCartOffer({ id, t: linkToken('cartoffer', id) })).state, 'expired');
  } finally { done(); }
});

test('automatic send: after an hour, new carts only, daytime only, once', async () => {
  const { done } = await withTestDb();
  const was = process.env.VERCEL_ENV; process.env.VERCEL_ENV = 'production';
  try {
    await unit('A1', 600); await unit('A2', 600); await unit('A3', 600);
    await cart('tok-auto-0001', 'due@x.ca', ['A1']);
    await recordCart({ token: 'tok-auto-0002', skus: ['A2'], email: 'fresh@x.ca' });
    await cart('tok-auto-0003', 'old@x.ca', ['A3']);
    await query(`UPDATE cart_sessions SET updated_at = now() - interval '3 days' WHERE token = 'tok-auto-0003'`);
    const r = recorder();
    const since = '2000-01-01T00:00:00Z';
    await sendAutoCartOffers({ send: r.send, hour: 3, since });
    equal(r.sent.length, 0, 'quiet at night');
    await sendAutoCartOffers({ send: r.send, hour: 12, since: '2999-01-01T00:00:00Z' });
    equal(r.sent.length, 0, 'carts from before the switch-on are left alone');
    await sendAutoCartOffers({ send: r.send, hour: 12, since });
    await sendAutoCartOffers({ send: r.send, hour: 12, since });
    equal(r.sent.map((m) => m.to), ['due@x.ca']);
  } finally { if (was === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = was; done(); }
});
