import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { schemaName, shippingSchema, SCHEMA_NAME_MAX } from '../lib/product-schema.js';

suite('product schema');
test('a long product name is cut at a word within Google\'s limit', () => {
  const long = 'Frigidaire Gallery GRMG2272CF Counter Depth French Door Refrigerator, 36 inch Width, 22.1 cu. ft. Capacity, Counter Depth, Water Dispenser (Interior), Ice Dispenser (Freezer Located), Stainless Steel colour';
  const s = schemaName(long);
  assert.ok(s.length <= SCHEMA_NAME_MAX);
  assert.ok(long.startsWith(s));
  assert.match(long.slice(s.length), /^[\s,;:(-]/);
  assert.equal(schemaName('LG Range'), 'LG Range');
});

test('shipping states Ontario, the local-delivery ceiling and the owner\'s price', () => {
  assert.equal(shippingSchema().shippingRate.maxValue, 224.99);
  assert.equal(shippingSchema().shippingDestination.addressRegion, 'ON');
  const o = shippingSchema({ 'Delivery – Zone C': { price: 250, active: true } });
  assert.ok(o.shippingRate.maxValue >= 249 && o.shippingRate.maxValue <= 251);
});
