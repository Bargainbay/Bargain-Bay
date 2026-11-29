// The daily call list and the daily Black Friday email.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createLead, listLeads } from '../lib/leads.js';
import { assignDailyLeads, saveDailyConfig, poolSize } from '../lib/lead-daily.js';
import { composeBfEmail, sendDailyBfEmail, previewBfEmail } from '../lib/bf-daily.js';

const owner = { email: 'owner@example.ca', name: 'Owner', admin: true };
const reps = ['one@example.ca', 'two@example.ca'];
const seed = async (n, extra = {}) => {
  for (let i = 0; i < n; i++) await createLead({ company: `Co ${extra.tag || ''}${i}`, phone: `416555${String((extra.base || 0) + i).padStart(4, '0')}`, segment: extra.segment || 'retailer', nextStep: extra.nextStep }, owner);
};

suite('daily call list');

test('does nothing until switched on', async () => {
  const { done } = await withTestDb();
  try {
    await seed(3);
    const r = await assignDailyLeads();
    equal(r.skipped, 'switched off'); equal(await poolSize(), 3);
  } finally { await done(); }
});

test('hands each rep their number once a day, best first, dealt in turn', async () => {
  const { done } = await withTestDb();
  try {
    await seed(4);
    await seed(4, { tag: 'pm', base: 100, segment: 'property_management', nextStep: 'Pickering. Cold list' });
    await saveDailyConfig({ enabled: true, perRep: 3, reps });
    const first = await assignDailyLeads();
    equal(first.assigned, { 'one@example.ca': 3, 'two@example.ca': 3 });
    equal(first.pool, 2); assert(first.low, 'a short pool is reported');
    const mine = await listLeads({}, { email: reps[0], admin: false });
    equal(mine.length, 3);
    equal(mine.filter((l) => l.segment === 'property_management').length, 2, 'property managers go first, shared');
    assert(mine.every((l) => l.next_step_at), 'due today');
    const again = await assignDailyLeads();
    equal(again.assigned, { 'one@example.ca': 0, 'two@example.ca': 0 });
  } finally { await done(); }
});

test('a partner lead, a lead with no phone and an owned lead are left alone', async () => {
  const { done } = await withTestDb();
  try {
    await seed(3);
    await query(`UPDATE leads SET partner_email = 'p@example.ca' WHERE company = 'Co 0'`);
    await query(`UPDATE leads SET phone = NULL, email = 'a@b.ca' WHERE company = 'Co 1'`);
    await query(`UPDATE leads SET owner_email = 'someone@example.ca' WHERE company = 'Co 2'`);
    await saveDailyConfig({ enabled: true, perRep: 5, reps });
    const r = await assignDailyLeads();
    equal(r.assigned, { 'one@example.ca': 0, 'two@example.ca': 0 });
  } finally { await done(); }
});

suite('daily Black Friday email');

const unit = (i, extra = {}) => ({ id: `U${i}`, make: 'LG', model: `M${i}`, category: ['Range', 'Refrigerator', 'Washer', 'Dryer', 'Dishwasher'][i % 5], price: 500 + i, compareAt: 1500, image: `/model-photos/M${i}.jpg`, condition: 'New Open Box', onClearance: true, clearanceNote: 'Black Friday', ...extra });

test('a designed email: banner, photos, sale prices, buttons, and it changes day to day', () => {
  const units = Array.from({ length: 20 }, (_, i) => unit(i));
  const a = composeBfEmail(units, '2026-11-26');
  const b = composeBfEmail(units, '2026-11-27');
  equal(a.count, 7);
  equal((a.html.match(/<img /g) || []).length, 8, 'the logo and a photo for every deal');
  assert(a.html.includes('SHOP NOW') && a.html.includes('GRAB THIS DEAL') && a.html.includes('/black-friday'));
  assert(/up to 67% off/i.test(a.subject), a.subject);
  assert(/>Final sale</.test(a.html) && a.html.includes('no returns, refunds or exchanges'), 'over 30% off is marked final sale');
  assert(!/one of a kind|one of each/i.test(a.html));
  assert(a.html !== b.html && a.subject !== b.subject);
  assert(/^Last day/.test(composeBfEmail(units, '2026-11-30').subject));
});

test('only marked Black Friday units, and nothing to send when there are none', () => {
  assert(composeBfEmail([], '2026-11-26') === null, 'nothing in stock, nothing to send');
  assert(composeBfEmail([unit(1, { condition: 'Refurbished' })], '2026-11-26') === null, 'refurbished is not in the sale');
  assert(composeBfEmail([unit(1, { onClearance: false, clearanceNote: '' })], '2026-11-26') === null, 'a unit not on sale is not advertised as one');
  const mixed = composeBfEmail([unit(1), unit(2, { onClearance: false, clearanceNote: '' })], '2026-11-26');
  assert(mixed.html.includes('/product/U1') && !mixed.html.includes('/product/U2'));
});

test('the preview quotes the Black Friday price the shop charges, not the tracker price', async () => {
  const { done } = await withTestDb();
  try {
    await query(`INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, active, image_url)
      VALUES ('BF-1', 'LG', 'WM3090CW', 'Washer', 'LG Washer', 'New Open Box', 900, 1500, true, NULL)`);
    await query(`INSERT INTO clearance (sku, price, warranty_months, note, active) VALUES ('BF-1', 777, 12, 'Black Friday', true)`);
    const email = await previewBfEmail('2026-11-29');
    assert(email, 'something to send');
    assert(email.html.includes('$777.00') && !email.html.includes('$900.00'), 'sale price only');
    assert(email.head.includes('DiscountOffer'));
  } finally { await done(); }
});

test('sends nothing while switched off', async () => {
  const { done } = await withTestDb();
  try { equal((await sendDailyBfEmail({ today: '2026-11-27' })).skipped, 'switched off'); } finally { await done(); }
});
