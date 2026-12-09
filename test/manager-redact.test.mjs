import { suite, test, assert, equal } from './_harness.mjs';
import { hideCodes } from '../lib/manager-redact.js';

suite('manager — sign-in codes are never repeated');

test('a code and its link are hidden anywhere in a tool answer', () => {
  const out = hideCodes({ error: 'From A: «Your verification code: 123 456 https://x.test/a»', rows: ['Your code is 998877, expires 2027'] });
  const said = JSON.stringify(out);
  assert(!/123 456|998877|x\.test/.test(said) && said.includes('2027'), said);
});

test('ordinary numbers are left alone', () => {
  const a = { rows: ['Invoice INV-1475, $1,237.34, error code F21, postal code L1W 3T9, order 425639'], at: null, n: 5 };
  equal(hideCodes(a), a);
});
