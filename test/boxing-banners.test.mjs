import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { boardItems, ITEMS } from '../lib/boxing-banners.js';
import { animateSlides } from '../lib/holiday-slides.js';
import { existsSync } from 'node:fs';

const unit = (model, price, extra = {}) => ({ id: model + price, model, price, make: 'X', ...extra });

suite('animated Boxing banners');
test('a board quotes the lowest price on sale and drops what has sold', () => {
  const [a, ...rest] = boardItems('bwhome', [unit('FRBG1224AV', 744.99), unit('FRBG1224AV', 698.99)]);
  assert.equal(a.key, 'frig24');
  assert.equal(a.price, '$698.99');
  assert.equal(a.from, true);
  assert.equal(rest.length, 0);
});

test('sellers’ units are never advertised, and an empty board keeps its picture', () => {
  assert.equal(boardItems('bwhome', [unit('XPB50-2008S(52AS)', 1, { marketplace: true })]), null);
  assert.deepEqual(animateSlides([{ id: 'boxingweek' }], []), [{ id: 'boxingweek' }]);
});

test('every cut-out exists', () => {
  for (const { img } of Object.values(ITEMS)) assert.ok(existsSync('public' + img), img);
});
