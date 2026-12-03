import { test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { SOLD_WITH, withPartners, missingPartners } from '../lib/set-only.js';
import { addToCart, removeFromCart, getCart } from '../lib/cart.js';

const [washer, dryer] = Object.entries(SOLD_WITH)[0];

test('the washer never stands alone in a cart or an order', () => {
  assert.deepEqual(withPartners([washer]), [washer, dryer]);
  assert.deepEqual(withPartners([dryer]), [dryer]);
  assert.deepEqual(missingPartners([washer]), [washer]);
  assert.deepEqual(missingPartners([washer, dryer]), []);
  assert.deepEqual(missingPartners([dryer]), []);
});

test('adding the washer brings the dryer; removing the dryer removes the washer', () => {
  let store = '[]';
  globalThis.window = { dispatchEvent() {} };
  globalThis.localStorage = { getItem: () => store, setItem: (_k, v) => { store = v; } };
  try {
    addToCart(washer);
    assert.deepEqual(getCart(), [washer, dryer]);
    removeFromCart(dryer);
    assert.deepEqual(getCart(), []);
    addToCart(washer);
    removeFromCart(washer);
    assert.deepEqual(getCart(), [dryer]);
  } finally { delete globalThis.window; delete globalThis.localStorage; }
});
