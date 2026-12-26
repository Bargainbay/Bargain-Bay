import { test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { applyLotPricing } from '../lib/lot-pricing.js';

const u = (id, price, compareAt, condition = 'New Scratch & Dent') => ({ id, price, compareAt, condition });

test('the lot is raised to its share of retail, on both tiers', () => {
  const { units, raised } = applyLotPricing([u('S-ORD116361-001', 660.09, 942.99), u('S-ORD116361-004', 2155.8, 3593)]);
  assert.deepEqual(units.map((x) => x.price), [707.24, 2515.1]);
  assert.equal(raised, 2);
});

test('never lowers, never touches other lots or refurbished', () => {
  const list = [u('S-ORD116361-002', 2000, 2500), u('S-ORD116275-001', 100, 1000), u('S-ORD116361-003', 100, 1000, 'Refurbished')];
  assert.deepEqual(applyLotPricing(list).units, list);
});

test('New in Box in the lot is priced at 75% of retail on a .49 / .99 ending, even when that lowers it', () => {
  const { units } = applyLotPricing([u('S-ORD116361-036', 843.99, 992.99, 'New in Box'), u('S-ORD116361-003', 253.49, 298, 'New in Box'), u('S-ORD116275-001', 90, 100, 'New in Box')]);
  assert.deepEqual(units.map((x) => x.price), [744.99, 223.49, 90]);
});
