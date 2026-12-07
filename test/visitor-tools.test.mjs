import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { tiktokEvent, visitorToolsAllowed } from '../lib/visitor-tools.js';

suite('lib/visitor-tools — Clarity and the TikTok pixel');

function at(path, search, fn) {
  const added = [];
  globalThis.window = { location: { hostname: 'bargainbay.ca', pathname: path, search, href: `https://bargainbay.ca${path}${search}` } };
  globalThis.document = { referrer: '', createElement: () => ({}), head: { appendChild: (s) => added.push(s.src) } };
  try { return fn({ added }); } finally { delete globalThis.window; delete globalThis.document; }
}

test('public pages are allowed; private pages and personal links are not', () => {
  assert.equal(at('/shop', '?utm_source=tiktok', () => visitorToolsAllowed()), true);
  assert.equal(at('/invoice/INV-1', '', () => visitorToolsAllowed()), false);
  assert.equal(at('/giveaway', '?e=abc', () => visitorToolsAllowed()), false);
});

test('a TikTok event is queued before their script arrives, and only with an ID', () => {
  at('/product/X', '', ({ added }) => {
    tiktokEvent('AddToCart', { ids: ['X'], value: 5 }, '');
    assert.equal(window.ttq, undefined);
    tiktokEvent('AddToCart', { ids: ['X'], value: 5 }, 'PIXEL1');
    assert.equal(window.ttq[0][1], 'AddToCart');
    assert.equal(added.length, 1);
  });
});
