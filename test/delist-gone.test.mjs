import { test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { delistGoneUnits } from '../lib/sale-integrity.js';

test('a unit marked Sold on the tracker comes off the website; others stay', async () => {
  const t = await withTestDb();
  try {
    for (const sku of ['A-1', 'A-2', 'A-3', 'A-4']) {
      await query('INSERT INTO products (sku, title, price, active) VALUES ($1, $1, 100, true)', [sku]);
    }
    const readRows = async () => [
      { sku: 'a-1', status: 'Sold' },
      { sku: 'A-2', status: 'Tested Working' },
      { sku: 'A-3', status: 'Returned to Vendor' },
      { sku: 'A-4', status: 'Sold' }, { sku: 'A-4', status: 'Tested Working' } // two rows disagree: keep
    ];
    const r = await delistGoneUnits({ readRows, configured: () => true });
    assert.deepEqual(r.delisted.sort(), ['A-1', 'A-3']);
    const { rows } = await query('SELECT sku FROM products WHERE active = true ORDER BY sku');
    assert.deepEqual(rows.map((x) => x.sku), ['A-2', 'A-4']);
  } finally { await t.done(); }
});
