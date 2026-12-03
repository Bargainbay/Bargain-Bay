import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ENQUIRY_EVENTS, gaEnquiry } from '../lib/gtag.js';

const at = (host, pathname) => {
  globalThis.window = { location: { hostname: host, pathname, href: `https://${host}${pathname}?t=secret` } };
  globalThis.document = { referrer: '' };
  return globalThis.window;
};
const sent = (w) => (w.dataLayer || []).map((a) => [...a]).filter((a) => a[0] === 'event');

suite('lib/gtag — enquiry forms');

test('an enquiry is reported by name only, from a public page', () => {
  const w = at('bargainbay.ca', '/bundle');
  gaEnquiry('quote_request');
  assert.deepEqual(sent(w), [['event', 'quote_request', { page_location: 'https://bargainbay.ca/bundle', send_to: 'G-QL992BMC7Z' }]]);
});

test('private pages and unknown names send nothing', () => {
  for (const [path, name] of [['/account', 'sms_signup'], ['/order/BB-1000', 'sms_signup'], ['/bundle', 'purchase']]) {
    const w = at('bargainbay.ca', path);
    gaEnquiry(name);
    assert.equal(sent(w).length, 0, `${path} ${name}`);
  }
  delete globalThis.window;
  delete globalThis.document;
});

test('every listed event has a form that sends it, and no form sends an unlisted one', () => {
  const files = (dir) => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.jsx$/.test(f) ? [p] : [];
  });
  const used = [...files('app'), ...files('components')]
    .flatMap((p) => [...readFileSync(p, 'utf8').matchAll(/gaEnquiry\('([a-z_]+)'\)/g)].map((m) => m[1]));
  assert.deepEqual([...new Set(used)].sort(), [...ENQUIRY_EVENTS].sort());
});
