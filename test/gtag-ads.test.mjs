import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { ADS_ID, GA_ID, gaOrderPlaced, gaUserData, userData } from '../lib/gtag.js';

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

test('typed contact details are tidied, and junk is dropped', () => {
  assert.deepEqual(userData({ email: ' A@B.Ca ', phone: '(647) 943-7714' }), { email: 'a@b.ca', phone_number: '+16479437714' });
  assert.equal(userData({ email: 'nope', phone: '123' }), null);
});

test('they go to the Ads tag only, and never from a private page', () => {
  const send = (path) => {
    globalThis.window = { location: { hostname: 'bargainbay.ca', pathname: path, href: `https://bargainbay.ca${path}` } };
    globalThis.document = { referrer: '' };
    gaUserData({ email: 'a@b.ca' });
    const q = (window.dataLayer || []).map((a) => Array.from(a));
    delete globalThis.window; delete globalThis.document;
    return q;
  };
  const q = send('/checkout');
  assert.deepEqual(q.find((a) => a[0] === 'set' && a[1] === 'user_data')[2], { email: 'a@b.ca' });
  assert.equal(q.find((a) => a[1] === 'form_submit')[2].send_to, ADS_ID);
  assert.deepEqual(send('/invoice/INV-1'), []);
});
