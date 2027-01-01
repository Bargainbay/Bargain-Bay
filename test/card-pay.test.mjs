import { suite, test, assert, equal } from './_harness.mjs';
import crypto from 'node:crypto';
import { withTestDb } from './db.mjs';
import { handleCloverWebhook, rememberCardCheckout, releaseCardAttempt, tooManyCardTries, recordCardEvent, cardAttempts, cardResult } from '../lib/card-pay.js';
import { createAndSendInvoice } from '../lib/invoices.js';
import { expireReservations } from '../lib/reservations.js';
import { cardPaymentsOn, createHostedCheckout } from '../lib/clover.js';

const ENV = { CLOVER_ENV: 'sandbox', CLOVER_MERCHANT_ID: 'M1', CLOVER_PRIVATE_TOKEN: 'test-token', CLOVER_WEBHOOK_SECRET: 'test-signing', CARD_PAYMENTS: 'on' };

const signed = (body) => {
  const raw = JSON.stringify(body);
  const t = Math.floor(Date.now() / 1000);
  return [raw, `t=${t},v1=${crypto.createHmac('sha256', ENV.CLOVER_WEBHOOK_SECRET).update(`${t}.${raw}`).digest('hex')}`];
};
const notice = (sessionId, id = 'PAYMENT0001') => signed({ type: 'PAYMENT', status: 'APPROVED', id, data: sessionId, merchantId: 'M1' });

async function cardOrder(client, number, sku) {
  const { rows } = await client.query(
    `INSERT INTO orders (email, name, delivery_method, status, subtotal, hst, total, payment_method, order_number)
     VALUES ('a@example.com','A Buyer','pickup','pending_payment',100,13,113,'card',$1) RETURNING id`, [number]);
  const orderId = rows[0].id;
  await client.query("INSERT INTO order_items (order_id, sku, title, price, kind) VALUES ($1,$2,'Fridge',100,'unit')", [orderId, sku]);
  const inv = await createAndSendInvoice({
    name: 'A Buyer', email: 'a@example.com', items: [{ description: 'Fridge', amount: 100, sku }], addHst: true,
    deliveryMethod: 'pickup', sendEmail: false, channel: 'web', attachToOrderId: orderId
  });
  return { orderId, invoiceId: inv.id };
}

