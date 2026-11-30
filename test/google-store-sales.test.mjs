// Store sales sent to Google: only paid, non-website sales, hashed, and never
// anybody who opted out.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { suite, test } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import {
  syncStoreSales, storeSaleRows, normalEmail, normalPhone, conversionTime, HEADER
} from '../lib/google-store-sales.js';
import { rsRow, syncRsStoreSales } from '../lib/google-rs-sales.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const NOW = Date.parse('2026-11-30T20:00:00Z');

async function invoice(number, { status = 'paid', channel = 'manual', brand = 'bargain_bay', email = 'buyer@example.com',
  phone = '416 555 0100', total = 113, refunded = 0, paidAt = '2026-11-29T17:00:00Z' } = {}) {
  const { rows } = await query(
    `INSERT INTO invoices (number, email, name, phone, status, channel, brand, subtotal, hst, total, refund_total, due_date)
     VALUES ($1,$2,'B',$3,$4,$5,$6,100,13,$7,$8,'2026-11-29') RETURNING id`,
    [number, email, phone, status, channel, brand, total, refunded]);
  await query('INSERT INTO invoice_payments (invoice_id, amount, method, paid_at) VALUES ($1,$2,$3,$4)',
    [rows[0].id, total, 'Cash', paidAt]);
}

suite('lib/google-store-sales');

test('only paid store sales, hashed, once each', async () => {
  const { done } = await withTestDb();
  try {
    await invoice('INV-1', { email: ' Jane.Doe+shop@Gmail.com ' });
    await invoice('INV-2', { channel: 'web' });
    await invoice('INV-3', { channel: 'salvage' });
    await invoice('INV-4', { brand: 'rs_solutions' });
    await invoice('INV-5', { status: 'partial' });
    await invoice('INV-6', { paidAt: '2026-09-01T12:00:00Z' });
    await invoice('INV-7', { email: 'service@rssolutions.ca', phone: '0000000000' });
    await invoice('INV-8', { channel: 'phone', total: 200, refunded: 50 });
    const rows = await storeSaleRows({ now: NOW });
    assert.deepEqual(rows.map((r) => r[6]).sort(), ['INV-1', 'INV-8']);
    const one = rows.find((r) => r[6] === 'INV-1');
    assert.deepEqual(one, ['Store sale', sha('janedoe@gmail.com'), sha('+14165550100'),
      '2026-11-29 12:00:00-05:00', 113, 'CAD', 'INV-1', 'IN_STORE']);
    assert.equal(rows.find((r) => r[6] === 'INV-8')[4], 150);
    assert.ok(!JSON.stringify(rows).includes('@') && !JSON.stringify(rows).includes('4165550100'));
  } finally { done(); }
});

test('an opt-out is left out, and a later yes brings them back', async () => {
  const { done } = await withTestDb();
  try {
    await invoice('INV-1', { email: 'jane.doe@gmail.com', phone: '' });
    await invoice('INV-2', { email: 'other@example.com', phone: '647 555 0101' });
    const say = (identity, channel, event, at) => query(
      'INSERT INTO consent_events (identity, channel, event, at) VALUES ($1,$2,$3,$4)', [identity, channel, event, at]);
    await say('jane.doe@gmail.com', 'email', 'withdrawn', '2026-11-01');
    await say('+16475550101', 'sms', 'withdrawn', '2026-11-01');
    assert.equal((await storeSaleRows({ now: NOW })).length, 0);
    await say('jane.doe@gmail.com', 'email', 'granted', '2026-11-02');
    assert.deepEqual((await storeSaleRows({ now: NOW })).map((r) => r[6]), ['INV-1']);
  } finally { done(); }
});

test('nothing is written until a sheet is set; then a header and the rows', async () => {
  const { done } = await withTestDb();
  try {
    await invoice('INV-1');
    const writes = [];
    const write = async (id, values) => writes.push([id, values]);
    assert.equal((await syncStoreSales({ sheetId: '', write, ready: true, now: NOW })).skipped, 'not configured');
    assert.equal((await syncStoreSales({ sheetId: 'S', write, ready: false, now: NOW })).skipped, 'not configured');
    assert.equal(writes.length, 0);
    assert.deepEqual(await syncStoreSales({ sheetId: 'S', write, ready: true, now: NOW }), { rows: 1 });
    assert.deepEqual(writes[0][1][0], HEADER);
    assert.equal(writes[0][1].length, 2);
  } finally { done(); }
});

test('spelling rules and the Toronto clock', async () => {
  assert.equal(normalEmail('no at sign'), null);
  assert.equal(normalEmail('a.b@example.com'), 'a.b@example.com');
  assert.equal(normalPhone('555'), null);
  assert.equal(conversionTime(new Date('2026-07-01T03:30:00Z')), '2026-06-30 23:30:00-04:00');
});

suite('lib/google-rs-sales');

const H = 'a'.repeat(64);
const good = { ref: 'WS-0123456789abcdef', at: '2026-11-29T17:00:00Z', value: 1999, emailHash: H, phoneHash: '' };

test('only well-formed, hashed rows reach the RS sheet', async () => {
  assert.deepEqual(rsRow(good), ['Workshop seat paid in person', H, '', '2026-11-29 12:00:00-05:00', 1999, 'CAD', good.ref, 'IN_STORE']);
  for (const bad of [{ emailHash: 'jane@example.com' }, { phoneHash: '+14165550100' }, { emailHash: '' }, { value: 0 }, { at: 'x' }, { ref: '=1' }]) {
    assert.equal(rsRow({ ...good, ...bad }), null, JSON.stringify(bad));
  }
});

test('a failed read writes nothing; unset sheet does nothing', async () => {
  const writes = [];
  const write = async (id, values) => writes.push(values);
  const answer = (status, body) => async () => ({ ok: status < 300, status, json: async () => body });
  assert.equal((await syncRsStoreSales({ sheetId: '', key: 'k', write, ready: true })).skipped, 'not configured');
  await assert.rejects(syncRsStoreSales({ sheetId: 'S', key: 'k', write, ready: true, fetchImpl: answer(401, { ok: false }) }), /401/);
  assert.equal(writes.length, 0);
  assert.deepEqual(await syncRsStoreSales({ sheetId: 'S', key: 'k', write, ready: true, fetchImpl: answer(200, { ok: true, sales: [good, {}] }) }), { rows: 1, refused: 1 });
  assert.equal(writes[0].length, 2);
});
