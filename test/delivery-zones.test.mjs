// Delivery priced by distance from Pickering (lib/delivery-zones.js, lib/delivery-fee.js).
// What must hold: the rate-sheet zones and their edges, the owner's catalog overrides, an
// unknown distance is Zone A AND flagged (never an invented distance), seller shipments stay flat.
import { suite, test, assert, equal } from './_harness.mjs';
import { deliveryFeeForKm, deliveryTotal, freeDeliveryApplies, freeDeliveryLine, freeDeliveryKm, DELIVERY_ZONES } from '../lib/delivery-zones.js';

// A day outside any delivery promotion, so these do not change with the calendar.
const ORDINARY = new Date('2026-11-15T15:00:00Z');

suite('delivery zones — the rate sheet');

test('zones and their edges: 50 is Zone A, 50.1 is Zone B, 150 is Zone C', () => {
  equal(deliveryFeeForKm(0).fee, 94.99); equal(deliveryFeeForKm(50).fee, 94.99); equal(deliveryFeeForKm(50).zone, 'A');
  equal(deliveryFeeForKm(50.1).fee, 139.99); equal(deliveryFeeForKm(100).fee, 139.99);
  equal(deliveryFeeForKm(100.1).fee, 224.99); equal(deliveryFeeForKm(150).fee, 224.99); equal(deliveryFeeForKm(150).zone, 'C');
  equal(deliveryFeeForKm(68.4).verified, true);
});

test('past 150 km: Zone C plus $2 for each km begun beyond it', () => {
  equal(deliveryFeeForKm(150.1).fee, 226.99);
  equal(deliveryFeeForKm(180).fee, 284.99);
  equal(deliveryFeeForKm(180).zone, 'beyond');
});

test('an unknown distance is Zone A and FLAGGED, never a guessed zone', () => {
  for (const km of [null, undefined, '', NaN, -5, 'far']) {
    const r = deliveryFeeForKm(km);
    equal(r.fee, 94.99); equal(r.verified, false); equal(r.km, null);
  }
});

test('the owner\'s catalog price wins; a blank price or a switched-off zone keeps the sheet', () => {
  const o = { 'Delivery – Zone B': { price: 149.99, active: true } };
  equal(deliveryFeeForKm(70, o).fee, 149.99);
  equal(deliveryFeeForKm(30, o).fee, 94.99, 'other zones untouched');
  equal(deliveryFeeForKm(70, { 'Delivery – Zone B': { price: null, active: true } }).fee, 139.99);
  equal(deliveryFeeForKm(70, { 'Delivery – Zone B': { price: 999, active: false } }).fee, 998.99, 'a price is a price; "off" does not make delivery free');
  equal(deliveryFeeForKm(120, { 'Delivery – Zone C': { price: 249.99, active: true } }).fee, 249.99);
  equal(deliveryFeeForKm(160, { 'Delivery – Zone C': { price: 249.99, active: true } }).fee, 269.99, 'the per-km charge rides on the catalog Zone C price');
});

suite('delivery zones — shipments');

const ours = { id: 'A1' };
const seller = (id) => ({ id: `MP-${id}`, marketplace: true, lane: 'C', vendor: { id } });
test('our shipment is priced by distance; each self-shipping seller stays the flat fee', () => {
  equal(deliveryTotal([ours, { id: 'A2' }], 140, 79).total, 140, 'two of ours are one shipment');
  equal(deliveryTotal([ours, seller(1)], 140, 79).total, 219);
  equal(deliveryTotal([seller(1), seller(2), seller(1)], 140, 79).total, 158, 'seller-only cart is not charged our zone fee');
  equal(deliveryTotal([ours], 95, 79).shipments, 1);
});

test('the three zones are the owner\'s starting-list names', () => {
  equal(DELIVERY_ZONES.map((z) => z.name), ['Delivery – Zone A', 'Delivery – Zone B', 'Delivery – Zone C']);
});

suite('delivery zones — free over $5,000');

test('free local delivery: strictly over $5,000, never past 150 km, our shipment only', () => {
  const q = (km) => deliveryFeeForKm(km);
  equal(freeDeliveryApplies(5000, q(30), ORDINARY), false, 'exactly $5,000 is not over');
  equal(freeDeliveryApplies(5000.01, q(30), ORDINARY), true);
  equal(freeDeliveryApplies(6000, q(140), ORDINARY), true, 'Zone C is local');
  equal(freeDeliveryApplies(6000, q(170), ORDINARY), false, 'past 150 km is not local');
  equal(freeDeliveryApplies(6000, q(null), ORDINARY), true, 'an unmeasured address is flagged elsewhere, not charged more');
  equal(deliveryTotal([ours], 140, 79, { free: true }).total, 0);
  equal(deliveryTotal([ours, seller(1)], 140, 79, { free: true }).total, 79, 'the seller ships their own');
});

suite('new arrivals week: free delivery over $1,500 to Zone A');
const day = (iso) => new Date(`${iso}T17:00:00Z`);   // noon Toronto
const q = (km) => deliveryFeeForKm(km);
test('only on Dec 2 to 8, only Zone A, only over $1,500', () => {
  equal(freeDeliveryApplies(1500.01, q(30), day('2026-12-02')), true);
  equal(freeDeliveryApplies(1500.01, q(30), day('2026-12-08')), true);
  equal(freeDeliveryApplies(1500, q(30), day('2026-12-02')), false, 'exactly $1,500 is not over');
  equal(freeDeliveryApplies(2000, q(30), day('2026-12-01')), false);
  equal(freeDeliveryApplies(2000, q(30), day('2026-12-09')), false);
  equal(freeDeliveryApplies(2000, q(80), day('2026-12-03')), false, 'Zone B pays');
  equal(freeDeliveryApplies(6000, q(80), day('2026-12-03')), true, 'the ordinary rule still holds');
  equal(freeDeliveryApplies(2000, q(30), new Date('2026-12-09T04:30:00Z')), true, '11:30pm on the 8th in Toronto');
});

suite('free delivery wording');

test('no threshold is shown without its distance, during the offer and after', () => {
  const during = new Date('2026-12-04T15:00:00Z');
  const after = new Date('2026-12-09T15:00:00Z');
  equal(freeDeliveryLine(during), 'free over $1,500 within 50 km until Dec 8, or over $5,000 within 150 km');
  equal(freeDeliveryLine(after), 'free over $5,000 within 150 km');
  equal(freeDeliveryKm({ zone: 'A' }, during), 50);
  equal(freeDeliveryKm({ zone: 'A' }, after), 150);
});
