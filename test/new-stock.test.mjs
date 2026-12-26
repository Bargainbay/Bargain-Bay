import { suite, test, equal } from './_harness.mjs';
import { parseTrackerCsv } from '../lib/csv.js';

suite('new items at a set price');

test('a row with a typed price and no retail lists at that price', () => {
  const csv = 'Item ID / SKU,Category,Make,Model,Retail Price,Condition,Condition %,Status,Suggested Sale Price\nNS-1,Washer,Acme,PW1,,New in Box,,Tested Working,299';
  const out = parseTrackerCsv(csv);
  const units = out.units || out;
  equal(units[0].price, 299);
});
