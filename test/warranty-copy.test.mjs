// Refurbished units carry 3 months. No listing text or shop-wide sentence may promise them a year.
import { readFileSync } from 'node:fs';
import { suite, test, assert } from './_harness.mjs';
import { seoDescription, CONDITION_COPY } from '../lib/specs.js';
import { WARRANTY_SUMMARY } from '../lib/constants.js';

suite('warranty copy');
const unit = { make: 'LG', model: 'X', category: 'Washer', price: 500, condition: 'Refurbished', warrantyMonths: 12 };

test('a feed description of an undecorated refurbished unit says 3 months', () => {
  assert(seoDescription(unit).includes('3-month warranty'));
  assert(seoDescription({ ...unit, condition: 'New Scratch & Dent' }).includes('one-year warranty'));
});

test('the refurbished explainer never claims a year', () => {
  assert(CONDITION_COPY.Refurbished.includes('3-month warranty'));
  assert(!/one-year/.test(CONDITION_COPY.Refurbished));
});

test('the homepage refurbished banner and the shop-wide summary carry the 3 months', () => {
  assert(WARRANTY_SUMMARY.includes('3 months on refurbished'));
  const home = readFileSync(new URL('../app/page.jsx', import.meta.url), 'utf8');
  assert(home.includes('Bench-tested back to full working order · {REFURBISHED_WARRANTY_MONTHS}-month warranty'));
  assert(!/full one-year warranty/.test(home));
});
