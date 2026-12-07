import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { modelSlug, modelList, brandList, brandPath, slugify } from '../lib/seo-pages.js';
import { returnPolicySchema } from '../lib/return-schema.js';

suite('seo pages');
test('brand and model pages come only from real names and model numbers', () => {
  assert.equal(modelSlug({ make: 'LG', model: 'WM3400CW' }), 'lg-wm3400cw');
  assert.equal(modelSlug({ make: 'GE', model: 'stove' }), null);
  assert.equal(modelSlug({ make: 'LG', model: 'WM3400CW', vesta: true }), null);
  assert.equal(brandPath('LG 27" Frontload Washer'), '/brands/lg');
  assert.equal(slugify('GE Café'), 'ge-cafe');
  const units = [{ make: 'LG', model: 'WM3400CW' }, { make: 'lg', model: 'wm3400cw' }];
  assert.equal(modelList(units).length, 1);
  assert.equal(brandList(units).length, 1);
});

test('the return policy Google reads follows the final-sale line', () => {
  const deep = returnPolicySchema({ price: 500, compareAt: 1000 }, 'https://x');
  assert.match(deep.returnPolicyCategory, /NotPermitted/);
  const light = returnPolicySchema({ price: 800, compareAt: 1000 }, 'https://x');
  assert.equal(light.merchantReturnDays, 14);
  assert.equal(light.restockingFee.value, 160);
});
