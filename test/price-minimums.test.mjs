import { suite, test, assert, equal } from './_harness.mjs';
import { minimumFor, minimumProblem, findUnder } from '../lib/price-minimums.js';

suite('price minimums on laundry and stoves');

const u = (category, compareAt, extra = {}) => ({ id: 'X-1', make: 'LG', model: 'M1', category, compareAt, ...extra });

test('washers, dryers and stoves up to $2,000: 80% public, 70% members', () => {
  for (const c of ['Washer', 'Dryer', 'Laundry Centre', 'Range']) {
    equal(minimumFor(u(c, 1000)).public, 800);
    equal(minimumFor(u(c, 1000)).member, 700);
  }
  equal(minimumFor(u('Range', 2000)).public, 1600);
});

test('a stove over $2,000 may go cheaper; a dear washer may not', () => {
  equal(minimumFor(u('Range', 3000)).public, 2100);
  equal(minimumFor(u('Range', 3000)).member, 1800);
  equal(minimumFor(u('Washer', 3000)).public, 2400);
});

test('nothing else has a minimum, and neither does a unit with no retail', () => {
  for (const c of ['Refrigerator', 'Dishwasher', 'Range Hood', 'Laundry Pedestal', 'Cooktop']) equal(minimumFor(u(c, 1000)), null);
  equal(minimumFor(u('Washer', 0)), null);
});

test('a price ending that is under by less than a dollar is fine', () => {
  equal(minimumProblem(u('Washer', 1000), 799.49), '');
  assert(minimumProblem(u('Washer', 1000), 700).includes('cannot go under'));
  assert(minimumProblem(u('Washer', 1000), 650, 'member').includes('member'));
});

test('finds public, member and set prices that are too low', () => {
  const w = u('Washer', 1000), d = u('Dryer', 1000, { id: 'X-2' });
  const r = findUnder(
    [{ unit: w, price: 600, memberPrice: 550 }, { unit: d, price: 850, memberPrice: 750 }],
    [{ title: 'Pair', price: 1200, units: [w, d] }, { title: 'Fine', price: 1700, units: [w, d] }]);
  equal(r.checked, 2);
  equal(r.public.map((x) => x.sku).join(), 'X-1');
  equal(r.member.map((x) => x.sku).join(), 'X-1');
  equal(r.sets.map((x) => x.name).join(), 'Pair');
});
