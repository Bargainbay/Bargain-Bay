import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withPageModels, modelVariants } from '../lib/model-family.js';
import { groupByModel } from '../lib/group-units.js';
import { modelUrl } from '../lib/constants.js';

const u = (id, model, make = 'Whirlpool') => ({ id, make, model, price: 1 });
const cards = (list) => groupByModel(withPageModels(list)).length;

test('a revision ending is the same product and the same address', () => {
  const list = [u('a', 'YWFES3530RS'), u('b', 'YWFES3530RS2'), u('c', 'ywfes3530rs')];
  assert.equal(cards(list), 1);
  assert.equal(modelUrl(withPageModels(list)[1]), '/product/YWFES3530RS');
  assert.equal(modelVariants(list).length, 1);
});

test('the plain model, sold, still holds the page', () => {
  assert.equal(withPageModels([u('b', 'YWFES3530RS2')], [u('a', 'YWFES3530RS')])[0].pageModel, 'YWFES3530RS');
});

test('two revisions with no plain model share a page', () => {
  assert.equal(cards([u('a', 'YWFES3530RS1'), u('b', 'YWFES3530RS2')]), 1);
});

test('different appliances stay apart', () => {
  assert.equal(cards([u('a', 'PRFS2883AF', 'Frigidaire'), u('b', 'PRFS2883AD', 'Frigidaire')]), 2);
  assert.equal(cards([u('a', 'GTW465ASN'), u('b', 'GTW465ASNW'), u('c', 'GTW465ASNB')]), 3);
  assert.equal(cards([u('a', 'WF45T600'), u('b', 'WF45T6000')]), 2);
  assert.equal(cards([u('a', 'YWFES3530RS'), u('b', 'YWFES3530RS2', 'Amana')]), 2);
});
