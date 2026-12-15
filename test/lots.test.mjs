// Wholesale lots: 55% of retail from 10 units, 42% from 50, never above the unit's own price or under cost.
import { suite, test, equal } from './_harness.mjs';
import { tierFor, lotUnitPrice, priceLot, mixedPick } from '../lib/lot-rules.js';

suite('lib/lot-rules');

test('the tier follows the count', () => {
  equal(tierFor(9), null);
  equal(tierFor(10).rate, 0.55);
  equal(tierFor(49).rate, 0.55);
  equal(tierFor(50).rate, 0.42);
});

test('a unit is the rate on retail, capped at its own price and floored at cost', () => {
  equal(lotUnitPrice({ retail: 1000, sitePrice: 700 }, 0.55), 550);
  equal(lotUnitPrice({ retail: 1000, sitePrice: 500 }, 0.55), 500);
  equal(lotUnitPrice({ retail: 1000, sitePrice: 700, cost: 460 }, 0.42), 460);
});

test('the total uses the tier price, and there is none under ten', () => {
  const u = { retail: 1000, lot: 550, truckload: 420 };
  equal(priceLot(Array(9).fill(u)).total, 0);
  equal(priceLot(Array(10).fill(u)).total, 5500);
  equal(priceLot(Array(50).fill(u)).total, 21000);
});

test('a mixed pick takes each type in turn', () => {
  const units = [['a', 'Hood'], ['b', 'Hood'], ['c', 'Hood'], ['d', 'Range']].map(([id, category]) => ({ id, category }));
  equal(mixedPick(units, 3).join(), 'a,d,b');
  equal(mixedPick(units, 9).length, 4);
});
