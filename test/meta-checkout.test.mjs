import { test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { parseMetaCheckout } from '../lib/meta-checkout.js';

test('reads the ids, drops quantities and keeps attribution', () => {
  const r = parseMetaCheckout('?products=SS-114223-015%3A1%2CS-ORD116275-001%3A2&coupon=save10&utm_source=ig&fbclid=x');
  assert.deepEqual(r.skus, ['SS-114223-015', 'S-ORD116275-001']);
  assert.equal(r.coupon, 'SAVE10');
  assert.equal(r.rest, '?utm_source=ig&fbclid=x');
});

test('nothing usable gives an empty list, and a junk coupon is dropped', () => {
  const r = parseMetaCheckout('?products=&coupon=%3Cscript%3E');
  assert.deepEqual(r.skus, []);
  assert.equal(r.coupon, '');
  assert.equal(r.rest, '');
});
