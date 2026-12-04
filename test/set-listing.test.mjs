import assert from 'node:assert/strict';
import { test } from './_harness.mjs';
import { setFigures } from '../lib/set-listing.js';
import { SET_LISTINGS, partnerOf } from '../lib/set-only.js';

test('a set listing costs both units less the package, against both retails', () => {
  const a = { id: 'A', price: 600, compareAt: 1000 }, b = { id: 'B', price: 700, compareAt: 1100 };
  const priced = new Map([['A', { price: 576.49 }], ['B', { price: 600.99 }]]);
  assert.deepEqual(setFigures(a, b, priced, 94.99), { current: 1082.49, regular: 2100 });
});

test('every set listing is filed under one half of a locked pair', () => {
  for (const sku of Object.keys(SET_LISTINGS)) {
    assert.ok(partnerOf(sku));
    assert.ok(!SET_LISTINGS[partnerOf(sku)]);
  }
});