suite('online card payment');
test('card payment: verified amount confirms the order once; anything else is held', async () => {
  const saved = { ...process.env };
  Object.assign(process.env, ENV);
  const { client, done } = await withTestDb();
  const realFetch = globalThis.fetch;
  let paid = { result: 'SUCCESS', amount: 11300 };
  globalThis.fetch = async (url) => {
    if (String(url).includes('/payments/')) return new Response(JSON.stringify(paid), { status: 200 });
    return new Response(JSON.stringify({ href: 'https://checkout.clover.com/x', checkoutSessionId: 'sess-new' }), { status: 200 });
  };
  try {
    equal(cardPaymentsOn(), true);
    const made = await createHostedCheckout({ amountCents: 11300, reference: 'order BB-1', name: 'A Buyer', email: 'a@example.com', successUrl: 'https://x/s', failureUrl: 'https://x/f' });
    equal(made.sessionId, 'sess-new');

    const a = await cardOrder(client, 'BB-9001', 'SKU-A');
    await rememberCardCheckout({ sessionId: 'sess-a', orderId: a.orderId, invoiceId: a.invoiceId, amountCents: 11300 });

    const [raw] = notice('sess-a');
    equal((await handleCloverWebhook(raw, 't=1,v1=' + '0'.repeat(64))).status, 401);
    equal((await handleCloverWebhook(...notice('someone-else'))).matched, false);
    equal((await handleCloverWebhook(...notice('sess-a'))).note, 'recorded');
    equal((await handleCloverWebhook(...notice('sess-a'))).note, 'already handled');
    const o = (await client.query('SELECT status FROM orders WHERE id = $1', [a.orderId])).rows[0];
    equal(o.status, 'confirmed');
    const pays = (await client.query('SELECT amount, method FROM invoice_payments WHERE invoice_id = $1', [a.invoiceId])).rows;
    equal(pays.map((p) => [Number(p.amount), p.method]), [[113, 'Card (online)']]);

    const notes = (await client.query('SELECT body FROM order_notes WHERE order_id = $1', [a.orderId])).rows;
    equal(notes.length, 1);
    equal(notes[0].body.startsWith('TYPED CARD'), true);

    const e = await cardOrder(client, 'BB-9005', 'SKU-E');
    await rememberCardCheckout({ sessionId: 'sess-e', orderId: e.orderId, invoiceId: e.invoiceId, amountCents: 11300 });
    equal((await handleCloverWebhook(...notice('sess-e', 'PAYMENT0001'))).note, 'held');
    equal(await tooManyCardTries(e.invoiceId), false);
    for (let i = 0; i < 4; i++) await rememberCardCheckout({ sessionId: `sess-e${i}`, invoiceId: e.invoiceId, amountCents: 11300 });
    equal(await tooManyCardTries(e.invoiceId), true);

    const b = await cardOrder(client, 'BB-9002', 'SKU-B');
    await rememberCardCheckout({ sessionId: 'sess-b', orderId: b.orderId, invoiceId: b.invoiceId, amountCents: 11300 });
    paid = { result: 'SUCCESS', amount: 100 };
    equal((await handleCloverWebhook(...notice('sess-b', 'PAYMENT0002'))).note, 'held');
    // Held money is never swept away; an abandoned card order is.
    const c = await cardOrder(client, 'BB-9003', 'SKU-C');
    await client.query("UPDATE orders SET created_at = now() - interval '3 hours' WHERE id = ANY($1)", [[b.orderId, c.orderId]]);
    await expireReservations();
    const left = (await client.query('SELECT id, status FROM orders WHERE id = ANY($1) ORDER BY id', [[b.orderId, c.orderId]])).rows;
    equal(left.map((r) => r.status), ['pending_payment', 'cancelled']);

    const d = await cardOrder(client, 'BB-9004', 'SKU-D');
    equal(await releaseCardAttempt('BB-9004'), true);
    equal((await client.query('SELECT status FROM invoices WHERE id = $1', [d.invoiceId])).rows[0].status, 'void');
    equal(await releaseCardAttempt('BB-9001'), false);
  } finally {
    globalThis.fetch = realFetch;
    for (const k of Object.keys(ENV)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    done();
  }
});

test('a card that does not go through is listed with what happened', async () => {
  const saved = { ...process.env };
  Object.assign(process.env, ENV);
  const { client, done } = await withTestDb();
  try {
    const a = await cardOrder(client, 'BB-9101', 'SKU-F');
    await rememberCardCheckout({ sessionId: 'sess-d', orderId: a.orderId, invoiceId: a.invoiceId, amountCents: 11300 });
    const no = signed({ type: 'PAYMENT', status: 'DECLINED', id: 'PAYMENT0009', data: 'sess-d', message: 'Declined by issuer' });
    equal((await handleCloverWebhook(...no)).note, 'declined');
    equal((await handleCloverWebhook(...no)).note, 'declined'); // redelivered: one decline
    await recordCardEvent({ kind: 'no_page', invoiceId: a.invoiceId, amountCents: 11300, detail: 'Clover refused the checkout (500)' });
    const list = await cardAttempts();
    equal(list.map((r) => r.result).sort(), ['Card page did not open', 'Declined']);
    equal(list.find((r) => r.result === 'Declined').why, 'The card or bank refused it. Clover said: Declined by issuer.');
    equal(cardResult({ status: 'open', declines: 0, created_at: '2027-01-01T10:00:00Z' }).result, 'Not finished');
  } finally { done(); process.env = saved; }
});
