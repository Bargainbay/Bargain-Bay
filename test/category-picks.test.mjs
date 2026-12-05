import assert from 'node:assert/strict';
import { suite, test } from './_harness.mjs';
import { groupsFor, topPicks, findCategories, rollUp, mainOf, subName, REST } from '../lib/category-picks.js';

const LIST = ['Rent / storage', 'Insurance', 'Software', 'Wages', 'Fuel', 'Fuel / delivery', 'Other', 'Expense, not itemised',
  'RS SOlutions workshop professor fees', 'Card & bank fees', 'Supplier Payment - Abi', 'Reliable Parts', 'Refund'];

suite('category picker — fifty categories without a long list');

test('every category can be reached through a group button', () => {
  const reached = new Set(groupsFor(LIST).flatMap(([, l]) => l));
  for (const c of LIST) assert.ok(reached.has(c), c);
  assert.ok(groupsFor(LIST).find(([g]) => g === REST)[1].includes('RS SOlutions workshop professor fees'));
  assert.equal([...groupsFor(LIST).flatMap(([, l]) => l)].length, LIST.length);
});

test('most used: ordered by use, no catch-alls, nothing that is not on the list', () => {
  const picks = topPicks([{ category: 'Other', count: 99 }, { category: 'Expense, not itemised', count: 77 },
    { category: 'Gone', count: 50 }, { category: 'Fuel', count: 5 }, { category: 'Wages', count: 20 }], LIST, 2);
  assert.deepEqual(picks, ['Wages', 'Fuel']);
});

test('typing finds it, names that start with the letters first', () => {
  assert.equal(findCategories(LIST, 'ins')[0], 'Insurance');
  assert.deepEqual(findCategories(LIST, 'abi supplier'), ['Supplier Payment - Abi']);
  assert.deepEqual(findCategories(LIST, '  '), []);
});

test('each combined category keeps its own subcategory, and the totals add back', () => {
  assert.equal(mainOf('Fuel / delivery'), 'Fuel');
  assert.equal(subName('Fuel / delivery'), 'Delivery');
  assert.equal(subName('Fuel'), 'General');
  assert.equal(mainOf('Advertising - Other'), 'Ads');
  assert.equal(mainOf('Bal TV Repair'), 'Parts & repairs');
  assert.equal(mainOf('Menan - Contractor work'), 'Contractors');
  assert.equal(mainOf('Expense, not itemised'), REST);
  assert.equal(mainOf('RS SOlutions workshop professor fees'), REST);
  assert.equal(subName('supplier payment ourr homw'), 'Our Home');
  const m = rollUp([{ category: 'Fuel', amount: 10.1 }, { category: 'Fuel / delivery', amount: 20.2 }, { category: 'Other', amount: 5 }]);
  assert.deepEqual(m.map((x) => [x.main, x.amount, x.subs.map((s) => s.sub)]), [['Fuel', 30.3, ['Delivery', 'General']], [REST, 5, ['Other']]]);
});
