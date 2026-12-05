import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupsFor, topPicks, findCategories, REST } from '../lib/category-picks.js';

const LIST = ['Rent / storage', 'Insurance', 'Software', 'Wages', 'Fuel', 'Fuel / delivery', 'Other', 'Expense, not itemised',
  'RS SOlutions workshop professor fees', 'Card & bank fees', 'Supplier Payment - Abi', 'Reliable Parts', 'Refund'];

test('every category can be reached through a group button', () => {
  const reached = new Set(groupsFor(LIST).flatMap(([, l]) => l));
  for (const c of LIST) assert.ok(reached.has(c), c);
  assert.ok(groupsFor(LIST).find(([g]) => g === REST)[1].includes('RS SOlutions workshop professor fees'));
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
