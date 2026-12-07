// The money the Manager says, checked against what it read.
//
// Two ways to get this wrong, and the second is worse: letting an invented
// figure through, and interrupting him to doubt a figure that was right.
import { suite, test, assert, equal } from './_harness.mjs';
import { unverifiedFigures, claimedFigures, wordsToNumber, figureCaveat } from '../lib/figure-check.js';

const bad = (reply, sources) => unverifiedFigures(reply, sources).map((f) => f.value);
const READ = [JSON.stringify({ invoice: 'INV-1042', customer: 'Rogers', balance: 1240.5, overdueDays: 40, share: 0.35, totalCents: 568200 })];

suite('figure check — what is let through');

test('a figure that is in the record passes, however it is written', () => {
  equal(bad('Rogers owes $1,240.50.', READ), []);
  equal(bad('Rogers owes 1240 dollars.', READ), []);
  equal(bad('It is twelve hundred and forty dollars.', READ), []);
  equal(bad('That is $5,682 on the books.', READ), [], 'cents are understood');
});

test('a rounded figure said out loud passes', () => {
  equal(bad('About fifty-seven hundred.', READ), []);
  equal(bad('Roughly $1,200 is owing.', READ), []);
  equal(bad('He owes about $5.7k.', READ), []);
});

test('a percentage held as a fraction passes', () => {
  equal(bad('That is 35 percent of it.', READ), []);
});

test('what HE said counts as a source', () => {
  equal(bad('Okay, $900 it is.', ['make it 900 dollars']), []);
  equal(bad('Nine hundred dollars, got it.', ['drop it to nine hundred']), []);
});

test('counts, dates, stop numbers and days are not money', () => {
  equal(bad('Five hundred units, 40 days late, stop RS-1021 at 10am.', []), []);
});

test('its own arithmetic, said to be its own, is left alone', () => {
  equal(bad('My arithmetic: about $9,999 together.', READ), []);
});

suite('figure check — what is caught');

test('A NUMBER FROM NOWHERE IS CAUGHT', () => {
  equal(bad('Rogers owes $3,400.', READ), [3400]);
  equal(bad('You are up eighteen thousand dollars.', READ), [18000]);
  equal(bad('Margin is 62%.', READ), [62]);
});

test('an exact figure that is a little wrong is caught', () => {
  equal(bad('Rogers owes $1,290.', READ), [1290]);
});

test('with nothing read at all, every figure is unbacked', () => {
  equal(bad('Sales are $48,000 this month.', []), [48000]);
});

suite('figure check — the words');

test('spoken numbers are read correctly', () => {
  equal(wordsToNumber('fifty-seven hundred'), 5700);
  equal(wordsToNumber('twelve hundred and forty'), 1240);
  equal(wordsToNumber('two thousand five hundred'), 2500);
  equal(wordsToNumber('a thousand'), 1000);
});

test('one figure is counted once', () => {
  equal(claimedFigures('$1,200 dollars').length, 1);
});

test('the caveat names the figure and says not to act on it', () => {
  const line = figureCaveat(unverifiedFigures('You are owed $3,400.', []));
  assert(line.includes('$3,400') && /don't act/.test(line), line);
  equal(figureCaveat([]), '');
});
