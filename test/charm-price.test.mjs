import { suite, test, equal, assert } from './_harness.mjs';
import { charmPrice } from '../lib/constants.js';
import { unitPrices } from '../lib/pricing.js';

suite('prices end in .49 or .99');

test('every price lands on the nearest .49 or .99', () => {
  equal(charmPrice(500), 499.99);
  equal(charmPrice(1078.92), 1078.99);
  equal(charmPrice(699.3), 699.49);
  equal(charmPrice(699.49), 699.49);
  equal(charmPrice(699.99), 699.99);
  equal(charmPrice(0.1), 0.49);
  equal(charmPrice(0), 0);
});

test('rounding never goes under a floor', () => {
  equal(charmPrice(500, 500), 500.49);
  const p = unitPrices({ id: 'X', price: 800, compareAt: 1600, cost: 780 }, { floor: 800 });
  equal(p.price, 800.49);
});

test('a member never pays more than the public', () => {
  const p = unitPrices({ id: 'X', price: 500, compareAt: 600, cost: 495 }, { member: true });
  assert(p.price <= p.clientPrice);
  assert(p.price >= 495);
});
