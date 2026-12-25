// A promo code on a staff invoice (lib/invoice-coupon.js).
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { saveCoupon } from '../lib/coupons.js';
import { applyInvoiceCoupon } from '../lib/invoice-coupon.js';
import { createAndSendInvoice } from '../lib/invoices.js';

const items = () => [
  { description: 'LG fridge', sku: 'A-1', amount: 1000, kind: 'unit' },
  { description: 'Delivery', amount: 100, kind: 'service' }
];
const code = () => saveCoupon({ code: 'TEN', kind: 'percent', value: 10, affiliate: 'Dave', commissionPct: 5 });

suite('promo code on an invoice');

test('comes off the goods only, as a discount line', async () => {
  const { done } = await withTestDb();
  try {
    await code();
    const r = await applyInvoiceCoupon(items(), 'ten', { addHst: true });
    assert(r.ok, r.error); equal(r.discount, 100);
    equal(r.items.at(-1).amount, -100); equal(r.items.at(-1).description, 'Promo code TEN');
    // Applying again replaces the line rather than stacking a second one.
    const again = await applyInvoiceCoupon(r.items, 'TEN', { addHst: true });
    equal(again.items.length, r.items.length);
  } finally { done(); }
});

test('tax-in: the amount typed is tax-in', async () => {
  const { done } = await withTestDb();
  try {
    await code();
    const r = await applyInvoiceCoupon([{ description: 'LG fridge', sku: 'A-1', amount: 1130, kind: 'unit' }], 'TEN', { addHst: true, taxInclusive: true });
    equal(r.discount, 100); equal(r.amount, 113);
  } finally { done(); }
});

test('an unknown code is refused', async () => {
  const { done } = await withTestDb();
  try {
    await code();
    const r = await applyInvoiceCoupon(items(), 'NOPE', {});
    assert(!r.ok);
  } finally { done(); }
});

test('raising the invoice counts the use for the affiliate', async () => {
  const { done } = await withTestDb();
  try {
    await code();
    const promo = await applyInvoiceCoupon(items(), 'TEN', { email: 'ann@x.test', addHst: true });
    const inv = await createAndSendInvoice({ name: 'Ann', email: 'ann@x.test', items: promo.items, addHst: true, sendEmail: false, promo });
    equal(inv.total, 1130);
    const { rows } = await query('SELECT r.code, r.affiliate, r.discount::float8 AS d, o.coupon_code, o.discount::float8 AS od, o.subtotal::float8 AS s FROM coupon_redemptions r JOIN orders o ON o.id = r.order_id');
    equal(rows.length, 1); equal(rows[0].coupon_code, 'TEN'); equal(rows[0].d, 100); equal(rows[0].od, 0); equal(rows[0].s, 1000);
  } finally { done(); }
});
