import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { ADS_ID, GA_ID, gaOrderPlaced } from '../lib/gtag.js';

suite('lib/gtag — Google Ads tag');

function visit(path) {
  globalThis.window = { location: { hostname: 'bargainbay.ca', pathname: path, href: `https://bargainbay.ca${path}?email=a@b.com&gclid=x` } };
  globalThis.document = { referrer: '' };
  gaOrderPlaced({ orderNumber: 'BB-1', value: 10 });
  const queued = (window.dataLayer || []).map((a) => Array.from(a));
  delete globalThis.window; delete globalThis.document;
  return queued;
}

test('the Ads tag is set up on public pages with a cleaned address', () => {
  const q = visit('/checkout');
  const ads = q.find((a) => a[0] === 'config' && a[1] === ADS_ID);
  assert.equal(ads[2].page_location, 'https://bargainbay.ca/checkout?gclid=x');
  const denied = q.findIndex((a) => a[0] === 'consent' && a[2].ad_personalization === 'denied');
  assert.ok(denied >= 0 && denied < q.indexOf(ads), 'personalisation is refused before the Ads tag is set up');
  const placed = q.find((a) => a[1] === 'order_placed');
  assert.equal(placed[2].send_to, GA_ID);
});

test('nothing is queued on a private page', () => {
  assert.deepEqual(visit('/invoice/INV-1'), []);
});
