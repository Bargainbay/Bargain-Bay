// Free delivery and sale prices on the owner's and the reps' invoices.
import { suite, test, equal, assert } from './_harness.mjs';
import { applyFreeDelivery, isPlainDeliveryLine } from '../lib/free-delivery.js';
import { withFreeDelivery } from '../lib/free-delivery-server.js';
import { priceInvoice } from '../lib/invoices.js';
import { priceToType } from '../lib/invoice-lines.js';

const unit = (amount) => ({ description: 'Fridge (X-1)', amount, sku: 'X-1', kind: 'unit' });
const del = (amount, description = 'Delivery') => ({ description, amount, kind: 'service' });
const zoneA = { zone: 'A', km: 12 };
const promo = new Date('2026-12-03T17:00:00Z');
const ordinary = new Date('2026-12-15T17:00:00Z');
const at = (items, extra = {}) => ({ deliveryMethod: 'delivery', address: '1 Main St', city: 'Ajax', postal: 'L1S 1A1', addHst: true,
  onDate: '2026-12-03', quoteFor: async () => zoneA, ...extra, items });

suite('free delivery on staff invoices');
test('over the threshold the delivery charge comes off and no line is shown', () => {
  const r = applyFreeDelivery([unit(1600), del(95)], { quote: zoneA, now: promo });
  assert(r.applied);
  equal(r.items.length, 1);
  equal(r.items[0].amount, 1600);
  equal(priceInvoice(r.items, { addHst: true }).total, 1808);
});
test('an old "included" line comes off, its money goes back on the appliance and the total is unchanged', () => {
  const old = [unit(600), unit(704.01), del(94.99, 'Delivery — included (order over $1,500)')];
  const r = applyFreeDelivery(old, { quote: zoneA, now: ordinary });
  assert(r.applied, 'stays free after the offer');
  equal(r.items.length, 2);
  equal(r.items[1].amount, 799);
  equal(priceInvoice(r.items, { addHst: true }).total, priceInvoice(old, { addHst: true }).total);
});
test('not under the threshold, not outside the zone, and the ordinary $5,000 rule after the week', () => {
  assert(!applyFreeDelivery([unit(1500), del(95)], { quote: zoneA, now: promo }).applied);
  assert(!applyFreeDelivery([unit(1600), del(140)], { quote: { zone: 'B' }, now: promo }).applied);
  assert(!applyFreeDelivery([unit(1600), del(95)], { quote: zoneA, now: ordinary }).applied);
  assert(applyFreeDelivery([unit(5200), del(95)], { quote: zoneA, now: ordinary }).applied);
});
test('discounts count against the threshold; tax-in prices are measured before tax', () => {
  assert(!applyFreeDelivery([unit(1600), { description: 'Discount', amount: -150, kind: 'discount' }, del(95)], { quote: zoneA, now: promo }).applied);
  assert(!applyFreeDelivery([unit(1650), del(95)], { quote: zoneA, now: promo, taxInclusive: true }).applied, '$1,650 tax-in is $1,460');
  assert(applyFreeDelivery([unit(1700), del(95)], { quote: zoneA, now: promo, taxInclusive: true }).applied);
});
test('only plain delivery lines are waived', () => {
  assert(isPlainDeliveryLine(del(1, 'Delivery – Zone A')) && isPlainDeliveryLine(del(1, 'local delivery fee')));
  assert(!isPlainDeliveryLine(del(1, 'Delivery and installation')));
  assert(!applyFreeDelivery([unit(1600), del(250, 'Delivery and installation')], { quote: zoneA, now: promo }).applied);
  const r = applyFreeDelivery([unit(1600)], { quote: zoneA, now: promo });
  assert(r.applied);
  equal(r.items.length, 1);
});
test('server side: pickup, old sales and already-charged delivery are left alone; a failed lookup changes nothing', async () => {
  const items = [unit(1600), del(95)];
  assert((await withFreeDelivery(items, at(items))).applied);
  assert(!(await withFreeDelivery(items, at(items, { deliveryMethod: 'pickup' }))).applied);
  assert(!(await withFreeDelivery([unit(6000), del(95)], at(items, { onDate: '2026-11-20' }))).applied);
  assert(!(await withFreeDelivery(items, at(items, { previous: [del(95)] }))).applied);
  const r = await withFreeDelivery(items, at(items, { quoteFor: async () => { throw new Error('maps down'); } }));
  equal(r.items, items);
});
test('a picked price is typed with tax in a tax-in form', () => {
  equal(priceToType(1000, false), '1000');
  equal(priceToType(1000, true), '1130');
  equal(priceToType(0, true), '');
});
