import { suite, test, equal } from './_harness.mjs';
import { clockTime } from '../lib/constants.js';

suite('a time drawn on the server and the phone');

test('reads the same everywhere, in Toronto time', () => {
  equal(clockTime('2027-01-01T23:13:00Z'), '6:13 p.m.');
  equal(clockTime('2027-01-01T05:00:00Z'), '12:00 a.m.');
  equal(clockTime('2027-07-01T16:05:00Z'), '12:05 p.m.');
  equal(clockTime(null), null);
});
