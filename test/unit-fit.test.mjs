// A lead is only rung about a unit close in type, size and price to what they looked at.
import { suite, test, assert, equal } from './_harness.mjs';
import { fits, budgetOf } from '../lib/unit-fit.js';
import { whatTheyDid, PROMPT_TITLE } from '../lib/lead-brief.js';

const unit = (title, price, category = 'Refrigerator') => ({ category, title, price });
const garage = unit('Frigidaire 21 Cu. Ft. Garage Ready Upright Refrigerator, White', 800);

suite('unit fit — type, size and price');
test('A DIFFERENT KIND OF FRIDGE IS NOT A MATCH', () => {
  assert(!fits(garage, unit('Hisense 22 cu. ft. French Door Refrigerator', 820)));
  assert(!fits(unit('LG 11.7 cu. ft. Kimchi and Specialty Food Refrigerator', 1019), unit('Electrolux 11.6 cu. ft. Refrigerator', 1000)));
});
test('SAME KIND NEEDS A SIMILAR SIZE AND PRICE', () => {
  assert(fits(garage, unit('Electrolux 20 cu. ft. Upright Refrigerator', 900)));
  assert(!fits(garage, unit('Electrolux 11 cu. ft. Upright Refrigerator', 800)), 'too small');
  assert(!fits(garage, unit('Electrolux 21 cu. ft. Upright Refrigerator', 1400)), 'too dear');
  assert(!fits(garage, unit('Electrolux Upright Refrigerator', 800)), 'size unknown');
});
test('BUDGET IS READ FROM THEIR OWN WORDS', () => {
  equal(budgetOf('a white dryer under $400'), 400);
  equal(budgetOf('budget 1,200'), 1200);
  equal(budgetOf('a fridge'), 0);
});
test('A CART NOTE READS AS WHAT THEY DID', () => {
  equal(whatTheyDid('Abandoned cart: Abandoned cart: 1 unit, $419.99. Left in their cart and did not check out: Hisense Freezer (PS-1). Reach out by phone or personal email only — no automated messages.'),
    'Left in their cart ($419.99): Hisense Freezer (PS-1). Call or personal email only');
  assert(new RegExp(PROMPT_TITLE).test('URGENT New arrival for Sam: A1'));
  assert(!new RegExp(PROMPT_TITLE).test('Call back (phone lead): a fridge'));
});
