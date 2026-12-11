import { suite, test, assert, equal } from './_harness.mjs';
import { seriesOf, finishOf, findPairs, setPrice } from '../lib/laundry-sets.js';

suite('washer and dryer sets list themselves');

const W = (id, make, model, price = 900, compareAt = 1000) => ({ id, make, model, category: 'Washer', price, compareAt });
const D = (id, make, model, price = 900, compareAt = 1000) => ({ ...W(id, make, model, price, compareAt), category: 'Dryer' });
const pairs = (units, taken) => findPairs(units, taken).map((p) => [p.washer.id, p.dryer.id]);

test('reads series and colour off real model numbers', () => {
  equal(seriesOf(W('a', 'LG', 'WM6700HBA')), '670');
  equal(finishOf(W('a', 'LG', 'WM6700HBA')), 'B');
  equal(finishOf(D('b', 'LG', 'DLEX6700B')), 'B');
  equal(seriesOf(D('b', 'Electrolux', 'ELFE753CAW')), '753');
  equal(finishOf(D('b', 'Electrolux', 'ELFE753CAT2')), 'T');
});

test('pairs the three sets the owner made by hand', () => {
  equal(pairs([W('1', 'LG', 'WM3400CW'), D('2', 'LG', 'DLE3400W'), W('3', 'Electrolux', 'ELFW7537AW'), D('4', 'Electrolux', 'ELFE753CAW'), W('5', 'LG', 'WM6700HBA'), D('6', 'LG', 'DLEX6700B')]),
    [['1', '2'], ['3', '4'], ['5', '6']]);
});

test('will not pair another colour, series or brand, or a unit already in a set', () => {
  const w = W('1', 'Electrolux', 'ELFW7537AW');
  equal(pairs([w, D('2', 'Electrolux', 'ELFE753CAT2')]), []);
  equal(pairs([w, D('2', 'Electrolux', 'ELFE763CAW')]), []);
  equal(pairs([w, D('2', 'LG', 'DLE7530W')]), []);
  equal(pairs([w, D('2', 'Electrolux', 'ELFE753CAW')], new Set(['2'])), []);
});

test('one dryer is only used once', () => {
  equal(findPairs([W('1', 'LG', 'WM3400CW'), W('2', 'LG', 'WM3400CW'), D('3', 'LG', 'DLE3400W')]).length, 1);
});

test('a set is 8% off, but never under 80% of retail', () => {
  equal(setPrice(W('1', 'LG', 'A', 950), D('2', 'LG', 'B', 950)).price, 1748);
  equal(setPrice(W('1', 'LG', 'A', 850), D('2', 'LG', 'B', 850)).price, 1600);
  const none = setPrice(W('1', 'LG', 'A', 600), D('2', 'LG', 'B', 600));
  equal(none.price, null);
  assert(none.why.includes('minimum'));
});
