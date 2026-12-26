import { test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { columnFreezerSlide } from '../lib/column-freezers.js';

const unit = (id, price, compareAt) => ({ id, price, compareAt, make: 'X', model: 'M', image: '/a.jpg' });

test('shows each brand with retail crossed out and the saving', () => {
  const s = columnFreezerSlide([unit('7405738040-015', 1798.99, 4193), unit('S-ORD116219-015', 1798.99, 3692.99)]);
  assert.deepEqual(s.offers.map((o) => o.brand), ['Frigidaire', 'Electrolux']);
  assert.equal(s.offers[1].was, '$4,193.00');
  assert.equal(s.offers[1].save, '$2,394');
  assert.equal(s.bestSave, '$2,394');
});

test('a sold brand drops off, and with none left there is no banner', () => {
  assert.equal(columnFreezerSlide([unit('7405738040-015', 1798.99, 4193)]).offers.length, 1);
  assert.equal(columnFreezerSlide([]), null);
  assert.equal(columnFreezerSlide([unit('7405738040-015', 2096.49, 4193)]), null);
});
