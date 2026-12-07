import { test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { SOLD_WITH, withPartners, missingPartners, setProblem } from '../lib/set-only.js';
import { addToCart, removeFromCart, getCart } from '../lib/cart.js';

const [washer, dryer] = Object.entries(SOLD_WITH)[0];

test('neither half of the pair stands alone in a cart or an order', () => {
  assert.equal(SOLD_WITH[dryer], washer);
  assert.deepEqual(withPartners([washer]), [washer, dryer]);
  assert.deepEqual(withPartners([dryer]), [dryer, washer]);
  assert.deepEqual(missingPartners([washer]), [washer]);
  assert.deepEqual(missingPartners([dryer]), [dryer]);
  assert.deepEqual(missingPartners([washer, dryer]), []);
});

test('adding one half brings the other; removing either removes both', () => {
  let store = '[]';
  globalThis.window = { dispatchEvent() {} };
  globalThis.localStorage = { getItem: () => store, setItem: (_k, v) => { store = v; } };
  try {
    for (const [add, drop] of [[washer, dryer], [dryer, washer], [washer, washer]]) {
      addToCart(add);
      assert.deepEqual([...getCart()].sort(), [washer, dryer].sort());
      removeFromCart(drop);
      assert.deepEqual(getCart(), []);
    }
  } finally { delete globalThis.window; delete globalThis.localStorage; }
});

test('staff documents with half a pair are refused, whole pairs and other units pass', () => {
  assert.match(setProblem([washer, 'X-1']), /only sold as a set/);
  assert.match(setProblem([dryer.toLowerCase()]), /only sold as a set/);
  assert.equal(setProblem([washer, dryer]), '');
  assert.equal(setProblem(['X-1', null]), '');
});
