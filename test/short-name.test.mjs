import { suite, test, equal } from './_harness.mjs';
import { shortName } from '../lib/short-name.js';

suite('short names');

test('a wine cooler or drawer fridge filed under Refrigerator is not called a plain fridge', () => {
  equal(shortName({ category: 'Refrigerator', title: 'Compact Wine Cooler Under Counter Wine Refrigerator' }), 'Wine Cooler');
  equal(shortName({ category: 'Refrigerator', title: 'Built-In Dual Drawer Refrigerator, Matte White' }), 'Drawer Fridge');
});
