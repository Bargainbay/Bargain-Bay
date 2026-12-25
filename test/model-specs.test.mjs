import assert from 'node:assert/strict';
import { test } from './_harness.mjs';
import { specFor, dimensions, sizeLine, productName, modelsWithoutSpecs } from '../lib/model-specs.js';
import { googleCategoryId } from '../lib/google-category.js';
import data from '../data/model-specs.json';

test('every published size keeps its source and is plausible', () => {
  for (const [model, s] of Object.entries(data)) {
    // A size is only ever published with the page it came from.
    if (s.width_in || s.height_in || s.depth_in) assert.ok(/^(https:\/\/|Measured by )/.test(s.source_url || ''), `${model} has no source`);
    for (const k of ['width_in', 'height_in', 'depth_in']) {
      if (s[k] != null) assert.ok(s[k] > 1 && s[k] < 100, `${model} ${k} ${s[k]}`);
    }
    // Copy is by model: it must never promise a warranty, price or condition that belongs to a unit.
    assert.doesNotMatch(`${s.summary} ${(s.features || []).join(' ')}`, /warranty|\$\d|one[ -]of[ -]a[ -]kind/i, model);
  }
});

test('an unknown model invents nothing', () => {
  const u = { make: 'Acme', model: 'NOPE-1', category: 'Range', title: 'Acme NOPE-1' };
  assert.equal(specFor(u), null);
  assert.deepEqual(dimensions(null), []);
  assert.equal(sizeLine(null), '');
  assert.equal(productName(u), 'Acme Range NOPE-1');
  assert.deepEqual(modelsWithoutSpecs([u]), ['Acme NOPE-1']);
});

test('a real title is left alone, and categories map to Google ids', () => {
  assert.equal(productName({ make: 'LG', model: 'X1', title: 'LG 27 Inch Washer X1' }), 'LG 27 Inch Washer X1');
  assert.equal(sizeLine({ width_in: 30, depth_in: 25.5 }), '30" W x 25.5" D');
  assert.equal(googleCategoryId('Refrigerator'), 686);
  assert.equal(googleCategoryId('Something new'), 604);
});
