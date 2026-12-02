// Width filter, arrival alerts and the review follow-up.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { widthIndex, widthInches, fitsWidth } from '../lib/widths.js';
import { filterUnits } from '../lib/shop-facets.js';
import { normalizeCriteria, matchesAlert } from '../lib/stock-alert-rules.js';
import { parseContact, createStockAlert, sendStockAlerts, cancelStockAlert } from '../lib/stock-alerts.js';
import { sendReviewReminders } from '../lib/review-reminders.js';
import { resetGrowthSchema } from '../lib/growth-schema.js';
import { withdrawConsent } from '../lib/consent.js';
import { linkToken } from '../lib/links.js';

suite('will it fit — widths');

test('a width is only ever one somebody stated', () => {
  const byModel = widthIndex({ A: { model: 'abc1', width_in: 29.9 } }, { XYZ: { width: 27 } });
  equal(widthInches({ id: 'Q', model: 'ABC1' }, { byModel }), 29.9);
  equal(widthInches({ id: 'Q', model: 'xyz' }, { byModel }), 27);
  equal(widthInches({ id: 'Q', model: 'N', title: 'LG 36 inch fridge' }, { byModel }), 36);
  equal(widthInches({ id: 'Q', model: 'PCWD3080', title: 'Wall oven' }, { byModel }), null);
});

test('fits up to N, and an unknown width never fits', () => {
  assert(fitsWidth(29.9, 30)); assert(fitsWidth(30, 30)); assert(!fitsWidth(30.25, 30)); assert(!fitsWidth(null, 36));
  equal(filterUnits([{ widthIn: 24 }, { widthIn: 33 }, {}], { width: '30' }).length, 1);
});

test('an alert matches kind, price and width', () => {
  const c = normalizeCriteria({ collection: 'refrigerators', maxPrice: '1000', maxWidth: '30' });
  const u = { category: 'Refrigerator', price: 900, widthIn: 29.5 };
  assert(matchesAlert(u, c));
  assert(!matchesAlert({ ...u, price: 1001 }, c));
  assert(!matchesAlert({ ...u, widthIn: 36 }, c));
  assert(!matchesAlert({ ...u, category: 'Range' }, c));
  assert(!matchesAlert({ ...u, comingSoon: {} }, c));
  equal(normalizeCriteria({ collection: 'under-500' }), null);
});

test('a contact is an email or a North American mobile', () => {
  equal(parseContact(' A@B.ca ')?.contact, 'a@b.ca');
  equal(parseContact('(647) 555-0123')?.channel, 'sms');
  equal(parseContact('123'), null);
});

suite('arrival alerts');

async function seeded() {
  resetGrowthSchema();
  const db = await withTestDb();
  await db.client.query(`INSERT INTO products (sku, make, model, category, title, condition, price, active) VALUES ('OLD-1','LG','M1','Refrigerator','LG fridge','Like New',500,true)`);
  return db;
}
const unit = (id, price = 700) => ({ id, make: 'LG', model: 'M2', category: 'Refrigerator', condition: 'Like New', price, widthIn: 30 });

test('only a unit that is new since the request is sent, once, and never outside production', async () => {
  const { done } = await seeded();
  try {
    const r = await createStockAlert({ contact: 'shopper@example.ca', collection: 'refrigerators' }, {});
    assert(r.ok, r.error);
    const mails = [];
    const email = async (m) => { mails.push(m); return { ok: true }; };
    const run = (available, production = true) => sendStockAlerts({ email, hour: 12, production, available });
    equal((await run([unit('OLD-1')])).sent, 0);
    equal((await run([unit('OLD-1'), unit('NEW-1')], false)).sent, 0);
    equal((await run([unit('OLD-1'), unit('NEW-1')])).sent, 1);
    assert(mails[0].html.includes('/alerts/cancel'));
    equal((await run([unit('NEW-1'), unit('NEW-2')])).sent, 0, 'one message a day');
    equal(mails.length, 1);
  } finally { done(); }
});

test('someone who unsubscribed gets nothing, and a cancel link needs its token', async () => {
  const { client, done } = await seeded();
  try {
    assert((await createStockAlert({ contact: 'gone@example.ca', collection: 'refrigerators' }, {})).ok);
    await withdrawConsent({ channel: 'email', email: 'gone@example.ca', source: 'unsubscribe_link' });
    const r = await sendStockAlerts({ email: async () => { throw new Error('sent'); }, hour: 12, production: true, available: [unit('NEW-9')] });
    equal(r.blocked, 1);
    const id = (await client.query('SELECT id FROM stock_alerts')).rows[0].id;
    equal(await cancelStockAlert(id, 'nope'), false);
    equal(await cancelStockAlert(id, linkToken('alert', String(id))), true);
  } finally { done(); }
});

suite('review follow-up');

test('asks a delivered buyer once', async () => {
  const { client, done } = await seeded();
  try {
    await client.query(`INSERT INTO orders (order_number, email, name, status, total, delivery_method, delivered_at) VALUES ('BB-1','b@example.ca','Bee','delivered',100,'pickup', now() - interval '4 days')`);
    let n = 0;
    const go = () => sendReviewReminders({ force: true, production: true, send: async () => { n++; return { ok: true }; } });
    equal((await go()).sent, 1);
    equal((await go()).sent, 0);
    equal(n, 1);
  } finally { done(); }
});
