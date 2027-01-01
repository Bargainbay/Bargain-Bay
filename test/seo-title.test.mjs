import test from 'node:test';
import assert from 'node:assert/strict';
import { productPageTitle, TITLE_MAX } from '../lib/seo-title.js';

test('a short name keeps itself, its condition and the shop name', () => {
  assert.equal(productPageTitle({ name: 'LG Washer X1', make: 'LG', category: 'Washer', model: 'X1', condition: 'Refurbished' }),
    'LG Washer X1 (Refurbished) | Bargain Bay');
});

test('a long name is cut to make, type and model, within the limit', () => {
  const t = productPageTitle({ name: 'Electrolux 15 Inch Laundry Pedestal, Titanium - EPWD257UTT', make: 'Electrolux', category: 'Laundry Pedestal', model: 'EPWD257UTT', condition: 'New Scratch & Dent' });
  assert.equal(t, 'Electrolux Laundry Pedestal EPWD257UTT (New Scratch & Dent)');
  assert.ok(t.length <= TITLE_MAX);
});
