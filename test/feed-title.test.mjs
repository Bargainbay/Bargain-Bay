import assert from 'node:assert/strict';
import { test } from './_harness.mjs';
import { feedTitle } from '../lib/feed-title.js';

const unit = { make: 'Samsung', model: 'RF23', category: 'Refrigerator', condition: 'Refurbished', title: 'Samsung Bespoke Beverage Center Fridge' };

test('brand, size, capacity and type lead; model and condition close', () => {
  assert.equal(
    feedTitle(unit, { configuration: '36-Inch Counter-Depth 4-Door Refrigerator', width_in: 35.75, capacity: '22.8 cu ft', finish: 'White Glass' }),
    'Samsung Bespoke 36 Inch 22.8 Cu Ft Counter-Depth 4-Door Refrigerator, White Glass - RF23 (Refurbished)');
});

test('unconfirmed facts are left out, and a title with no spec keeps its name plus the brand', () => {
  assert.equal(feedTitle({ ...unit, title: 'Fridge' }, { configuration: 'Top Freezer Refrigerator', capacity: '4 cu ft washer / 5 dryer' }),
    'Samsung Top Freezer Refrigerator - RF23 (Refurbished)');
  assert.equal(feedTitle({ ...unit, title: 'French Door Fridge' }, null), 'Samsung French Door Fridge (Refurbished)');
  const long = feedTitle({ ...unit, title: 'x '.repeat(100) }, null);
  assert.ok(long.length <= 150 && long.endsWith('(Refurbished)'));
});

test('no width on a vacuum, the sold size beats the measured one, and a brand only in the title survives', () => {
  assert.equal(feedTitle({ make: 'Shark', model: 'UR1', category: 'Vacuum', condition: 'New in Box', title: 'Shark vacuum' }, { configuration: 'Robot Vacuum', width_in: 13.9 }),
    'Shark Robot Vacuum - UR1 (New in Box)');
  assert.equal(feedTitle({ make: '', model: 'H4', category: 'Refrigerator', condition: 'Refurbished', title: 'Miele 30 in. fridge' }, { configuration: 'Side-by-Side', width_in: 29.4 }),
    'Miele 30 Inch Side-By-Side Refrigerator - H4 (Refurbished)');
});
