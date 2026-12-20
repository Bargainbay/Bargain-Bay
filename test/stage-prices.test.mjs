import { suite, test, assert, equal } from './_harness.mjs';
import { pricesFor, stageIndex } from '../lib/stage-prices.js';
import { unitPrices } from '../lib/pricing.js';
import { freeDeliveryOver } from '../lib/delivery-zones.js';

suite('holiday stage prices');
const unit = { id: 'A-1', price: 600, compareAt: 1100, cost: 300, category: 'Dryer', title: 'Dryer' };

test('each stage starts and ends on its own Toronto days', () => {
  equal(stageIndex('2026-12-16'), -1);
  equal(stageIndex('2026-12-17'), 0);
  equal(stageIndex('2026-12-26'), 1);
  equal(stageIndex('2027-01-03'), 2);
  equal(stageIndex('2027-01-04'), -1);
  const saved = { 'a-1': [569, 479, 539] };
  equal(pricesFor(saved, '2026-12-27').get('A-1'), 479);
  equal(pricesFor(saved, '2026-12-14').size, 0);
});

test('Boxing Week opens Dec 21 and never puts a price up before Boxing Day', () => {
  equal(stageIndex('2026-12-21'), 2);
  equal(stageIndex('2026-12-27'), 1);
  equal(pricesFor({ 'a-1': [569, 479, 539] }, '2026-12-21').get('A-1'), 539);
  equal(pricesFor({ 'a-1': [529, 479, 539] }, '2026-12-21').get('A-1'), 529);
  equal(pricesFor({ 'a-1': [529, 479, 539] }, '2026-12-28').get('A-1'), 539);
});

test('a stage price lowers a unit and never raises it', () => {
  assert(unitPrices(unit, { stage: 479 }).price < unitPrices(unit).price);
  equal(unitPrices(unit, { stage: 900 }).price, unitPrices(unit).price);
  equal(unitPrices(unit, { cl: { price: 449 }, stage: 479 }).price, unitPrices(unit, { cl: { price: 449 } }).price);
});

test('a stage price stays above a vendor floor', () => {
  assert(unitPrices(unit, { stage: 100, floor: 360 }).price >= 360);
});

test('free delivery over $1,500 within 50 km for the holiday stages only', () => {
  const near = { zone: 'A' };
  equal(freeDeliveryOver(near, new Date('2026-12-16T17:00:00Z')), 5000);
  equal(freeDeliveryOver(near, new Date('2026-12-26T17:00:00Z')), 1500);
  equal(freeDeliveryOver({ zone: 'B' }, new Date('2026-12-26T17:00:00Z')), 5000);
  equal(freeDeliveryOver(near, new Date('2027-01-04T17:00:00Z')), 5000);
});
