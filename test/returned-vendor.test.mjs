// A unit sent back to its vendor is not stock and not our product cost.
import { suite, test, assert, equal } from './_harness.mjs';
import { excludeReturnedFromTotal, excludeReturnedFromLotSum, RETURNED_STATUS } from '../lib/returned-formula.js';
import { isReturnedStatus } from '../lib/stock-match.js';
import { costFromRow } from '../lib/tracker-cost.js';
import { parseTrackerCsv } from '../lib/csv.js';
import { groupRows } from '../lib/stock-vendors.js';
import { dropReturnedCost } from '../lib/catalog-sync.js';
import { withTestDb } from './db.mjs';

suite('Returned to Vendor — the sheet formulas');

test('Total Cost leaves the product out and keeps parts and labour', () => {
  const out = excludeReturnedFromTotal('=IF($A4="","",N(T4)+N(U4)+N(V4))', { costCell: 'T4', statusCell: 'O4' });
  equal(out, '=IF($A4="","",IF(O4="Returned to Vendor",0,N(T4))+N(U4)+N(V4))');
  equal(excludeReturnedFromTotal(out, { costCell: 'T4', statusCell: 'O4' }), null);   // once only
  equal(excludeReturnedFromTotal('799', { costCell: 'T4', statusCell: 'O4' }), null);
});

test('the per-lot sums leave returned rows out', () => {
  const c = excludeReturnedFromLotSum('=IF($A4="","",SUMIF(Main!$A:$A,$A4,Main!$T:$T))');
  equal(c, '=IF($A4="","",SUMIFS(Main!$T:$T,Main!$A:$A,$A4,Main!$O:$O,"<>Returned to Vendor"))');
  const j = excludeReturnedFromLotSum('=IF($A4="","",F4+SUMIFS(Main!$N:$N,Main!$A:$A,$A4,Main!$O:$O,"<>Sold")-D4)');
  equal(j, '=IF($A4="","",F4+SUMIFS(Main!$N:$N,Main!$A:$A,$A4,Main!$O:$O,"<>Sold",Main!$O:$O,"<>Returned to Vendor")-D4)');
  equal(excludeReturnedFromLotSum(j), null);
  equal(excludeReturnedFromLotSum('=IF($A4="","",SUMIF(Main!$A:$A,$A4,Main!$W:$W))'), null);   // W already excludes it
});

suite('Returned to Vendor — the site');

test('recognised, never costed from Cost of Product, never listed', () => {
  assert(isReturnedStatus(' returned to vendor ') && !isReturnedStatus('Tested Working'));
  equal(costFromRow({ status: RETURNED_STATUS, cost: '799', totalCost: '' }), 0);
  equal(costFromRow({ status: RETURNED_STATUS, cost: '799', totalCost: '40' }), 40);
  equal(costFromRow({ status: 'Tested Working', cost: '799', totalCost: '' }), 799);
  const { units, report } = parseTrackerCsv(`Item ID / SKU,Model,Retail Price,Suggested Sale Price,Status\nA-1,X,100,80,${RETURNED_STATUS}\nA-2,Y,100,80,Tested Working`);
  equal(units.map((u) => u.id).join(), 'A-2');
  equal(report.returned.join(), 'A-1');
  equal(groupRows([{ sku: 'A-1', vendor: 'Abi', status: RETURNED_STATUS, cost: '799' }]).totals.onHand, 0);
});

test('the sync zeroes its cost, but never on a sold unit', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query("INSERT INTO products (sku, price, cost, sold_at) VALUES ('A-1', 80, 799, NULL), ('A-3', 80, 500, now())");
    await dropReturnedCost(['A-1', 'A-3']);
    const { rows } = await client.query('SELECT sku, cost FROM products ORDER BY sku');
    equal(rows.map((r) => `${r.sku}:${Number(r.cost)}`).join(), 'A-1:0,A-3:500');
  } finally { done(); }
});
