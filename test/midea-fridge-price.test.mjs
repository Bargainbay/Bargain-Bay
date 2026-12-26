import test from 'node:test';
import assert from 'node:assert/strict';
import { unitPrices } from '../lib/pricing.js';

const unit = (price) => ({ id: 'F1', make: 'Midea', model: 'MRF18B4AST', price, compareAt: 1400, cost: 300 });

test('Midea 18 cu ft fridge is $699.99 whatever the list, markdown or stage price', () => {
  for (const price of [664.99, 696.49, 712.49]) assert.equal(unitPrices(unit(price)).clientPrice, 699.99);
  assert.equal(unitPrices(unit(712.49), { cl: { price: 500 }, stage: 450 }).clientPrice, 699.99);
  assert.ok(unitPrices(unit(712.49), { member: true }).price <= 699.99);
});
