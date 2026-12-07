// Google Analytics hears about a website sale only once it is paid, once, and
// never about a private page address.
import assert from 'node:assert/strict';
import { suite, test } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { recordWebOrderForGoogle, sendPaidGooglePurchases, gaClientId, gaSessionId } from '../lib/google-purchases.js';
import { isPublicPage, cleanUrl, cleanReferrer } from '../lib/gtag.js';

const cookies = { _ga: 'GA1.1.111222.1795000000', _ga_QL992BMC7Z: 'GS2.1.s1795000123$o1$g0' };
const req = { cookies: { get: (n) => (cookies[n] ? { value: cookies[n] } : undefined) } };

async function order(n, { status = 'pending_payment', invoice = 'open', web = req } = {}) {
  const { rows } = await query(
    `INSERT INTO orders (order_number, email, name, phone, delivery_method, status, subtotal, hst, total, payment_method)
     VALUES ($1, 'buyer@example.com', 'B', '416 555 0100', 'pickup', $2, 100, 13, 113, 'etransfer') RETURNING id`,
    [n, status]);
  const id = rows[0].id;
  await query(`INSERT INTO order_items (order_id, sku, title, price) VALUES ($1, 'SKU-1', 'Fridge', 100)`, [id]);
  await query(
    `INSERT INTO invoices (number, order_id, email, name, status, subtotal, hst, total, channel)
     VALUES ($1, $2, 'buyer@example.com', 'B', $3, 100, 13, 113, 'web')`,
    [`INV-${n}`, id, invoice]);
  if (web) await recordWebOrderForGoogle(id, web);
  return id;
}

suite('lib/google-purchases — only paid orders count');

test('only paid website orders are sent, once, tied to the visit', async () => {
  const { done } = await withTestDb();
  try {
    await order('BB-1');                                                    // waiting for money
    await order('BB-2', { status: 'cancelled', invoice: 'void' });
    await order('BB-3', { status: 'confirmed', invoice: 'paid', web: null }); // staff sale
    await order('BB-4', { status: 'confirmed', invoice: 'paid', web: { cookies: { get: () => undefined } } });
    await order('BB-5', { status: 'confirmed', invoice: 'paid' });

    const bodies = [];
    const send = async (b) => { bodies.push(b); return { ok: true }; };
    assert.equal((await sendPaidGooglePurchases({ send, ready: true })).sent, 1);
    await sendPaidGooglePurchases({ send, ready: true });
    assert.equal(bodies.length, 1);
    const [b] = bodies;
    assert.equal(b.client_id, '111222.1795000000');
    assert.equal(b.events[0].name, 'purchase');
    assert.equal(b.events[0].params.transaction_id, 'BB-5');
    assert.equal(b.events[0].params.value, 113);
    assert.equal(b.events[0].params.session_id, '1795000123');
    assert.equal(b.events[0].params.items[0].item_id, 'SKU-1');
    assert.ok(!JSON.stringify(b).includes('buyer@example.com'));
  } finally { done(); }
});

test('a refused send is reported and tried again; no secret sends nothing', async () => {
  const { done } = await withTestDb();
  try {
    await order('BB-9', { status: 'confirmed', invoice: 'paid' });
    assert.equal((await sendPaidGooglePurchases({ ready: false })).skipped, 'not configured');
    const r = await sendPaidGooglePurchases({ send: async () => ({ ok: false, error: 'nope' }), ready: true });
    assert.equal(r.failed[0].order, 'BB-9');
    assert.equal((await sendPaidGooglePurchases({ send: async () => ({ ok: true }), ready: true })).sent, 1);
  } finally { done(); }
});

test('cookie ids', () => {
  assert.equal(gaClientId('GA1.2.5.6'), '5.6');
  assert.equal(gaClientId('junk'), null);
  assert.equal(gaSessionId('GS1.1.1795000999.3.1.0'), '1795000999');
  assert.equal(gaSessionId(undefined), null);
});

test('private addresses and personal query strings are never reported', () => {
  for (const p of ['/', '/shop', '/product/AB-1', '/checkout', '/policies/returns', '/marketplace/sell']) assert.ok(isPublicPage(p), p);
  for (const p of ['/invoice/INV-1', '/order/BB-1', '/client/3', '/quote/Q-1', '/admin/orders', '/driver', '/account',
    '/track', '/unsubscribe', '/reset-password', '/d/abc', '/shopping-secret', '/offer/x']) assert.ok(!isPublicPage(p), p);
  assert.equal(cleanUrl('https://bargainbay.ca/shop?q=a%40b.com&gclid=x1&utm_source=google'),
    'https://bargainbay.ca/shop?gclid=x1&utm_source=google');
  assert.equal(cleanReferrer('https://bargainbay.ca/invoice/INV-1?t=secret'), 'https://bargainbay.ca/');
});
