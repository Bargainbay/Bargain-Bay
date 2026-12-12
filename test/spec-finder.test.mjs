import assert from 'node:assert/strict';
import { test } from './_harness.mjs';
import { printed, cleanSpec } from '../lib/spec-finder.js';

test('a size is kept only when the page prints it', () => {
  const text = 'Width 29 7/8 in. Height: 68.9" Depth 31.45';
  assert.ok(printed(29.875, text));
  assert.ok(printed(68.9, text));
  assert.ok(!printed(31.4, text));
  assert.ok(!printed(9, text));
  const s = cleanSpec({ summary: 'A range.', width_in: 29.875, depth_in: 40, features: ['10 year warranty', 'Convection'] }, text, 'https://x.ca/p');
  assert.equal(s.width_in, 29.875);
  assert.equal(s.depth_in, undefined);
  assert.deepEqual(s.features, ['Convection']);
});

test('no printed size means nothing is saved', () => {
  assert.equal(cleanSpec({ summary: 'A range.', width_in: 30 }, 'no numbers here', 'https://x.ca'), null);
});
