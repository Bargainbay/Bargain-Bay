import { suite, test, equal } from './_harness.mjs';
import { priceTag } from '../lib/price-tag.js';

suite('price stickers');

test('a price sticker carries both prices and does not repeat the model', () => {
  const t = priceTag({ id: 'IN-1', make: 'Frigidaire', model: 'FPFU19F8WF', title: 'Frigidaire 33" Column Freezer FPFU19F8WF', price: 2400.49, compareAt: 3692.99 });
  equal(t.name, 'Frigidaire 33" Column Freezer');
  equal(t.market, '3,692.99');
  equal(t.price, '2,400.49');
});

test('no retail on file leaves the market price blank', () => {
  const t = priceTag({ id: 'IN-2', make: 'LG', model: 'X1', title: 'Range', price: 500, compareAt: 0 });
  equal(t.market, '');
  equal(t.name, 'LG Range');
});
